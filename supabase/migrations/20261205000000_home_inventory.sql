create schema inventory_private;

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80)
);

create table public.members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  user_id uuid not null,
  display_name text not null check (char_length(display_name) between 1 and 60),
  is_admin boolean not null default false,
  active boolean not null default true
);

create unique index members_active_user_in_household
  on public.members(household_id, user_id) where active;
create unique index members_one_active_admin
  on public.members(household_id) where active and is_admin;
create index members_user on public.members(user_id) where active;

create table public.products (
  id uuid primary key,
  household_id uuid not null references public.households(id),
  name text not null check (char_length(name) between 1 and 120),
  unit text not null check (char_length(unit) between 1 and 20),
  barcode text check (char_length(barcode) between 1 and 80),
  quantity integer not null check (quantity between 0 and 9999999),
  threshold integer check (threshold between 0 and 9999999),
  default_store text check (char_length(default_store) between 1 and 80),
  trip_store text check (char_length(trip_store) <= 80),
  unique (household_id, barcode)
);

create table public.movements (
  id uuid primary key,
  household_id uuid not null references public.households(id),
  product_id uuid not null references public.products(id),
  member_id uuid not null references public.members(id),
  actor_name text not null,
  kind text not null check (kind in ('initial', 'purchase', 'use', 'undo')),
  quantity integer not null check (quantity between 0 and 9999999),
  quantity_after integer not null check (quantity_after between 0 and 9999999),
  created_at timestamptz not null default clock_timestamp(),
  reverses uuid unique references public.movements(id),
  check (quantity > 0 or kind = 'initial'),
  check ((kind = 'undo') = (reverses is not null))
);

create index movements_household_history on public.movements(household_id, created_at desc, id desc);
create unique index movements_initial_product on public.movements(product_id) where kind = 'initial';

create table inventory_private.recovery (
  household_id uuid primary key references public.households(id),
  code_hash bytea not null unique
);

create table inventory_private.invites (
  code_hash bytea primary key,
  household_id uuid not null references public.households(id),
  expires_at timestamptz not null,
  used_by uuid references public.members(id)
);

create function inventory_private.code_hash(p_code text)
returns bytea language sql immutable strict set search_path = pg_catalog
as $$
  select sha256(convert_to(p_code, 'UTF8'))
$$;

create function inventory_private.active_in(p_household_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select exists (
    select 1
    from public.members
    where household_id = p_household_id and user_id = (select auth.uid()) and active
  )
$$;

create function inventory_private.require_member(p_household_id uuid, p_admin boolean default false)
returns public.members language plpgsql set search_path = pg_catalog
as $$
declare
  v_member public.members;
begin
  select * into v_member from public.members
    where household_id = p_household_id and user_id = (select auth.uid()) and active
    for share;
  if not found or (p_admin and not v_member.is_admin) then
    raise exception 'NOT_ALLOWED';
  end if;
  return v_member;
end
$$;

alter table public.households enable row level security;
alter table public.members enable row level security;
alter table public.products enable row level security;
alter table public.movements enable row level security;

create policy household_read on public.households for select to authenticated
  using (inventory_private.active_in(id));
create policy members_read on public.members for select to authenticated
  using (inventory_private.active_in(household_id));
create policy product_read on public.products for select to authenticated
  using (inventory_private.active_in(household_id));
create policy movement_read on public.movements for select to authenticated
  using (inventory_private.active_in(household_id));

revoke all on public.households, public.members, public.products, public.movements
  from public, anon, authenticated;
grant select on public.households, public.members, public.products, public.movements to authenticated;
revoke all on schema inventory_private from public, anon, authenticated;
revoke all on all tables in schema inventory_private from public, anon, authenticated;
grant usage on schema inventory_private to authenticated;
revoke execute on all functions in schema inventory_private from public, anon, authenticated;
grant execute on function inventory_private.active_in(uuid) to authenticated;

create function public.create_household(p_name text, p_display_name text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_user uuid := auth.uid();
  v_household uuid;
  v_member uuid;
  v_code text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if v_user is null then raise exception 'NOT_ALLOWED'; end if;
  if coalesce(char_length(btrim(p_name)), 0) not between 1 and 80
    or coalesce(char_length(btrim(p_display_name)), 0) not between 1 and 60 then
    raise exception 'BAD_INPUT';
  end if;
  insert into public.households(name) values (btrim(p_name)) returning id into v_household;
  insert into public.members(household_id, user_id, display_name, is_admin)
    values (v_household, v_user, btrim(p_display_name), true)
    returning id into v_member;
  insert into inventory_private.recovery(household_id, code_hash)
    values (v_household, inventory_private.code_hash(v_code));
  return jsonb_build_object('household_id', v_household, 'member_id', v_member, 'recovery_code', v_code);
end
$$;

create function public.create_invite(p_household_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_code text := replace(gen_random_uuid()::text, '-', '');
begin
  if not inventory_private.active_in(p_household_id) then raise exception 'NOT_ALLOWED'; end if;
  perform id from public.households where id = p_household_id for update;
  perform inventory_private.require_member(p_household_id, true);
  insert into inventory_private.invites(code_hash, household_id, expires_at)
    values (inventory_private.code_hash(v_code), p_household_id, now() + interval '7 days');
  return jsonb_build_object('invite_code', v_code);
end
$$;

create function public.join_household(p_invite_code text, p_display_name text)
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

  select id into v_member from public.members
    where household_id = v_invite.household_id and user_id = v_user and active;
  if v_invite.used_by is not null and v_invite.used_by is distinct from v_member then
    raise exception 'INVITE_INVALID';
  end if;
  if v_member is null then
    insert into public.members(household_id, user_id, display_name)
      values (v_invite.household_id, v_user, btrim(p_display_name)) returning id into v_member;
  end if;
  update inventory_private.invites set used_by = v_member where code_hash = v_hash;
  return jsonb_build_object('household_id', v_invite.household_id, 'member_id', v_member);
end
$$;

create function public.revoke_member(p_member_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_target public.members;
begin
  select * into v_target from public.members where id = p_member_id;
  if not inventory_private.active_in(v_target.household_id) then raise exception 'NOT_ALLOWED'; end if;
  perform id from public.households where id = v_target.household_id for update;
  perform inventory_private.require_member(v_target.household_id, true);
  if v_target.is_admin then raise exception 'ADMIN_REQUIRED'; end if;
  update public.members set active = false where id = p_member_id;
  return jsonb_build_object('member_id', p_member_id);
end
$$;

create function public.recover_household(p_recovery_code text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_user uuid := auth.uid();
  v_hash bytea;
  v_household uuid;
  v_name text;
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
  update public.members set active = false
    where household_id = v_household and (is_admin or user_id = v_user) and active;
  delete from inventory_private.invites where household_id = v_household and used_by is null;
  insert into public.members(household_id, user_id, display_name, is_admin)
    values (v_household, v_user, v_name, true) returning id into v_member;
  return jsonb_build_object('household_id', v_household, 'member_id', v_member, 'recovery_code', v_code);
end
$$;

create function public.create_product(
  p_request_id uuid, p_household_id uuid, p_name text, p_unit text, p_barcode text,
  p_quantity integer, p_threshold integer, p_default_store text
)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_member public.members;
  v_initial public.movements;
  v_barcode text := nullif(btrim(p_barcode), '');
  v_store text := nullif(btrim(p_default_store), '');
begin
  if not inventory_private.active_in(p_household_id) then raise exception 'NOT_ALLOWED'; end if;
  perform id from public.households where id = p_household_id for update;
  v_member := inventory_private.require_member(p_household_id);
  if p_request_id is null or coalesce(char_length(btrim(p_name)), 0) not between 1 and 120
    or coalesce(char_length(btrim(p_unit)), 0) not between 1 and 20
    or char_length(v_barcode) > 80 or char_length(v_store) > 80
    or p_quantity is null or p_quantity not between 0 and 9999999
    or p_threshold not between 0 and 9999999 then
    raise exception 'BAD_INPUT';
  end if;

  select * into v_initial from public.movements where product_id = p_request_id and kind = 'initial';
  if found then
    if v_initial.member_id <> v_member.id or v_initial.household_id <> p_household_id
      or v_initial.quantity <> p_quantity then
      raise exception 'REQUEST_CONFLICT';
    end if;
  else
    if v_barcode is not null and exists (
      select 1 from public.products where household_id = p_household_id and barcode = v_barcode
    ) then
      raise exception 'BARCODE_EXISTS';
    end if;
    insert into public.products(id, household_id, name, unit, barcode, quantity, threshold, default_store)
      values (p_request_id, p_household_id, btrim(p_name), btrim(p_unit), v_barcode, p_quantity, p_threshold, v_store);
    insert into public.movements(id, household_id, product_id, member_id, actor_name, kind, quantity, quantity_after)
      values (gen_random_uuid(), p_household_id, p_request_id, v_member.id, v_member.display_name,
        'initial', p_quantity, p_quantity)
      returning * into v_initial;
  end if;
  return jsonb_build_object('product_id', p_request_id, 'movement_id', v_initial.id, 'quantity', v_initial.quantity_after);
end
$$;

create function inventory_private.write_movement(
  p_request_id uuid, p_product public.products, p_member public.members,
  p_kind text, p_quantity integer, p_delta integer, p_reverses uuid
)
returns jsonb language plpgsql set search_path = pg_catalog
as $$
declare
  v_saved public.movements;
  v_quantity integer;
begin
  if p_request_id is null then raise exception 'BAD_INPUT'; end if;
  select * into v_saved from public.movements where id = p_request_id;
  if found then
    if v_saved.product_id <> p_product.id or v_saved.member_id <> p_member.id
      or v_saved.kind <> p_kind or v_saved.quantity <> p_quantity
      or v_saved.reverses is distinct from p_reverses then
      raise exception 'REQUEST_CONFLICT';
    end if;
    return jsonb_build_object('movement_id', v_saved.id, 'quantity', v_saved.quantity_after);
  end if;

  if p_reverses is not null and exists (select 1 from public.movements where reverses = p_reverses) then
    raise exception 'ALREADY_UNDONE';
  end if;
  v_quantity := p_product.quantity + p_delta;
  if v_quantity < 0 then
    raise exception 'STOCK_INSUFFICIENT' using detail = p_product.quantity::text;
  end if;
  if v_quantity > 9999999 then raise exception 'STOCK_LIMIT'; end if;

  update public.products
    set quantity = v_quantity,
        trip_store = case when v_quantity > p_product.threshold then null else p_product.trip_store end
    where id = p_product.id;
  insert into public.movements(id, household_id, product_id, member_id, actor_name, kind, quantity, quantity_after, reverses)
    values (p_request_id, p_product.household_id, p_product.id, p_member.id, p_member.display_name,
      p_kind, p_quantity, v_quantity, p_reverses);
  return jsonb_build_object('movement_id', p_request_id, 'quantity', v_quantity);
end
$$;

create function public.adjust_stock(p_request_id uuid, p_product_id uuid, p_kind text, p_quantity integer)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_member public.members;
begin
  if p_kind is null or p_kind not in ('purchase', 'use')
    or p_quantity is null or p_quantity not between 1 and 9999999 then
    raise exception 'BAD_INPUT';
  end if;
  select * into v_product from public.products
    where id = p_product_id and inventory_private.active_in(household_id) for update;
  v_member := inventory_private.require_member(v_product.household_id);
  return inventory_private.write_movement(p_request_id, v_product, v_member, p_kind, p_quantity,
    case when p_kind = 'use' then -p_quantity else p_quantity end, null);
end
$$;

create function public.undo_stock(p_request_id uuid, p_movement_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_original public.movements;
  v_product public.products;
  v_member public.members;
begin
  select * into v_original from public.movements
    where id = p_movement_id and inventory_private.active_in(household_id);
  select * into v_product from public.products where id = v_original.product_id for update;
  v_member := inventory_private.require_member(v_product.household_id);
  if v_original.kind not in ('purchase', 'use') then raise exception 'BAD_INPUT'; end if;
  return inventory_private.write_movement(p_request_id, v_product, v_member, 'undo', v_original.quantity,
    case when v_original.kind = 'purchase' then -v_original.quantity else v_original.quantity end, p_movement_id);
end
$$;

create function public.set_trip_store(p_product_id uuid, p_store text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_product public.products;
begin
  if char_length(btrim(p_store)) > 80 then raise exception 'BAD_INPUT'; end if;
  select * into v_product from public.products
    where id = p_product_id and inventory_private.active_in(household_id) for update;
  perform inventory_private.require_member(v_product.household_id);
  if v_product.threshold is null or v_product.quantity > v_product.threshold then
    raise exception 'PURCHASE_NOT_NEEDED';
  end if;
  update public.products set trip_store = btrim(p_store) where id = p_product_id;
  return jsonb_build_object('product_id', p_product_id);
end
$$;

create function public.update_product_settings(p_product_id uuid, p_threshold integer, p_default_store text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_store text := nullif(btrim(p_default_store), '');
begin
  if p_threshold not between 0 and 9999999 or char_length(v_store) > 80 then raise exception 'BAD_INPUT'; end if;
  select * into v_product from public.products
    where id = p_product_id and inventory_private.active_in(household_id) for update;
  perform inventory_private.require_member(v_product.household_id);
  update public.products set threshold = p_threshold, default_store = v_store,
    trip_store = case when p_threshold is null or quantity > p_threshold then null else trip_store end
    where id = p_product_id;
  return jsonb_build_object('product_id', p_product_id);
end
$$;

revoke execute on function inventory_private.write_movement(uuid, public.products, public.members, text, integer, integer, uuid)
  from public, anon, authenticated;

revoke execute on function public.create_household(text, text), public.create_invite(uuid),
  public.join_household(text, text), public.revoke_member(uuid), public.recover_household(text),
  public.create_product(uuid, uuid, text, text, text, integer, integer, text),
  public.adjust_stock(uuid, uuid, text, integer), public.undo_stock(uuid, uuid),
  public.set_trip_store(uuid, text), public.update_product_settings(uuid, integer, text)
  from public, anon, authenticated;

grant execute on function public.create_household(text, text), public.create_invite(uuid),
  public.join_household(text, text), public.revoke_member(uuid), public.recover_household(text),
  public.create_product(uuid, uuid, text, text, text, integer, integer, text),
  public.adjust_stock(uuid, uuid, text, integer), public.undo_stock(uuid, uuid),
  public.set_trip_store(uuid, text), public.update_product_settings(uuid, integer, text)
  to authenticated;
