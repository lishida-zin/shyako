create table public.name_changes (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id),
  member_id uuid not null references public.members(id),
  actor_name text not null,
  kind text not null check (kind in ('household_name', 'display_name')),
  old_name text not null,
  new_name text not null,
  created_at timestamptz not null default clock_timestamp(),
  check (old_name <> new_name)
);

create index name_changes_household_history on public.name_changes(household_id, created_at desc, id desc);

alter table public.name_changes enable row level security;
create policy name_changes_read on public.name_changes for select to authenticated
  using (inventory_private.active_in(household_id));
revoke all on public.name_changes from public, anon, authenticated;
grant select on public.name_changes to authenticated;

create function public.rename_household(p_household_id uuid, p_name text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_name text := btrim(p_name);
  v_previous text;
  v_member public.members;
begin
  if coalesce(char_length(v_name), 0) not between 1 and 80 then raise exception 'BAD_INPUT'; end if;
  if not inventory_private.active_in(p_household_id) then raise exception 'NOT_ALLOWED'; end if;

  select name into v_previous from public.households where id = p_household_id for update;
  v_member := inventory_private.require_member(p_household_id, true);
  if v_name <> v_previous then
    update public.households set name = v_name where id = p_household_id;
    insert into public.name_changes(household_id, member_id, actor_name, kind, old_name, new_name)
      values (p_household_id, v_member.id, v_member.display_name, 'household_name', v_previous, v_name);
  end if;
  return jsonb_build_object('household_id', p_household_id, 'name', v_name);
end
$$;

create function public.rename_my_display_name(p_household_id uuid, p_display_name text)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_name text := btrim(p_display_name);
  v_member public.members;
begin
  if coalesce(char_length(v_name), 0) not between 1 and 60 then raise exception 'BAD_INPUT'; end if;
  if not inventory_private.active_in(p_household_id) then raise exception 'NOT_ALLOWED'; end if;

  -- Serialize name changes before upgrading the member lock obtained by require_member.
  perform id from public.households where id = p_household_id for update;
  v_member := inventory_private.require_member(p_household_id);
  if v_name <> v_member.display_name then
    update public.members set display_name = v_name where id = v_member.id;
    insert into public.name_changes(household_id, member_id, actor_name, kind, old_name, new_name)
      values (p_household_id, v_member.id, v_member.display_name, 'display_name', v_member.display_name, v_name);
  end if;
  return jsonb_build_object('member_id', v_member.id, 'display_name', v_name);
end
$$;

revoke execute on function public.rename_household(uuid, text), public.rename_my_display_name(uuid, text)
  from public, anon, authenticated;
grant execute on function public.rename_household(uuid, text), public.rename_my_display_name(uuid, text)
  to authenticated;

notify pgrst, 'reload schema';
