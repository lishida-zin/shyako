create table inventory_private.member_devices (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  member_id uuid not null references public.members(id),
  user_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz
);

create unique index member_devices_active_user on inventory_private.member_devices(household_id, user_id)
  where revoked_at is null;
create index member_devices_active_member on inventory_private.member_devices(member_id)
  where revoked_at is null;
create index member_devices_memberships on inventory_private.member_devices(user_id)
  where revoked_at is null;

create table inventory_private.device_links (
  code_hash bytea primary key,
  source_device_id uuid not null references inventory_private.member_devices(id),
  expires_at timestamptz not null,
  recipient_device_id uuid references inventory_private.member_devices(id)
);

revoke all on inventory_private.member_devices, inventory_private.device_links from public, anon, authenticated;

insert into inventory_private.member_devices(household_id, member_id, user_id)
  select household_id, id, user_id from public.members where active;

drop index public.members_active_user_in_household;
drop index public.members_user;

create function inventory_private.sync_member_devices()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    if new.active then
      insert into inventory_private.member_devices(household_id, member_id, user_id)
        values (new.household_id, new.id, new.user_id);
    end if;
  elsif old.active and not new.active then
    update inventory_private.member_devices set revoked_at = clock_timestamp()
      where member_id = new.id and revoked_at is null;
  end if;
  return new;
end
$$;

create trigger members_sync_devices after insert or update of active on public.members
  for each row execute function inventory_private.sync_member_devices();

create function inventory_private.current_device(p_household_id uuid)
returns inventory_private.member_devices language sql stable set search_path = pg_catalog
as $$
  select d.*
    from inventory_private.member_devices d join public.members m on m.id = d.member_id
    where d.household_id = p_household_id and d.user_id = (select auth.uid())
      and d.revoked_at is null and m.active
$$;

revoke execute on function inventory_private.sync_member_devices(), inventory_private.current_device(uuid)
  from public, anon, authenticated;

create or replace function inventory_private.active_in(p_household_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select (inventory_private.current_device(p_household_id)).id is not null
$$;

create or replace function inventory_private.require_member(p_household_id uuid, p_admin boolean default false)
returns public.members language plpgsql set search_path = pg_catalog
as $$
declare
  v_device inventory_private.member_devices := inventory_private.current_device(p_household_id);
  v_member public.members;
begin
  -- Lock the member first, matching member revocation before it closes each of the member's devices.
  select * into v_member from public.members where id = v_device.member_id and active for share;
  if not found or (p_admin and not v_member.is_admin) then raise exception 'NOT_ALLOWED'; end if;
  perform id from inventory_private.member_devices where id = v_device.id and revoked_at is null for share;
  if not found then raise exception 'NOT_ALLOWED'; end if;
  return v_member;
end
$$;

create function public.is_inventory_member(p_household_id uuid)
returns boolean language sql stable set search_path = pg_catalog
as $$
  select inventory_private.active_in(p_household_id)
$$;

create function public.my_households()
returns jsonb language sql stable security definer set search_path = pg_catalog
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', h.id, 'name', h.name, 'member_id', m.id, 'is_admin', m.is_admin, 'display_name', m.display_name
  ) order by h.name, h.id), '[]'::jsonb)
    from inventory_private.member_devices d
    join public.members m on m.id = d.member_id
    join public.households h on h.id = d.household_id
    where d.user_id = (select auth.uid()) and d.revoked_at is null and m.active
$$;

create function public.create_device_link(p_household_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_source inventory_private.member_devices;
  v_code text := replace(gen_random_uuid()::text, '-', '');
begin
  if not inventory_private.active_in(p_household_id) then raise exception 'NOT_ALLOWED'; end if;
  perform id from public.households where id = p_household_id for update;
  perform inventory_private.require_member(p_household_id);
  v_source := inventory_private.current_device(p_household_id);
  insert into inventory_private.device_links(code_hash, source_device_id, expires_at)
    values (inventory_private.code_hash(v_code), v_source.id, clock_timestamp() + interval '10 minutes');
  return jsonb_build_object('device_code', v_code);
end
$$;

create function public.join_device(p_device_code text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_user uuid := auth.uid();
  v_code text := lower(btrim(p_device_code));
  v_hash bytea;
  v_household uuid;
  v_link inventory_private.device_links;
  v_source inventory_private.member_devices;
  v_device inventory_private.member_devices;
begin
  if v_user is null then raise exception 'NOT_ALLOWED'; end if;
  if v_code is null or v_code !~ '^[0-9a-f]{32}$' then raise exception 'DEVICE_LINK_INVALID'; end if;
  v_hash := inventory_private.code_hash(v_code);
  select d.household_id into v_household
    from inventory_private.device_links l join inventory_private.member_devices d on d.id = l.source_device_id
    where l.code_hash = v_hash and l.expires_at > clock_timestamp();
  if not found then raise exception 'DEVICE_LINK_INVALID'; end if;

  -- Serialize link claims with device revocation, household invites, and admin recovery.
  perform id from public.households where id = v_household for update;
  select * into v_link from inventory_private.device_links where code_hash = v_hash;
  if not found or v_link.expires_at <= clock_timestamp() then raise exception 'DEVICE_LINK_INVALID'; end if;
  v_device := inventory_private.current_device(v_household);

  if v_link.recipient_device_id is not null then
    if v_link.recipient_device_id is distinct from v_device.id then raise exception 'DEVICE_LINK_INVALID'; end if;
  else
    select * into strict v_source from inventory_private.member_devices where id = v_link.source_device_id;
    if v_source.revoked_at is not null or not exists (
      select 1 from public.members where id = v_source.member_id and active
    ) then
      raise exception 'DEVICE_LINK_INVALID';
    end if;
    if v_device.id is not null then
      if v_device.member_id = v_source.member_id then raise exception 'DEVICE_ALREADY_LINKED'; end if;
      raise exception 'DEVICE_MEMBERSHIP_CONFLICT';
    end if;

    insert into inventory_private.member_devices(household_id, member_id, user_id)
      values (v_household, v_source.member_id, v_user) returning * into v_device;
    update inventory_private.device_links set recipient_device_id = v_device.id where code_hash = v_hash;
  end if;
  return jsonb_build_object('household_id', v_household, 'member_id', v_device.member_id);
end
$$;

create function public.list_my_devices(p_household_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_current inventory_private.member_devices := inventory_private.current_device(p_household_id);
begin
  if v_current.id is null then raise exception 'NOT_ALLOWED'; end if;
  return (
    select jsonb_agg(jsonb_build_object('id', id, 'created_at', created_at, 'is_current', id = v_current.id)
      order by created_at, id)
      from inventory_private.member_devices where member_id = v_current.member_id and revoked_at is null
  );
end
$$;

create function public.revoke_my_device(p_household_id uuid, p_device_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_current inventory_private.member_devices;
begin
  if not inventory_private.active_in(p_household_id) then raise exception 'NOT_ALLOWED'; end if;
  perform id from public.households where id = p_household_id for update;
  perform inventory_private.require_member(p_household_id);
  v_current := inventory_private.current_device(p_household_id);
  if p_device_id = v_current.id then raise exception 'DEVICE_CURRENT'; end if;

  update inventory_private.member_devices set revoked_at = coalesce(revoked_at, clock_timestamp())
    where id = p_device_id and member_id = v_current.member_id;
  if not found then raise exception 'NOT_ALLOWED'; end if;
  return jsonb_build_object('device_id', p_device_id);
end
$$;

create or replace function public.join_household(p_invite_code text, p_display_name text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_user uuid := auth.uid();
  v_hash bytea;
  v_invite inventory_private.invites;
  v_member uuid;
begin
  if v_user is null then raise exception 'NOT_ALLOWED'; end if;
  if p_invite_code is null or btrim(p_invite_code) !~ '^[a-f0-9]{32}$' then
    raise exception 'INVITE_INVALID';
  end if;
  if coalesce(char_length(btrim(p_display_name)), 0) not between 1 and 60 then
    raise exception 'BAD_INPUT';
  end if;
  v_hash := inventory_private.code_hash(btrim(p_invite_code));
  select * into v_invite from inventory_private.invites where code_hash = v_hash;
  if not found then raise exception 'INVITE_INVALID'; end if;

  perform id from public.households where id = v_invite.household_id for update;
  select * into v_invite from inventory_private.invites where code_hash = v_hash;
  if not found or v_invite.expires_at <= now() then raise exception 'INVITE_INVALID'; end if;

  v_member := (inventory_private.current_device(v_invite.household_id)).member_id;
  if v_invite.used_by is not null then
    if v_invite.used_by is distinct from v_member then raise exception 'INVITE_INVALID'; end if;
    return jsonb_build_object('household_id', v_invite.household_id, 'member_id', v_member);
  end if;
  if v_member is not null then raise exception 'INVITE_ALREADY_MEMBER'; end if;
  insert into public.members(household_id, user_id, display_name)
    values (v_invite.household_id, v_user, btrim(p_display_name)) returning id into v_member;
  update inventory_private.invites set used_by = v_member where code_hash = v_hash;
  return jsonb_build_object('household_id', v_invite.household_id, 'member_id', v_member);
end
$$;

create or replace function public.recover_household(p_recovery_code text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_user uuid := auth.uid();
  v_hash bytea;
  v_household uuid;
  v_name text;
  v_current_member uuid;
  v_member uuid;
  v_code text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if v_user is null then raise exception 'NOT_ALLOWED'; end if;
  if p_recovery_code is null or lower(btrim(p_recovery_code)) !~ '^[a-f0-9]{64}$' then
    raise exception 'RECOVERY_INVALID';
  end if;
  v_hash := inventory_private.code_hash(lower(btrim(p_recovery_code)));
  select household_id into v_household from inventory_private.recovery where code_hash = v_hash;
  if not found then raise exception 'RECOVERY_INVALID'; end if;

  perform id from public.households where id = v_household for update;
  update inventory_private.recovery set code_hash = inventory_private.code_hash(v_code)
    where household_id = v_household and code_hash = v_hash;
  if not found then raise exception 'RECOVERY_INVALID'; end if;
  select display_name into strict v_name from public.members
    where household_id = v_household and active and is_admin;
  v_current_member := (inventory_private.current_device(v_household)).member_id;
  update public.members set active = false
    where household_id = v_household and (is_admin or id = v_current_member) and active;
  delete from inventory_private.invites where household_id = v_household and used_by is null;
  insert into public.members(household_id, user_id, display_name, is_admin)
    values (v_household, v_user, v_name, true) returning id into v_member;
  return jsonb_build_object('household_id', v_household, 'member_id', v_member, 'recovery_code', v_code);
end
$$;

revoke execute on function public.is_inventory_member(uuid), public.my_households(),
  public.create_device_link(uuid), public.join_device(text),
  public.list_my_devices(uuid), public.revoke_my_device(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.is_inventory_member(uuid), public.my_households(),
  public.create_device_link(uuid), public.join_device(text),
  public.list_my_devices(uuid), public.revoke_my_device(uuid, uuid)
  to authenticated;

notify pgrst, 'reload schema';
