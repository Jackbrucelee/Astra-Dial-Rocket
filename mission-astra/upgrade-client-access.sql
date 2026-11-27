-- Existing Mission Astra installations only. Run as the project administrator.
begin;
alter policy record_read on public.mission_records using (
 public.mission_role() in ('admin','manager','management') or
 (public.mission_role()='executive' and
  (kind <> 'clients' or lower(nullif(btrim(owner), '')) = lower(nullif(auth.jwt()->>'email', ''))))
);
-- Match historical CSV assignments to the email used in the write policies.
update public.mission_records
set owner = btrim(owner), data = jsonb_set(data, '{owner}', to_jsonb(btrim(owner)))
where kind='clients' and owner <> btrim(owner);
commit;
