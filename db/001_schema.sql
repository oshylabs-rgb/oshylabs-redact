-- Oshy Labs Redact: Phase 2 schema (multi-user cases, roles, four-eyes approval, audit)
-- Supabase project oshylabs-redact (eu-west-2, London). Applied 19 Nov 2026.

create extension if not exists pgcrypto;

-- Roles a council user can hold
do $$ begin
  create type public.redact_role as enum ('redactor','approver','admin','auditor');
exception when duplicate_object then null; end $$;

-- One row per customer (council). Entra tenant id maps Microsoft sign-ins to the council.
create table if not exists public.organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  entra_tenant_id text unique,
  created_at timestamptz not null default now()
);

create table if not exists public.members (
  org_id uuid not null references public.organisations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.redact_role not null default 'redactor',
  display_name text,
  email text,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id, role)
);
create index if not exists members_user_idx on public.members(user_id);

create table if not exists public.cases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations(id) on delete cascade,
  reference text not null,
  request_type text not null check (request_type in ('SAR','FOI','EIR','Legal','Other')),
  requester text,
  received_on date not null default current_date,
  due_on date,
  status text not null default 'open' check (status in ('open','in_review','awaiting_approval','released','closed')),
  assigned_to uuid references auth.users(id),
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, reference)
);
create index if not exists cases_org_idx on public.cases(org_id, status, due_on);

create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  org_id uuid not null references public.organisations(id) on delete cascade,
  file_name text not null,
  storage_path text,
  page_count int,
  status text not null default 'new' check (status in ('new','in_review','submitted','approved','returned','released')),
  submitted_by uuid references auth.users(id),
  submitted_at timestamptz,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists documents_case_idx on public.documents(case_id);

create table if not exists public.redactions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  org_id uuid not null references public.organisations(id) on delete cascade,
  page int not null,
  bbox jsonb not null,
  matched_text text,
  category text not null,
  exemption text,
  source text not null check (source in ('rule','ai','manual')),
  status text not null default 'proposed' check (status in ('proposed','accepted','rejected')),
  decided_by uuid references auth.users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists redactions_doc_idx on public.redactions(document_id, page);

create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  org_id uuid not null references public.organisations(id) on delete cascade,
  approver uuid not null default auth.uid() references auth.users(id),
  decision text not null check (decision in ('approved','returned')),
  comment text,
  created_at timestamptz not null default now()
);

-- Append-only audit trail
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organisations(id) on delete cascade,
  case_id uuid references public.cases(id) on delete set null,
  document_id uuid references public.documents(id) on delete set null,
  user_id uuid default auth.uid(),
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index if not exists audit_org_idx on public.audit_log(org_id, at desc);

-- Integration API keys (Phase 3): only a hash is stored
create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations(id) on delete cascade,
  name text not null,
  key_hash text not null unique,
  key_prefix text not null,
  created_by uuid default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- Helper functions (security definer, fixed search_path) used by policies
create or replace function public.is_member(p_org uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members m where m.org_id = p_org and m.user_id = auth.uid());
$$;

create or replace function public.has_role(p_org uuid, p_role public.redact_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members m where m.org_id = p_org and m.user_id = auth.uid()
                 and (m.role = p_role or m.role = 'admin'));
$$;

-- Four-eyes rule: the approver can never be the person who submitted the document
create or replace function public.enforce_four_eyes()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_submitter uuid;
begin
  select submitted_by into v_submitter from public.documents where id = new.document_id;
  if v_submitter is null then
    raise exception 'Document has not been submitted for approval';
  end if;
  if v_submitter = new.approver then
    raise exception 'Four-eyes rule: the approver cannot be the officer who submitted the document';
  end if;
  update public.documents set status = case when new.decision = 'approved' then 'approved' else 'returned' end
   where id = new.document_id;
  insert into public.audit_log(org_id, document_id, user_id, action, detail)
  values (new.org_id, new.document_id, new.approver, 'approval.' || new.decision, jsonb_build_object('comment', new.comment));
  return new;
end $$;
drop trigger if exists approvals_four_eyes on public.approvals;
create trigger approvals_four_eyes before insert on public.approvals
for each row execute function public.enforce_four_eyes();

-- Release is blocked until the document is approved and nothing is left unreviewed
create or replace function public.guard_release()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'released' and old.status is distinct from 'released' then
    if old.status <> 'approved' then
      raise exception 'Release blocked: document is not approved';
    end if;
    if exists (select 1 from public.redactions r where r.document_id = new.id and r.status = 'proposed') then
      raise exception 'Release blocked: unreviewed redaction proposals remain';
    end if;
    insert into public.audit_log(org_id, case_id, document_id, action)
    values (new.org_id, new.case_id, new.id, 'document.released');
  end if;
  return new;
end $$;
drop trigger if exists documents_guard_release on public.documents;
create trigger documents_guard_release before update on public.documents
for each row execute function public.guard_release();

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists cases_touch on public.cases;
create trigger cases_touch before update on public.cases
for each row execute function public.touch_updated_at();

-- Row level security
alter table public.organisations enable row level security;
alter table public.members enable row level security;
alter table public.cases enable row level security;
alter table public.documents enable row level security;
alter table public.redactions enable row level security;
alter table public.approvals enable row level security;
alter table public.audit_log enable row level security;
alter table public.api_keys enable row level security;

drop policy if exists org_read on public.organisations;
create policy org_read on public.organisations for select to authenticated using (public.is_member(id));

drop policy if exists members_read on public.members;
create policy members_read on public.members for select to authenticated using (public.is_member(org_id));
drop policy if exists members_admin on public.members;
create policy members_admin on public.members for all to authenticated
  using (public.has_role(org_id,'admin')) with check (public.has_role(org_id,'admin'));

drop policy if exists cases_read on public.cases;
create policy cases_read on public.cases for select to authenticated using (public.is_member(org_id));
drop policy if exists cases_write on public.cases;
create policy cases_write on public.cases for insert to authenticated with check (public.has_role(org_id,'redactor'));
drop policy if exists cases_update on public.cases;
create policy cases_update on public.cases for update to authenticated
  using (public.has_role(org_id,'redactor') or public.has_role(org_id,'approver'))
  with check (public.has_role(org_id,'redactor') or public.has_role(org_id,'approver'));

drop policy if exists docs_read on public.documents;
create policy docs_read on public.documents for select to authenticated using (public.is_member(org_id));
drop policy if exists docs_insert on public.documents;
create policy docs_insert on public.documents for insert to authenticated with check (public.has_role(org_id,'redactor'));
drop policy if exists docs_update on public.documents;
create policy docs_update on public.documents for update to authenticated
  using (public.has_role(org_id,'redactor') or public.has_role(org_id,'approver'))
  with check (public.has_role(org_id,'redactor') or public.has_role(org_id,'approver'));

drop policy if exists red_read on public.redactions;
create policy red_read on public.redactions for select to authenticated using (public.is_member(org_id));
drop policy if exists red_write on public.redactions;
create policy red_write on public.redactions for all to authenticated
  using (public.has_role(org_id,'redactor')) with check (public.has_role(org_id,'redactor'));

drop policy if exists appr_read on public.approvals;
create policy appr_read on public.approvals for select to authenticated using (public.is_member(org_id));
drop policy if exists appr_insert on public.approvals;
create policy appr_insert on public.approvals for insert to authenticated
  with check (public.has_role(org_id,'approver') and approver = auth.uid());

-- Audit: members read, members append, nobody updates or deletes
drop policy if exists audit_read on public.audit_log;
create policy audit_read on public.audit_log for select to authenticated using (public.is_member(org_id));
drop policy if exists audit_insert on public.audit_log;
create policy audit_insert on public.audit_log for insert to authenticated
  with check (public.is_member(org_id) and user_id = auth.uid());

drop policy if exists keys_admin on public.api_keys;
create policy keys_admin on public.api_keys for all to authenticated
  using (public.has_role(org_id,'admin')) with check (public.has_role(org_id,'admin'));

-- Data API access only for signed-in users, only on these tables
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.cases, public.documents, public.redactions, public.members to authenticated;
grant select, insert on public.approvals, public.audit_log to authenticated;
grant select on public.organisations to authenticated;
grant select, insert, update on public.api_keys to authenticated;
revoke all on all tables in schema public from anon;

-- Private storage for case documents, path = <org_id>/<case_id>/<file>
insert into storage.buckets (id, name, public) values ('case-files','case-files', false)
on conflict (id) do nothing;

drop policy if exists case_files_read on storage.objects;
create policy case_files_read on storage.objects for select to authenticated
  using (bucket_id = 'case-files' and public.is_member(((storage.foldername(name))[1])::uuid));
drop policy if exists case_files_write on storage.objects;
create policy case_files_write on storage.objects for insert to authenticated
  with check (bucket_id = 'case-files' and public.has_role(((storage.foldername(name))[1])::uuid, 'redactor'));
