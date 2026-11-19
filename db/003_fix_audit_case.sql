-- Approval audit rows carry the case id
create or replace function public.enforce_four_eyes()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_submitter uuid; v_case uuid;
begin
  select submitted_by, case_id into v_submitter, v_case from public.documents where id = new.document_id;
  if v_submitter is null then
    raise exception 'Document has not been submitted for approval';
  end if;
  if v_submitter = new.approver then
    raise exception 'Four-eyes rule: the approver cannot be the officer who submitted the document';
  end if;
  update public.documents set status = case when new.decision = 'approved' then 'approved' else 'returned' end
   where id = new.document_id;
  insert into public.audit_log(org_id, case_id, document_id, user_id, action, detail)
  values (new.org_id, v_case, new.document_id, new.approver, 'approval.' || new.decision, jsonb_build_object('comment', new.comment));
  return new;
end $$;
update public.audit_log a set case_id = d.case_id from public.documents d
 where a.case_id is null and a.document_id = d.id;
