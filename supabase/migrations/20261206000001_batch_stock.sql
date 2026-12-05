create table inventory_private.stock_batches (
  member_id uuid not null references public.members(id),
  request_id uuid not null,
  kind text not null check (kind in ('purchase', 'use')),
  lines jsonb not null,
  primary key (member_id, request_id)
);

revoke all on inventory_private.stock_batches from public, anon, authenticated;

create function public.record_stock_batch(
  p_request_id uuid, p_household_id uuid, p_kind text, p_lines jsonb
)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_member public.members;
  v_saved inventory_private.stock_batches;
  v_lines jsonb;
  v_line record;
  v_count integer;
  v_distinct integer;
  v_locked integer;
  v_remaining text;
begin
  if not inventory_private.active_in(p_household_id) then raise exception 'NOT_ALLOWED'; end if;
  if p_request_id is null or p_kind is null or p_kind not in ('purchase', 'use')
    or jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'BAD_INPUT';
  end if;
  if exists (select 1 from jsonb_array_elements(p_lines) as entry(line) where jsonb_typeof(line) <> 'object') then
    raise exception 'BAD_INPUT';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) as entry(line)
    where line - 'product_id' - 'quantity' <> '{}'::jsonb
      or jsonb_typeof(line -> 'product_id') is distinct from 'string'
      or (line ->> 'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(line -> 'quantity') is distinct from 'number'
      or (line ->> 'quantity') !~ '^[1-9][0-9]{0,6}$'
  ) then
    raise exception 'BAD_INPUT';
  end if;

  select count(*), count(distinct product_id), jsonb_agg(to_jsonb(normalized) order by product_id)
    into v_count, v_distinct, v_lines
    from jsonb_to_recordset(p_lines) as normalized(product_id uuid, quantity integer);
  if v_count = 0 or v_count <> v_distinct then raise exception 'BAD_INPUT'; end if;

  -- Each operation locks its products before its membership, with batches ordering product locks by ID.
  select count(*) into v_locked from (
    select p.id
      from jsonb_to_recordset(v_lines) as line(product_id uuid, quantity integer)
      join public.products p on p.id = line.product_id and p.household_id = p_household_id
      order by p.id
      for update of p
  ) as locked_products;
  if v_locked <> v_count then raise exception 'NOT_ALLOWED'; end if;
  v_member := inventory_private.require_member(p_household_id);

  -- Claim the whole request before applying it. A failed operation rolls back this claim as well.
  insert into inventory_private.stock_batches(member_id, request_id, kind, lines)
    values (v_member.id, p_request_id, p_kind, v_lines) on conflict do nothing;
  if not found then
    select * into strict v_saved from inventory_private.stock_batches
      where member_id = v_member.id and request_id = p_request_id;
    if v_saved.kind <> p_kind or v_saved.lines <> v_lines then raise exception 'REQUEST_CONFLICT'; end if;
    return jsonb_build_object('count', v_count);
  end if;

  for v_line in
    select * from jsonb_to_recordset(v_lines) as line(product_id uuid, quantity integer) order by product_id
  loop
    if p_kind = 'purchase' then
      perform inventory_private.record_registered_purchase(gen_random_uuid(), v_line.product_id, v_line.quantity);
    else
      perform public.adjust_stock(gen_random_uuid(), v_line.product_id, 'use', v_line.quantity);
    end if;
  end loop;
  return jsonb_build_object('count', v_count);
exception when raise_exception then
  if sqlerrm <> 'STOCK_INSUFFICIENT' then raise; end if;
  get stacked diagnostics v_remaining = pg_exception_detail;
  raise exception 'STOCK_INSUFFICIENT'
    using detail = jsonb_build_object('product_id', v_line.product_id, 'quantity', v_remaining::integer)::text;
end
$$;

revoke execute on function public.record_stock_batch(uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_stock_batch(uuid, uuid, text, jsonb) to authenticated;

notify pgrst, 'reload schema';
