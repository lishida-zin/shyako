alter table public.products
  add column order_id uuid,
  add column ordered_store text;

alter table public.movements add column completed_order_id uuid;

create function public.set_product_order(p_product_id uuid, p_ordered boolean, p_order_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_product public.products;
begin
  if p_ordered is null then raise exception 'BAD_INPUT'; end if;
  select * into v_product from public.products
    where id = p_product_id and inventory_private.active_in(household_id) for update;
  perform inventory_private.require_member(v_product.household_id);
  if v_product.archived_at is not null then raise exception 'PRODUCT_ARCHIVED'; end if;

  if p_ordered then
    if v_product.order_id is not null then return jsonb_build_object('order_id', v_product.order_id); end if;
    if v_product.threshold is null or v_product.quantity > v_product.threshold then
      raise exception 'PURCHASE_NOT_NEEDED';
    end if;
    update public.products set order_id = gen_random_uuid(), ordered_store = coalesce(trip_store, default_store)
      where id = p_product_id returning order_id into v_product.order_id;
  elsif v_product.order_id is not null then
    if v_product.order_id is distinct from p_order_id then raise exception 'ORDER_CHANGED'; end if;
    update public.products set order_id = null, ordered_store = null where id = p_product_id;
    v_product.order_id := null;
  end if;
  return jsonb_build_object('order_id', v_product.order_id);
end
$$;

create function public.record_order_delivery(p_request_id uuid, p_product_id uuid, p_order_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_previous public.movements;
  v_saved jsonb;
begin
  if p_request_id is null or p_order_id is null then raise exception 'BAD_INPUT'; end if;
  select * into v_product from public.products
    where id = p_product_id and inventory_private.active_in(household_id) for update;
  perform inventory_private.require_member(v_product.household_id);

  select * into v_previous from public.movements where id = p_request_id;
  if found then
    if v_previous.completed_order_id is distinct from p_order_id then raise exception 'REQUEST_CONFLICT'; end if;
    return public.record_quick_purchase(p_request_id, p_product_id);
  end if;

  if v_product.order_id is distinct from p_order_id then raise exception 'ORDER_CHANGED'; end if;
  v_saved := public.record_quick_purchase(p_request_id, p_product_id);
  update public.movements set completed_order_id = p_order_id where id = p_request_id;
  update public.products set order_id = null, ordered_store = null, trip_store = null where id = p_product_id;
  return v_saved;
end
$$;

revoke execute on function public.set_product_order(uuid, boolean, uuid), public.record_order_delivery(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.set_product_order(uuid, boolean, uuid), public.record_order_delivery(uuid, uuid, uuid)
  to authenticated;

notify pgrst, 'reload schema';
