-- Self-test for API release collection. Runs inside one block, then raises so everything rolls back.
do $$
declare v_doc uuid; v_org uuid; v_key text := 'rk_' || md5(random()::text) || md5(random()::text); r jsonb; c jsonb; n int;
begin
  select count(*) into n from public.releases;
  select document_id, org_id into v_doc, v_org from public.releases order by released_at desc limit 1;
  if v_doc is null then raise exception 'RESULT: no releases stored yet (count %)', n; end if;
  insert into public.api_keys(org_id, name, key_hash, key_prefix) values (v_org, 'selftest', encode(extensions.digest(v_key,'sha256'),'hex'), left(v_key,8));
  r := public.api_get_release(v_key, v_doc);
  c := public.api_get_case(v_key, (select cs.reference from public.cases cs join public.documents d on d.case_id = cs.id where d.id = v_doc));
  raise exception 'RESULT: releases=% keys=% pdf_hex_chars=% schedule_chars=% case_doc_released=%', n,
    (select string_agg(k,',') from jsonb_object_keys(r) k),
    coalesce(length(r->>'pdf_base64'), length(r->>'pdf')), coalesce(length(r->>'schedule_csv'),0),
    (select string_agg(x->>'released',',') from jsonb_array_elements(c->'documents') x);
end $$;
