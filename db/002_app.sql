-- Oshy Labs Redact: Phase 2 app support (workspace bootstrap, members, saved review state)

alter table public.documents add column if not exists review jsonb;

-- First sign-in: create a council workspace and make the caller its admin, redactor and approver
create or replace function public.create_workspace(p_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_email text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    raise exception 'You already belong to a workspace';
  end if;
  if coalesce(trim(p_name),'') = '' then raise exception 'Workspace name is required'; end if;
  select email into v_email from auth.users where id = auth.uid();
  insert into public.organisations(name) values (trim(p_name)) returning id into v_org;
  insert into public.members(org_id,user_id,role,email) values
    (v_org, auth.uid(), 'admin', v_email),
    (v_org, auth.uid(), 'redactor', v_email);
  insert into public.audit_log(org_id,user_id,action,detail)
  values (v_org, auth.uid(), 'workspace.created', jsonb_build_object('name', trim(p_name)));
  return v_org;
end $$;

-- Admin adds a colleague (who has signed in once) by email with a role
create or replace function public.add_member(p_org uuid, p_email text, p_role public.redact_role)
returns text language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  if not public.has_role(p_org,'admin') then raise exception 'Only an admin can add members'; end if;
  select id into v_user from auth.users where lower(email) = lower(trim(p_email));
  if v_user is null then
    raise exception 'No account for % yet. Ask them to sign in once, then add them.', p_email;
  end if;
  insert into public.members(org_id,user_id,role,email) values (p_org, v_user, p_role, lower(trim(p_email)))
  on conflict do nothing;
  insert into public.audit_log(org_id,user_id,action,detail)
  values (p_org, auth.uid(), 'member.added', jsonb_build_object('email', lower(trim(p_email)), 'role', p_role));
  return 'ok';
end $$;

revoke all on function public.create_workspace(text) from public, anon;
revoke all on function public.add_member(uuid,text,public.redact_role) from public, anon;
grant execute on function public.create_workspace(text) to authenticated;
grant execute on function public.add_member(uuid,text,public.redact_role) to authenticated;
revoke all on function public.is_member(uuid) from anon;
revoke all on function public.has_role(uuid,public.redact_role) from anon;

-- Storage: approvers also need to read; updates/deletes not allowed
drop policy if exists case_files_read on storage.objects;
create policy case_files_read on storage.objects for select to authenticated
  using (bucket_id = 'case-files' and public.is_member(((storage.foldername(name))[1])::uuid));
