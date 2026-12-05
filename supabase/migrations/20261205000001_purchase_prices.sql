alter table public.movements
  add column purchase_total_yen integer,
  add constraint movements_purchase_total_yen_check check (
    purchase_total_yen is null
    or (kind = 'purchase' and purchase_total_yen between 0 and 999999999)
  );

create function inventory_private.write_movement(
  p_request_id uuid, p_product public.products, p_member public.members,
  p_kind text, p_quantity integer, p_delta integer, p_reverses uuid, p_total_yen integer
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
      or v_saved.reverses is distinct from p_reverses
      or v_saved.purchase_total_yen is distinct from p_total_yen then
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
  insert into public.movements(
    id, household_id, product_id, member_id, actor_name, kind, quantity, quantity_after, reverses, purchase_total_yen
  ) values (
    p_request_id, p_product.household_id, p_product.id, p_member.id, p_member.display_name,
    p_kind, p_quantity, v_quantity, p_reverses, p_total_yen
  ) on conflict (id) do nothing;
  if not found then raise exception 'REQUEST_CONFLICT'; end if;
  return jsonb_build_object('movement_id', p_request_id, 'quantity', v_quantity);
end
$$;

-- Existing stock and undo calls continue to use the same function signature.
create or replace function inventory_private.write_movement(
  p_request_id uuid, p_product public.products, p_member public.members,
  p_kind text, p_quantity integer, p_delta integer, p_reverses uuid
)
returns jsonb language sql set search_path = pg_catalog
as $$
  select inventory_private.write_movement(
    p_request_id, p_product, p_member, p_kind, p_quantity, p_delta, p_reverses, null::integer
  )
$$;

create function public.record_purchase(
  p_request_id uuid, p_product_id uuid, p_quantity integer, p_total_yen integer
)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_member public.members;
begin
  if p_quantity is null or p_quantity not between 1 and 9999999
    or p_total_yen not between 0 and 999999999 then
    raise exception 'BAD_INPUT';
  end if;
  select * into v_product from public.products
    where id = p_product_id and inventory_private.active_in(household_id) for update;
  v_member := inventory_private.require_member(v_product.household_id);
  return inventory_private.write_movement(
    p_request_id, v_product, v_member, 'purchase', p_quantity, p_quantity, null, p_total_yen
  );
end
$$;

revoke execute on function inventory_private.write_movement(
  uuid, public.products, public.members, text, integer, integer, uuid, integer
) from public, anon, authenticated;

revoke execute on function public.record_purchase(uuid, uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.record_purchase(uuid, uuid, integer, integer) to authenticated;

notify pgrst, 'reload schema';
