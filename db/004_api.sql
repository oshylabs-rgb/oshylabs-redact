-- Oshy Labs Redact: Phase 3 integration API.
-- Callers authenticate with an API key (Bearer rk_...). Only its SHA-256 hash is stored.
-- All API functions are security definer and check the key themselves, so no service key is needed.

-- Files that arrive through the API are held in the database (max ~4 MB per file via Vercel)
create table if not exists public.api_files (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations(id) on delete cascade,
  content bytea not null,
  content_type text,
  created_at timestamptz not null default now()
);
alter table public.api_files enable row level security;
drop policy if exists api_files_read on public.api_files;
create policy api_files_read on public.api_files for select to authenticated using (public.is_member(org_id));
grant select on public.api_files to authenticated;

-- Released output kept so systems can collect it
create table if not exists public.releases (
  document_id uuid primary key references public.documents(id) on delete cascade,
  org_id uuid not null references public.organisations(id) on delete cascade,
  pdf bytea not null,
  schedule_csv text,
  redaction_count int,
  released_by uuid default auth.uid(),
  released_at timestamptz not null default now()
);
alter table public.releases enable row level security;
drop policy if exists releases_read on public.releases;
create policy releases_read on public.releases for select to authenticated using (public.is_member(org_id));
drop policy if exists releases_insert on public.releases;
create policy releases_insert on public.releases for insert to authenticated
  with check (public.is_member(org_id) and exists (select 1 from public.documents d where d.id = document_id and d.status = 'released'));
grant select, insert on public.releases to authenticated;

-- Resolve an API key to its organisation
create or replace function public.api_org(p_key text)
returns uuid language plpgsql stable security definer set search_path = public, extensions as $$
declare v_org uuid;
begin
  if p_key is null or p_key !~ '^rk_[A-Za-z0-9]{32,}$' then raise exception 'invalid_api_key'; end if;
  select org_id into v_org from public.api_keys
   where key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex') and revoked_at is null;
  if v_org is null then raise exception 'invalid_api_key'; end if;
  return v_org;
end $$;

create or replace function public.api_create_case(p_key text, p_reference text, p_type text, p_requester text, p_received date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_org uuid := public.api_org(p_key); v_id uuid; v_due date; v_recv date := coalesce(p_received, current_date); d date; n int := 0;
begin
  if coalesce(trim(p_reference),'') = '' then raise exception 'reference_required'; end if;
  if p_type not in ('SAR','FOI','EIR','Legal','Other') then raise exception 'request_type must be SAR, FOI, EIR, Legal or Other'; end if;
  if p_type = 'SAR' then v_due := (v_recv + interval '1 month')::date;
  elsif p_type in ('FOI','EIR') then d := v_recv;
    while n < 20 loop d := d + 1; if extract(isodow from d) < 6 then n := n + 1; end if; end loop; v_due := d;
  end if;
  select id into v_id from public.cases where org_id = v_org and reference = trim(p_reference);
  if v_id is null then
    insert into public.cases(org_id, reference, request_type, requester, received_on, due_on, created_by)
    values (v_org, trim(p_reference), p_type, p_requester, v_recv, v_due,
            (select m.user_id from public.members m where m.org_id = v_org and m.role = 'admin' limit 1))
    returning id into v_id;
    insert into public.audit_log(org_id, case_id, user_id, action, detail)
    values (v_org, v_id, null, 'api.case.created', jsonb_build_object('text', trim(p_reference)||' via API', 'user','Integration API'));
  end if;
  return jsonb_build_object('case_id', v_id, 'reference', trim(p_reference), 'due_on', v_due);
end $$;

create or replace function public.api_add_document(p_key text, p_reference text, p_file_name text, p_content_b64 text, p_content_type text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_org uuid := public.api_org(p_key); v_case uuid; v_file uuid; v_doc uuid; v_bytes bytea;
begin
  select id into v_case from public.cases where org_id = v_org and reference = trim(p_reference);
  if v_case is null then raise exception 'case_not_found'; end if;
  if coalesce(trim(p_file_name),'') = '' or p_file_name !~* '\.(pdf|png|jpe?g|docx|msg|eml|txt)$' then
    raise exception 'file_name must end in .pdf, .png, .jpg, .docx, .msg, .eml or .txt';
  end if;
  v_bytes := decode(p_content_b64, 'base64');
  if length(v_bytes) = 0 then raise exception 'empty_file'; end if;
  insert into public.api_files(org_id, content, content_type) values (v_org, v_bytes, p_content_type) returning id into v_file;
  insert into public.documents(case_id, org_id, file_name, storage_path, status, created_by)
  values (v_case, v_org, p_file_name, 'db:'||v_file, 'new', (select created_by from public.cases where id = v_case))
  returning id into v_doc;
  insert into public.audit_log(org_id, case_id, document_id, user_id, action, detail)
  values (v_org, v_case, v_doc, null, 'api.document.added', jsonb_build_object('text', p_file_name||', '||length(v_bytes)||' bytes via API', 'user','Integration API'));
  return jsonb_build_object('document_id', v_doc, 'case_reference', trim(p_reference), 'status', 'new');
end $$;

create or replace function public.api_get_case(p_key text, p_reference text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_org uuid := public.api_org(p_key); v jsonb;
begin
  select jsonb_build_object('reference', c.reference, 'request_type', c.request_type, 'status', c.status,
           'received_on', c.received_on, 'due_on', c.due_on,
           'documents', coalesce((select jsonb_agg(jsonb_build_object('document_id', d.id, 'file_name', d.file_name, 'status', d.status,
                                   'released', exists(select 1 from public.releases r where r.document_id = d.id)) order by d.created_at)
                                  from public.documents d where d.case_id = c.id), '[]'::jsonb))
    into v from public.cases c where c.org_id = v_org and c.reference = trim(p_reference);
  if v is null then raise exception 'case_not_found'; end if;
  return v;
end $$;

create or replace function public.api_get_release(p_key text, p_document uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_org uuid := public.api_org(p_key); r public.releases;
begin
  select * into r from public.releases where document_id = p_document and org_id = v_org;
  if r.document_id is null then raise exception 'not_released'; end if;
  insert into public.audit_log(org_id, document_id, user_id, action, detail)
  values (v_org, p_document, null, 'api.release.collected', jsonb_build_object('user','Integration API'));
  return jsonb_build_object('document_id', r.document_id, 'released_at', r.released_at, 'redaction_count', r.redaction_count,
                            'pdf_base64', encode(r.pdf, 'base64'), 'schedule_csv', r.schedule_csv);
end $$;

revoke all on function public.api_org(text) from public, anon, authenticated;
revoke all on function public.api_create_case(text,text,text,text,date) from public;
revoke all on function public.api_add_document(text,text,text,text,text) from public;
revoke all on function public.api_get_case(text,text) from public;
revoke all on function public.api_get_release(text,uuid) from public;
grant execute on function public.api_create_case(text,text,text,text,date) to anon, authenticated;
grant execute on function public.api_add_document(text,text,text,text,text) to anon, authenticated;
grant execute on function public.api_get_case(text,text) to anon, authenticated;
grant execute on function public.api_get_release(text,uuid) to anon, authenticated;

-- audit_log.user_id may be null for API actions; the insert policy stays member-only for signed-in users
