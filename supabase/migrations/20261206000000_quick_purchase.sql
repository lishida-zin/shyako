alter table public.products
  add column default_unit_price_yen integer check (default_unit_price_yen between 0 and 999999999),
  add column units_per_purchase integer not null default 1 check (units_per_purchase between 1 and 9999999);

alter table public.movements
  add column purchased_sets integer,
  add column purchase_price_source text,
  add constraint movements_purchased_sets_check check (
    purchased_sets is null or (kind = 'purchase' and purchased_sets between 1 and quantity)
  ),
  add constraint movements_purchase_price_source_check check (
    purchase_price_source is null
    or (purchase_price_source = 'registered' and purchased_sets is not null and purchase_total_yen is not null)
  );

create function public.create_product_with_price(
  p_request_id uuid, p_household_id uuid, p_name text, p_unit text, p_barcode text,
  p_quantity integer, p_threshold integer, p_default_store text,
  p_default_unit_price_yen integer, p_units_per_purchase integer default 1
)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_exists boolean;
  v_saved jsonb;
  v_units integer := coalesce(p_units_per_purchase, 1);
begin
  if p_default_unit_price_yen not between 0 and 999999999 or v_units not between 1 and 9999999 then
    raise exception 'BAD_INPUT';
  end if;
  if not inventory_private.active_in(p_household_id) then raise exception 'NOT_ALLOWED'; end if;

  -- Serialize the first save and replay check with the existing creation path.
  perform id from public.households where id = p_household_id for update;
  select exists (
    select 1 from public.products where id = p_request_id and household_id = p_household_id
  ) into v_exists;
  v_saved := public.create_product(
    p_request_id, p_household_id, p_name, p_unit, p_barcode, p_quantity, p_threshold, p_default_store
  );
  if not v_exists then
    update public.products
      set default_unit_price_yen = p_default_unit_price_yen, units_per_purchase = v_units
      where id = p_request_id;
  end if;
  return v_saved;
end
$$;

create function public.update_product_settings_with_price(
  p_product_id uuid, p_threshold integer, p_default_store text,
  p_default_unit_price_yen integer, p_units_per_purchase integer default 1
)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_saved jsonb;
  v_units integer := coalesce(p_units_per_purchase, 1);
begin
  if p_default_unit_price_yen not between 0 and 999999999 or v_units not between 1 and 9999999 then
    raise exception 'BAD_INPUT';
  end if;
  v_saved := public.update_product_settings(p_product_id, p_threshold, p_default_store);
  update public.products
    set default_unit_price_yen = p_default_unit_price_yen, units_per_purchase = v_units
    where id = p_product_id;
  return v_saved;
end
$$;

create function inventory_private.record_registered_purchase(
  p_request_id uuid, p_product_id uuid, p_quantity integer
)
returns jsonb language plpgsql set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_member public.members;
  v_previous public.movements;
  v_is_new boolean;
  v_quantity_added bigint;
  v_total_yen bigint;
  v_saved jsonb;
begin
  if p_request_id is null or p_quantity is null or p_quantity not between 1 and 9999999 then
    raise exception 'BAD_INPUT';
  end if;
  select * into v_product from public.products
    where id = p_product_id and inventory_private.active_in(household_id) for update;
  v_member := inventory_private.require_member(v_product.household_id);
  select * into v_previous from public.movements where id = p_request_id;
  v_is_new := not found;

  if v_is_new then
    v_quantity_added := v_product.units_per_purchase::bigint * p_quantity;
    v_total_yen := v_product.default_unit_price_yen::bigint * p_quantity;
    if v_quantity_added > 9999999 then raise exception 'STOCK_LIMIT'; end if;
    if v_total_yen > 999999999 then raise exception 'BAD_INPUT'; end if;
  else
    if v_previous.purchased_sets is distinct from p_quantity then
      raise exception 'REQUEST_CONFLICT';
    end if;
    v_quantity_added := v_previous.quantity;
    v_total_yen := v_previous.purchase_total_yen;
  end if;

  v_saved := inventory_private.write_movement(
    p_request_id, v_product, v_member, 'purchase', v_quantity_added::integer,
    v_quantity_added::integer, null, v_total_yen::integer
  );
  if v_is_new then
    update public.movements
      set purchased_sets = p_quantity,
          purchase_price_source = case when v_total_yen is not null then 'registered' end
      where id = p_request_id;
  end if;
  return v_saved || jsonb_build_object('purchase_total_yen', v_total_yen, 'quantity_added', v_quantity_added);
end
$$;

create function public.record_quick_purchase(p_request_id uuid, p_product_id uuid)
returns jsonb language sql security definer set search_path = pg_catalog
as $$
  select inventory_private.record_registered_purchase(p_request_id, p_product_id, 1)
$$;

revoke execute on function inventory_private.record_registered_purchase(uuid, uuid, integer)
  from public, anon, authenticated;

revoke execute on function public.create_product_with_price(uuid, uuid, text, text, text, integer, integer, text, integer, integer),
  public.update_product_settings_with_price(uuid, integer, text, integer, integer),
  public.record_quick_purchase(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.create_product_with_price(uuid, uuid, text, text, text, integer, integer, text, integer, integer),
  public.update_product_settings_with_price(uuid, integer, text, integer, integer),
  public.record_quick_purchase(uuid, uuid)
  to authenticated;

notify pgrst, 'reload schema';
