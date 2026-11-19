-- Self-test for Redact rules. Ends by raising its results, so the run rolls back and leaves no data. Returns one row per check.
create temp table t_results(check_name text, passed boolean, note text);
grant all on t_results to authenticated;

insert into auth.users (id, email, aud, role) values
 ('00000000-0000-0000-0000-00000000000a','officer.a@test.local','authenticated','authenticated'),
 ('00000000-0000-0000-0000-00000000000b','officer.b@test.local','authenticated','authenticated'),
 ('00000000-0000-0000-0000-00000000000c','outsider@test.local','authenticated','authenticated');
insert into public.organisations(id,name) values ('00000000-0000-0000-0000-0000000000f1','Test Council');
insert into public.members(org_id,user_id,role) values
 ('00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-00000000000a','redactor'),
 ('00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-00000000000a','approver'),
 ('00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-00000000000b','approver');

-- Act as Officer A (redactor and approver)
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',true);

insert into public.cases(id,org_id,reference,request_type) values
 ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000f1','SAR-TEST-1','SAR');
insert into public.documents(id,case_id,org_id,file_name,status,submitted_by,submitted_at) values
 ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000f1','letter.pdf','submitted','00000000-0000-0000-0000-00000000000a',now());
insert into public.redactions(document_id,org_id,page,bbox,category,source) values
 ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000f1',1,'{"x":1,"y":1,"w":10,"h":2}','Personal data','rule');
insert into t_results values ('A can create case, document, redaction', true, null);

do $$ begin
  insert into public.approvals(document_id,org_id,decision) values ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000f1','approved');
  insert into t_results values ('Four-eyes blocks self approval', false, 'A approved own document');
exception when others then
  insert into t_results values ('Four-eyes blocks self approval', sqlerrm like 'Four-eyes%', sqlerrm);
end $$;

-- Act as Officer B (approver)
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}',true);
do $$ begin
  insert into public.approvals(document_id,org_id,decision) values ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000f1','approved');
  insert into t_results values ('Second officer can approve', (select status='approved' from public.documents where id='00000000-0000-0000-0000-0000000000d1'), null);
exception when others then
  insert into t_results values ('Second officer can approve', false, sqlerrm);
end $$;

do $$ begin
  update public.documents set status='released' where id='00000000-0000-0000-0000-0000000000d1';
  insert into t_results values ('Release blocked while proposals unreviewed', false, 'released anyway');
exception when others then
  insert into t_results values ('Release blocked while proposals unreviewed', sqlerrm like 'Release blocked%', sqlerrm);
end $$;

-- Act as an outsider (not a member)
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000c","role":"authenticated"}',true);
insert into t_results select 'Outsider sees no cases (RLS)', count(*)=0, count(*)::text from public.cases;
insert into t_results select 'Outsider sees no audit rows (RLS)', count(*)=0, count(*)::text from public.audit_log;

-- Audit is append only for members
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',true);
do $$ declare n int; begin
  with d as (delete from public.audit_log returning 1) select count(*) into n from d;
  insert into t_results values ('Audit rows cannot be deleted', n=0, n::text);
exception when others then
  insert into t_results values ('Audit rows cannot be deleted', true, sqlerrm);
end $$;

reset role;
-- Raise the results as an error so the whole test rolls back and nothing is kept
do $$ begin raise exception 'TEST RESULTS: %', (select string_agg(check_name||'='||passed||coalesce(' ('||note||')',''), ' | ') from t_results); end $$;
