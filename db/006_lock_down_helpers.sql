-- Signed-out visitors cannot call helper and trigger functions directly.
-- Signed-in users keep access because row level security policies use is_member and has_role.
revoke execute on function public.enforce_four_eyes(), public.guard_release(),
  public.is_member(uuid), public.has_role(uuid, public.redact_role) from anon, public;
grant execute on function public.enforce_four_eyes(), public.guard_release(),
  public.is_member(uuid), public.has_role(uuid, public.redact_role) to authenticated, service_role;
