-- Run once after the Mission Astra base schema, for new or existing installations.
begin;

create or replace function public.assign_created_mission_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  assigned_role text := new.raw_app_meta_data->>'mission_astra_role';
begin
  -- Only privileged Auth operations can supply app metadata.
  if assigned_role is null then return new; end if;
  if assigned_role not in ('executive','manager','management') then
    raise exception 'Invalid Mission Astra role';
  end if;
  insert into public.mission_members(user_id,role) values (new.id,assigned_role);
  return new;
end;
$$;
revoke all on function public.assign_created_mission_user() from public, anon, authenticated;
drop trigger if exists assign_created_mission_user on auth.users;
create trigger assign_created_mission_user after insert on auth.users
for each row execute function public.assign_created_mission_user();

create or replace function public.mission_can_create_users()
returns boolean language sql stable security invoker set search_path = '' as $$
  select coalesce(public.mission_role() = 'admin', false)
    and exists (select 1 from pg_catalog.pg_trigger
                where tgrelid = (select c.oid from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname='auth' and c.relname='users')
                  and tgname = 'assign_created_mission_user' and tgenabled in ('O','A'));
$$;
revoke all on function public.mission_can_create_users() from public, anon;
grant execute on function public.mission_can_create_users() to authenticated;
-- Directory includes existing non-admin mission accounts, including accounts set up with SQL.
create or replace function public.mission_user_directory()
returns table (id uuid, email text, role text)
language plpgsql stable security definer set search_path='' as $$
begin
  if public.mission_role() is distinct from 'admin' then
    raise exception 'Admin access required' using errcode='42501';
  end if;
  return query select u.id, u.email::text, m.role
    from public.mission_members m join auth.users u on u.id=m.user_id
    where m.role in ('executive','manager','management') and u.id <> auth.uid()
    order by lower(u.email);
end $$;
revoke all on function public.mission_user_directory() from public, anon;
grant execute on function public.mission_user_directory() to authenticated;

-- Account and assignment changes commit or roll back together with the Auth operation.
create or replace function public.sync_mission_account()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  previous_role text;
  next_owner text;
  requested_role text;
  is_edit boolean := false;
begin
  if tg_op='UPDATE' then
    is_edit := new.raw_app_meta_data->>'mission_astra_edit' is distinct from old.raw_app_meta_data->>'mission_astra_edit';
    if not is_edit and new.email is not distinct from old.email then return new; end if;
  end if;
  select m.role into previous_role from public.mission_members m where user_id=old.id for update;
  if is_edit then
    requested_role := new.raw_app_meta_data->>'mission_astra_role';
    if previous_role is null or previous_role='admin' or requested_role is null
       or requested_role not in ('executive','manager','management') then
      raise exception 'Invalid mission account or role';
    end if;
    update public.mission_members set role=requested_role where user_id=old.id;
  end if;
  if tg_op='DELETE' and previous_role='admin' then raise exception 'Remove the admin membership before deleting this account'; end if;
  if tg_op='UPDATE' then next_owner := lower(btrim(new.email)); end if;
  if previous_role is not null and lower(btrim(old.email)) is distinct from next_owner then
    update public.mission_records set owner=next_owner,
      data=jsonb_set(data,'{owner}',to_jsonb(coalesce(next_owner,'')))
    where kind in ('clients','tasks','issues') and lower(btrim(owner))=lower(btrim(old.email));
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.sync_mission_account() from public, anon, authenticated;
drop trigger if exists sync_mission_account on auth.users;
create trigger sync_mission_account before update of email,raw_app_meta_data or delete on auth.users
for each row execute function public.sync_mission_account();

-- An old access token must not retain access to an email that was reassigned.
create or replace function public.mission_login_email()
returns text language sql stable security definer set search_path='' as $$
  select lower(email) from auth.users where id=auth.uid()
$$;
revoke all on function public.mission_login_email() from public, anon;
grant execute on function public.mission_login_email() to authenticated;
drop policy if exists current_client_owner on public.mission_records;
create policy current_client_owner on public.mission_records as restrictive for select to authenticated
using (public.mission_role()<>'executive' or kind<>'clients' or lower(btrim(owner))=public.mission_login_email());
drop policy if exists current_update_owner on public.mission_records;
create policy current_update_owner on public.mission_records as restrictive for update to authenticated
using (public.mission_role()<>'executive' or lower(btrim(owner))=public.mission_login_email())
with check (public.mission_role()<>'executive' or lower(btrim(owner))=public.mission_login_email());
drop policy if exists current_insert_owner on public.mission_records;
create policy current_insert_owner on public.mission_records as restrictive for insert to authenticated
with check (public.mission_role()<>'executive' or lower(btrim(owner))=public.mission_login_email());


commit;
