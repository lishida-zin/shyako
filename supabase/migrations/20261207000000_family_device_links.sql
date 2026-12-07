-- Self-pairing links keep using the member who issued the link.
alter table inventory_private.device_links
  add column target_member_id uuid references public.members(id);

create function public.create_family_device_link(p_household_id uuid, p_member_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_source inventory_private.member_devices;
  v_target public.members;
  v_code text := replace(gen_random_uuid()::text, '-', '');
begin
  if not inventory_private.active_in(p_household_id) then raise exception 'NOT_ALLOWED'; end if;
  perform id from public.households where id = p_household_id for update;
  perform inventory_private.require_member(p_household_id, true);
  v_source := inventory_private.current_device(p_household_id);

  select * into v_target from public.members
    where id = p_member_id and household_id = p_household_id and active and not is_admin
    for share;
  if not found then raise exception 'NOT_ALLOWED'; end if;

  insert into inventory_private.device_links(code_hash, source_device_id, target_member_id, expires_at)
    values (inventory_private.code_hash(v_code), v_source.id, v_target.id, clock_timestamp() + interval '10 minutes');
  return jsonb_build_object('device_code', v_code, 'display_name', v_target.display_name);
end
$$;

revoke execute on function public.create_family_device_link(uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_family_device_link(uuid, uuid) to authenticated;

create or replace function public.join_device(p_device_code text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_user uuid := auth.uid();
  v_code text := lower(btrim(p_device_code));
  v_hash bytea;
  v_household uuid;
  v_link inventory_private.device_links;
  v_source inventory_private.member_devices;
  v_target uuid;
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
    select d.* into v_source
      from inventory_private.member_devices d
      join public.members m on m.id = d.member_id
      where d.id = v_link.source_device_id and d.revoked_at is null and m.active
      for share of m;
    if not found then raise exception 'DEVICE_LINK_INVALID'; end if;

    v_target := coalesce(v_link.target_member_id, v_source.member_id);
    perform id from public.members
      where id = v_target and household_id = v_household and active
      for share;
    if not found then raise exception 'DEVICE_LINK_INVALID'; end if;

    if v_device.id is not null then
      if v_device.member_id = v_target then raise exception 'DEVICE_ALREADY_LINKED'; end if;
      raise exception 'DEVICE_MEMBERSHIP_CONFLICT';
    end if;

    insert into inventory_private.member_devices(household_id, member_id, user_id)
      values (v_household, v_target, v_user) returning * into v_device;
    update inventory_private.device_links set recipient_device_id = v_device.id where code_hash = v_hash;
  end if;
  return jsonb_build_object('household_id', v_household, 'member_id', v_device.member_id);
end
$$;

notify pgrst, 'reload schema';
