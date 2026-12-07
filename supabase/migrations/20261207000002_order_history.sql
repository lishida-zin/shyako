create table public.order_events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  order_id uuid not null,
  product_id uuid not null references public.products(id),
  member_id uuid not null references public.members(id),
  actor_name text not null,
  kind text not null check (kind in ('order_placed', 'order_cancelled')),
  store_name text,
  created_at timestamptz not null default clock_timestamp(),
  unique (order_id, kind)
);
create index order_events_household_history on public.order_events(household_id, created_at desc, id desc);
alter table public.order_events enable row level security;
create policy order_events_read on public.order_events for select to authenticated
  using (inventory_private.active_in(household_id));
revoke all on public.order_events from public, anon, authenticated;
grant select on public.order_events to authenticated;

create or replace function public.set_product_order(p_product_id uuid, p_ordered boolean, p_order_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_member public.members;
begin
  if p_ordered is null then raise exception 'BAD_INPUT'; end if;
  select * into v_product from public.products
    where id = p_product_id and inventory_private.active_in(household_id) for update;
  v_member := inventory_private.require_member(v_product.household_id);
  if v_product.archived_at is not null then raise exception 'PRODUCT_ARCHIVED'; end if;

  if p_ordered then
    if v_product.order_id is not null then return jsonb_build_object('order_id', v_product.order_id); end if;
    if v_product.threshold is null or v_product.quantity > v_product.threshold then
      raise exception 'PURCHASE_NOT_NEEDED';
    end if;
    update public.products set order_id = gen_random_uuid(), ordered_store = coalesce(trip_store, default_store)
      where id = p_product_id returning order_id, ordered_store into v_product.order_id, v_product.ordered_store;
    insert into public.order_events(household_id, order_id, product_id, member_id, actor_name, kind, store_name)
      values (v_product.household_id, v_product.order_id, v_product.id, v_member.id, v_member.display_name, 'order_placed', v_product.ordered_store);
  elsif v_product.order_id is not null then
    if v_product.order_id is distinct from p_order_id then raise exception 'ORDER_CHANGED'; end if;
    update public.products set order_id = null, ordered_store = null where id = p_product_id;
    insert into public.order_events(household_id, order_id, product_id, member_id, actor_name, kind, store_name)
      values (v_product.household_id, v_product.order_id, v_product.id, v_member.id, v_member.display_name, 'order_cancelled', v_product.ordered_store);
    v_product.order_id := null;
  end if;
  return jsonb_build_object('order_id', v_product.order_id);
end
$$;

notify pgrst, 'reload schema';
