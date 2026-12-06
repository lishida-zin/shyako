alter table public.products add column archived_at timestamptz;

create function public.set_product_archived(p_product_id uuid, p_archived boolean)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_product public.products;
begin
  if p_archived is null then raise exception 'BAD_INPUT'; end if;
  select * into v_product from public.products
    where id = p_product_id and inventory_private.active_in(household_id) for update;
  perform inventory_private.require_member(v_product.household_id);

  if p_archived is distinct from (v_product.archived_at is not null) then
    update public.products set archived_at = case when p_archived then clock_timestamp() end
      where id = p_product_id returning archived_at into v_product.archived_at;
  end if;
  return jsonb_build_object('product_id', p_product_id, 'archived_at', v_product.archived_at);
end
$$;

revoke execute on function public.set_product_archived(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_product_archived(uuid, boolean) to authenticated;

-- All purchase and use paths share this writer and lock the product before calling it.
create or replace function inventory_private.write_movement(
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

  if p_product.archived_at is not null and p_kind in ('purchase', 'use') then
    raise exception 'PRODUCT_ARCHIVED';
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

notify pgrst, 'reload schema';
