-- Run once in a NEW dedicated Supabase project. Disable public signups in Auth settings.
create table public.mission_members (
 user_id uuid primary key references auth.users(id) on delete cascade,
 role text not null check(role in ('admin','manager','executive','management'))
);
create table public.mission_records (
 kind text not null check(kind in ('tasks','clients','campaigns','issues','settings')),
 id text not null,
 owner text,
 data jsonb not null check(jsonb_typeof(data)='object'),
 primary key(kind,id)
);
alter table public.mission_members enable row level security;
alter table public.mission_records enable row level security;
revoke all on public.mission_members,public.mission_records from anon;
revoke all on public.mission_members from authenticated;
grant select on public.mission_members to authenticated;
grant select,insert,update,delete on public.mission_records to authenticated;
create policy member_self on public.mission_members for select to authenticated using(user_id=auth.uid());
create function public.mission_role() returns text language sql stable security definer set search_path='' as $$
 select role from public.mission_members where user_id=auth.uid();
$$;
revoke all on function public.mission_role() from public;
grant execute on function public.mission_role() to authenticated;
create policy record_read on public.mission_records for select to authenticated using(
 public.mission_role() in ('admin','manager','management') or
 (public.mission_role()='executive' and
  (kind <> 'clients' or lower(nullif(btrim(owner), '')) = lower(nullif(auth.jwt()->>'email', ''))))
);
create policy record_insert on public.mission_records for insert to authenticated with check (
 public.mission_role() in ('admin','manager') or
 (public.mission_role()='management' and kind='settings') or
 (public.mission_role()='executive' and kind in ('tasks','clients','issues') and lower(owner)=lower(auth.jwt()->>'email'))
);
create policy record_update on public.mission_records for update to authenticated using (
 public.mission_role() in ('admin','manager') or
 (public.mission_role()='management' and kind='settings') or
 (public.mission_role()='executive' and kind in ('tasks','clients','issues') and lower(owner)=lower(auth.jwt()->>'email'))
) with check (
 public.mission_role() in ('admin','manager') or
 (public.mission_role()='management' and kind='settings') or
 (public.mission_role()='executive' and kind in ('tasks','clients','issues') and lower(owner)=lower(auth.jwt()->>'email'))
);
create policy record_delete on public.mission_records for delete to authenticated using(public.mission_role() in ('admin','manager') and kind in ('clients','campaigns','issues'));
-- Restrict sensitive field changes server-side, including direct REST calls.
create function public.guard_mission_record() returns trigger language plpgsql set search_path='' as $$
declare r text; begin
 if auth.uid() is null then return new; end if;
 r:=public.mission_role();
 if tg_op='UPDATE' and (new.kind<>old.kind or new.id<>old.id) then raise exception 'Record identity cannot change'; end if;
 if new.kind='settings' then
   if new.id<>'launch' then raise exception 'Invalid settings record'; end if;
   if tg_op='INSERT' then
     -- Required for PostgREST upsert; any new settings record must be initialized by admin.
     if r='manager' and not exists(select 1 from public.mission_records where kind='settings' and id='launch') then raise exception 'Admin must initialize settings'; end if;
     if r='management' and not exists(select 1 from public.mission_records where kind='settings' and id='launch') then raise exception 'Admin must initialize settings'; end if;
   elsif r='manager' and new.data->'approved' is distinct from old.data->'approved' then raise exception 'Management approval restricted';
   elsif r='management' and new.data->'verified' is distinct from old.data->'verified' then raise exception 'Client verification restricted'; end if;
 end if;
 if r='executive' then
   if tg_op='INSERT' then
     if not exists(select 1 from public.mission_records where kind=new.kind and id=new.id) then raise exception 'Executives cannot create records'; end if;
   else
     if new.owner is distinct from old.owner then raise exception 'Assignment restricted'; end if;
     if new.kind='tasks' and (new.data - array['status','notes','owner']) is distinct from (old.data - array['status','notes','owner']) then raise exception 'Only task status and notes may change'; end if;
     if new.kind='clients' and (new.data - array['email','whatsapp','call','ack','followup','notes','owner']) is distinct from (old.data - array['email','whatsapp','call','ack','followup','notes','owner']) then raise exception 'Only communication status and notes may change'; end if;
     if new.kind='issues' and (new.data - array['status','notes','owner']) is distinct from (old.data - array['status','notes','owner']) then raise exception 'Only issue status and notes may change'; end if;
   end if;
 end if;
 return new;
end $$;
create trigger guard_mission_record before insert or update on public.mission_records for each row execute function public.guard_mission_record();
insert into public.mission_records(kind,id,owner,data) values ('tasks','t1',null,'{"id":"t1","date":"2026-12-01","title":"Kick-off and migration requirements","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t2',null,'{"id":"t2","date":"2026-12-02","title":"Audit existing CS numbers, users and call flows","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t3',null,'{"id":"t3","date":"2026-12-03","title":"Activate Astra Dial numbers and configure infrastructure","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t4',null,'{"id":"t4","date":"2026-12-04","title":"Create CS accounts and extensions","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t5',null,'{"id":"t5","date":"2026-12-05","title":"Configure IVR, forwarding and recordings","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t6',null,'{"id":"t6","date":"2026-12-06","title":"Buffer / critical monitoring","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":false}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t7',null,'{"id":"t7","date":"2026-12-07","title":"Verify client list and new number mapping; approve templates","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t8',null,'{"id":"t8","date":"2026-12-08","title":"Voice quality testing; first client announcement","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t9',null,'{"id":"t9","date":"2026-12-09","title":"Pilot calls and delivery review","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t10',null,'{"id":"t10","date":"2026-12-10","title":"Resolve pilot issues and check WhatsApp consent","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t11',null,'{"id":"t11","date":"2026-12-11","title":"Train CS staff and verify inbound/outbound calls","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t12',null,'{"id":"t12","date":"2026-12-12","title":"Validate call transfers and conference calls","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t13',null,'{"id":"t13","date":"2026-12-13","title":"Buffer / review open issues","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":false}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t14',null,'{"id":"t14","date":"2026-12-14","title":"Second email reminder and acknowledgement review","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t15',null,'{"id":"t15","date":"2026-12-15","title":"Second WhatsApp reminder; start live CS usage","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t16',null,'{"id":"t16","date":"2026-12-16","title":"Priority client calls – batch 1","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t17',null,'{"id":"t17","date":"2026-12-17","title":"Priority client calls – batch 2","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t18',null,'{"id":"t18","date":"2026-12-18","title":"Priority client calls – batch 3","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t19',null,'{"id":"t19","date":"2026-12-19","title":"Follow up unanswered clients","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t20',null,'{"id":"t20","date":"2026-12-20","title":"Buffer / critical monitoring","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":false}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t21',null,'{"id":"t21","date":"2026-12-21","title":"Follow up pending client acknowledgements","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t22',null,'{"id":"t22","date":"2026-12-22","title":"Resolve technical issues and validate launch readiness","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t23',null,'{"id":"t23","date":"2026-12-23","title":"Full CS migration; go-live announcement","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t24',null,'{"id":"t24","date":"2026-12-24","title":"Update CS signatures and portal contact details","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t25',null,'{"id":"t25","date":"2026-12-25","title":"Holiday / emergency monitoring","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":false}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t26',null,'{"id":"t26","date":"2026-12-26","title":"Review old number incoming calls and quality","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t27',null,'{"id":"t27","date":"2026-12-27","title":"Buffer / backup verification","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":false}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t28',null,'{"id":"t28","date":"2026-12-28","title":"Follow up clients still using old number","owner":"","team":"CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t29',null,'{"id":"t29","date":"2026-12-29","title":"Final targeted reminders; export Smartflo records","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t30',null,'{"id":"t30","date":"2026-12-30","title":"Final testing, management approval and review","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('tasks','t31',null,'{"id":"t31","date":"2026-12-31","title":"Confirm CS cutover and closure readiness","owner":"","team":"Tech / CS","status":"Pending","notes":"","required":true}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('campaigns','c1',null,'{"id":"c1","date":"2026-12-07","channel":"Email","title":"Announcement – all clients","status":"Pending","target":0,"sent":0,"delivered":0,"notes":""}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('campaigns','c2',null,'{"id":"c2","date":"2026-12-08","channel":"WhatsApp","title":"Announcement – all opted-in clients","status":"Pending","target":0,"sent":0,"delivered":0,"notes":""}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('campaigns','c3',null,'{"id":"c3","date":"2026-12-14","channel":"Email","title":"Reminder","status":"Pending","target":0,"sent":0,"delivered":0,"notes":""}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('campaigns','c4',null,'{"id":"c4","date":"2026-12-15","channel":"WhatsApp","title":"Reminder","status":"Pending","target":0,"sent":0,"delivered":0,"notes":""}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('campaigns','c5',null,'{"id":"c5","date":"2026-12-16","channel":"Calls","title":"Direct follow-up, Dec 16–22","status":"Pending","target":0,"sent":0,"delivered":0,"notes":""}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('campaigns','c6',null,'{"id":"c6","date":"2026-12-23","channel":"Email","title":"Go-live notification","status":"Pending","target":0,"sent":0,"delivered":0,"notes":""}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('campaigns','c7',null,'{"id":"c7","date":"2026-12-23","channel":"WhatsApp","title":"Go-live notification","status":"Pending","target":0,"sent":0,"delivered":0,"notes":""}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('campaigns','c8',null,'{"id":"c8","date":"2026-12-29","channel":"Email","title":"Final targeted reminder","status":"Pending","target":0,"sent":0,"delivered":0,"notes":""}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('campaigns','c9',null,'{"id":"c9","date":"2026-12-30","channel":"WhatsApp","title":"Final targeted reminder","status":"Pending","target":0,"sent":0,"delivered":0,"notes":""}'::jsonb) on conflict do nothing;
insert into public.mission_records(kind,id,owner,data) values ('settings','launch',null,'{"id":"launch","verified":false,"approved":false,"notes":""}'::jsonb) on conflict do nothing;
-- Create/invite users in Authentication > Users first. Then assign each role:
-- insert into public.mission_members(user_id,role)
-- select id,'admin' from auth.users where email='admin@your-company.example';
-- Use manager, executive or management for other authorized staff.
