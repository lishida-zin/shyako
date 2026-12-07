import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrationName = '20261206000003_member_devices.sql';
const legacyOwner = randomUUID();
let db;
let legacyHome;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create schema auth;
    create role anon;
    create role authenticated;
    create function auth.uid() returns uuid language sql as $$
      select nullif(current_setting('test.user_id', true), '')::uuid
    $$;
    grant usage on schema auth to authenticated, anon;
  `);
  const migrations = new URL('../supabase/migrations/', import.meta.url);
  const files = (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort();
  for (const file of files.filter(name => name < migrationName)) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }
  legacyHome = await createHome(legacyOwner, '移行前の家');
  for (const file of files.filter(name => name >= migrationName)) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }
});

after(async () => {
  await db?.close();
});

function asUser(user, callback) {
  return db.transaction(async (tx) => {
    await tx.exec('set local role authenticated');
    await tx.query("select set_config('test.user_id', $1, true)", [user]);
    return callback(tx);
  });
}

function rpc(user, name, ...args) {
  const placeholders = args.map((_, index) => '$' + (index + 1)).join(', ');
  return asUser(user, async (tx) => {
    const { rows } = await tx.query('select public.' + name + '(' + placeholders + ') as result', args);
    return rows[0].result;
  });
}

function createHome(user, name = '自宅') {
  return rpc(user, 'create_household', name, '管理者');
}

async function invite(admin, user, household) {
  const link = await rpc(admin, 'create_invite', household);
  return rpc(user, 'join_household', link.invite_code, '家族');
}

async function pair(source, target, household) {
  const link = await rpc(source, 'create_device_link', household);
  return rpc(target, 'join_device', link.device_code);
}

function recognised(user, household) {
  return rpc(user, 'is_inventory_member', household);
}

test('管理者は登録ずみの家族の端末を追加できる', async () => {
  const owner = randomUUID();
  const family = randomUUID();
  const extra = randomUUID();
  const next = randomUUID();
  const stranger = randomUUID();
  const home = await createHome(owner);
  const secondHome = await createHome(stranger);
  const member = await invite(owner, family, home.household_id);
  const args = [home.household_id, member.member_id];
  await assert.rejects(rpc(family, 'create_family_device_link', ...args), /NOT_ALLOWED/);
  await assert.rejects(rpc(owner, 'create_family_device_link', home.household_id, secondHome.member_id), /NOT_ALLOWED/);
  await assert.rejects(rpc(owner, 'create_family_device_link', home.household_id, home.member_id), /NOT_ALLOWED/);
  const { device_code } = await rpc(owner, 'create_family_device_link', ...args);
  await assert.rejects(rpc(owner, 'join_device', device_code), /DEVICE_MEMBERSHIP_CONFLICT/);
  await assert.rejects(rpc(family, 'join_device', device_code), /DEVICE_ALREADY_LINKED/);
  assert.deepEqual(await rpc(extra, 'join_device', device_code), member);
  assert.deepEqual(await rpc(extra, 'join_device', device_code), member);
  await assert.rejects(rpc(next, 'join_device', device_code), /DEVICE_LINK_INVALID/);
  const [view] = await rpc(extra, 'my_households');
  assert.equal(view.member_id, member.member_id);
  assert.equal(view.display_name, '家族');
  assert.equal(view.is_admin, false);
  const pending = await rpc(owner, 'create_family_device_link', ...args);
  await rpc(owner, 'revoke_member', member.member_id);
  await assert.rejects(rpc(next, 'join_device', pending.device_code), /DEVICE_LINK_INVALID/);
  assert.deepEqual(await rpc(extra, 'my_households'), []);
});

test('移行前のメンバーと追加端末は同じ表示名と権限で在庫を使える', async () => {
  const newDevice = randomUUID();
  const household = legacyHome.household_id;
  const summary = [{ id: household, name: '移行前の家', member_id: legacyHome.member_id,
    is_admin: true, display_name: '管理者' }];
  assert.deepEqual(await rpc(legacyOwner, 'my_households'), summary);
  assert.deepEqual(await pair(legacyOwner, newDevice, household),
    { household_id: household, member_id: legacyHome.member_id });
  assert.deepEqual(await rpc(newDevice, 'my_households'), summary);
  assert.equal(await recognised(newDevice, household), true);
  const item = await rpc(newDevice, 'create_product', randomUUID(), household,
    '布きん', '枚', null, 2, 1, null);
  const use = await rpc(legacyOwner, 'adjust_stock', randomUUID(), item.product_id, 'use', 1);
  assert.equal(use.quantity, 1);
  const { rows } = await asUser(newDevice, (tx) => tx.query(
    'select distinct member_id, actor_name from public.movements where household_id=$1', [household]));
  assert.deepEqual(rows, [{ member_id: legacyHome.member_id, actor_name: '管理者' }]);
  const family = randomUUID();
  await invite(newDevice, family, household);
  assert.equal(await recognised(family, household), true);
});

test('追加リンクは短時間だけ有効で、同じ端末からの再送だけが成功する', async () => {
  const admin = randomUUID();
  const target = randomUUID();
  const stranger = randomUUID();
  const { household_id: household, member_id: memberId } = await createHome(admin);
  const { device_code: code } = await rpc(admin, 'create_device_link', household);
  assert.match(code, /^[0-9a-f]{32,64}$/);
  const { rows } = await db.query(`
    select expires_at > clock_timestamp() + interval '9 minutes' and
      expires_at <= clock_timestamp() + interval '10 minutes' as expires_soon
    from inventory_private.device_links where code_hash = inventory_private.code_hash($1)
  `, [code]);
  assert.equal(rows[0].expires_soon, true);
  await assert.rejects(rpc(admin, 'join_device', code), /DEVICE_ALREADY_LINKED/);
  const joined = { household_id: household, member_id: memberId };
  assert.deepEqual(await rpc(target, 'join_device', code), joined);
  assert.deepEqual(await rpc(target, 'join_device', code), joined);
  await assert.rejects(rpc(stranger, 'join_device', code), /DEVICE_LINK_INVALID/);
  const linked = (await rpc(admin, 'list_my_devices', household)).find(device => !device.is_current);
  await rpc(admin, 'revoke_my_device', household, linked.id);
  await assert.rejects(rpc(target, 'join_device', code), /DEVICE_LINK_INVALID/);

  const expired = await rpc(admin, 'create_device_link', household);
  await db.query(`
    update inventory_private.device_links set expires_at = now() - interval '1 second'
    where code_hash = inventory_private.code_hash($1)
  `, [expired.device_code]);
  await assert.rejects(rpc(stranger, 'join_device', expired.device_code), /DEVICE_LINK_INVALID/);
  assert.deepEqual(await rpc(stranger, 'my_households'), []);
});

test('別のメンバーが参加済みなら追加を止め、他の世帯での参加は保つ', async () => {
  const admin = randomUUID();
  const family = randomUUID();
  const other = randomUUID();
  const home = await createHome(admin);
  const secondHome = await createHome(other, '別の家');
  const familyMember = await invite(admin, family, home.household_id);
  await invite(other, family, secondHome.household_id);
  const link = await rpc(admin, 'create_device_link', home.household_id);
  await assert.rejects(rpc(family, 'join_device', link.device_code), /DEVICE_MEMBERSHIP_CONFLICT/);
  assert.equal((await rpc(family, 'my_households')).find(entry => entry.id === home.household_id).member_id,
    familyMember.member_id);
  assert.equal(await recognised(family, secondHome.household_id), true);
  const device = randomUUID();
  await invite(other, device, secondHome.household_id);
  await rpc(device, 'join_device', link.device_code);
  assert.equal(await recognised(device, secondHome.household_id), true);
  assert.equal(await recognised(device, home.household_id), true);
});

test('すでに参加しているブラウザーで家族の招待を開いても未使用のままにする', async () => {
  const admin = randomUUID();
  const adminTablet = randomUUID();
  const family = randomUUID();
  const familyTablet = randomUUID();
  const { household_id: household } = await createHome(admin);
  await pair(admin, adminTablet, household);
  const { invite_code: code } = await rpc(admin, 'create_invite', household);
  await assert.rejects(rpc(admin, 'join_household', code, '管理者'), /INVITE_ALREADY_MEMBER/);
  await assert.rejects(rpc(adminTablet, 'join_household', code, '管理者'), /INVITE_ALREADY_MEMBER/);

  const joined = await rpc(family, 'join_household', code, '家族');
  assert.deepEqual(await rpc(family, 'join_household', code, '家族'), joined);
  await pair(family, familyTablet, household);
  assert.deepEqual(await rpc(familyTablet, 'join_household', code, '家族'), joined);
  await assert.rejects(rpc(adminTablet, 'join_household', code, '管理者'), /INVITE_INVALID/);
});

test('追加した端末から元の端末を外せて、無効になった端末のリンクも使えない', async () => {
  const admin = randomUUID();
  const newDevice = randomUUID();
  const outsider = randomUUID();
  const home = await createHome(admin);
  const household = home.household_id;
  await pair(admin, newDevice, household);
  const staleLink = await rpc(admin, 'create_device_link', household);
  const devices = await rpc(newDevice, 'list_my_devices', household);
  assert.equal(devices.length, 2);
  assert.ok(devices.every(device => Number.isFinite(Date.parse(device.created_at))));
  const current = devices.find(device => device.is_current);
  const old = devices.find(device => !device.is_current);
  const outsiderMembership = await invite(newDevice, outsider, household);
  const outsiderDevices = await rpc(outsider, 'list_my_devices', household);
  await assert.rejects(rpc(newDevice, 'revoke_my_device', household, current.id), /DEVICE_CURRENT/);
  await assert.rejects(rpc(newDevice, 'revoke_my_device', household, outsiderDevices[0].id), /NOT_ALLOWED/);
  assert.deepEqual(await rpc(newDevice, 'revoke_my_device', household, old.id), { device_id: old.id });
  assert.deepEqual(await rpc(newDevice, 'revoke_my_device', household, old.id), { device_id: old.id });
  assert.deepEqual(await rpc(newDevice, 'list_my_devices', household), [current]);
  assert.equal(await recognised(admin, household), false);
  assert.equal(await recognised(newDevice, household), true);
  await assert.rejects(rpc(admin, 'create_device_link', household), /NOT_ALLOWED/);
  await assert.rejects(rpc(randomUUID(), 'join_device', staleLink.device_code), /DEVICE_LINK_INVALID/);
  const rejoin = await invite(newDevice, admin, household);
  assert.notEqual(rejoin.member_id, home.member_id);
  assert.notEqual(rejoin.member_id, outsiderMembership.member_id);
});

test('メンバー解除と管理者の復旧が、そのメンバーの全端末に反映される', async () => {
  const admin = randomUUID();
  const adminTablet = randomUUID();
  const replacement = randomUUID();
  const family = randomUUID();
  const familyTablet = randomUUID();
  const { household_id: household, recovery_code: recovery } = await createHome(admin);
  const invited = await invite(admin, family, household);
  await pair(admin, adminTablet, household);
  const staleCode = await rpc(family, 'create_device_link', household);
  await pair(family, familyTablet, household);
  await rpc(adminTablet, 'revoke_member', invited.member_id);
  assert.equal(await recognised(family, household), false);
  assert.equal(await recognised(familyTablet, household), false);
  await assert.rejects(rpc(randomUUID(), 'join_device', staleCode.device_code), /DEVICE_LINK_INVALID/);

  const restored = await rpc(replacement, 'recover_household', recovery);
  assert.equal(restored.household_id, household);
  assert.equal(await recognised(admin, household), false);
  assert.equal(await recognised(adminTablet, household), false);
  assert.equal((await rpc(replacement, 'my_households'))[0].member_id, restored.member_id);
  assert.equal((await rpc(replacement, 'list_my_devices', household)).length, 1);
});

test('端末の対応表は家族にも公開せず、認証前はリンクを使えない', async () => {
  await assert.rejects(asUser(legacyOwner, (tx) => tx.query('select * from inventory_private.member_devices')),
    /permission denied/);
  await assert.rejects(asUser(legacyOwner, (tx) => tx.query('select * from inventory_private.device_links')),
    /permission denied/);
  await assert.rejects(db.transaction(async (tx) => {
    await tx.exec('set local role anon');
    await tx.query("select public.join_device('00000000000000000000000000000000')");
  }), /permission denied/);
});

test('家族の追加端末から管理者を復旧すると、以前の家族メンバーには戻らない', async () => {
  const admin = randomUUID();
  const family = randomUUID();
  const familyTablet = randomUUID();
  const { household_id: household, recovery_code: code } = await createHome(admin);
  const earlier = await invite(admin, family, household);
  await pair(family, familyTablet, household);
  const restored = await rpc(familyTablet, 'recover_household', code);
  assert.notEqual(restored.member_id, earlier.member_id);
  assert.equal((await rpc(familyTablet, 'my_households'))[0].is_admin, true);
  assert.equal(await recognised(family, household), false);
  assert.equal(await recognised(admin, household), false);
});

test('管理者の追加端末で世帯名を変えると全員に反映し、一般メンバーは変えられない', async () => {
  const admin = randomUUID();
  const adminTablet = randomUUID();
  const family = randomUUID();
  const outsider = randomUUID();
  const { household_id: household, member_id: adminMemberId } = await createHome(admin, '旧世帯名');
  await createHome(outsider, '別の世帯');
  await pair(admin, adminTablet, household);
  await invite(admin, family, household);
  await assert.rejects(rpc(family, 'rename_household', household, '変更できない'), /NOT_ALLOWED/);
  await assert.rejects(rpc(outsider, 'rename_household', household, '変更できない'), /NOT_ALLOWED/);
  await assert.rejects(rpc(admin, 'rename_household', household, '   '), /BAD_INPUT/);
  await assert.rejects(rpc(admin, 'rename_household', household, '家'.repeat(81)), /BAD_INPUT/);
  assert.deepEqual(await rpc(adminTablet, 'rename_household', household, '  新しい世帯名  '),
    { household_id: household, name: '新しい世帯名' });
  assert.equal((await rpc(admin, 'my_households'))[0].name, '新しい世帯名');
  assert.equal((await rpc(family, 'my_households'))[0].name, '新しい世帯名');
  await rpc(admin, 'rename_household', household, '新しい世帯名');
  assert.deepEqual(await nameChanges(family, household), [
    { member_id: adminMemberId, actor_name: '管理者', kind: 'household_name', old_name: '旧世帯名', new_name: '新しい世帯名' },
  ]);
  assert.deepEqual(await nameChanges(outsider, household), []);
  await assert.rejects(asUser(admin, (tx) => tx.query('delete from public.name_changes')), /permission denied/);
});

async function nameChanges(user, household) {
  const { rows } = await asUser(user, (tx) => tx.query(`
    select member_id, actor_name, kind, old_name, new_name
    from public.name_changes where household_id=$1 order by created_at, id
  `, [household]));
  return rows;
}

test('自分の表示名を追加端末で変えると今後の履歴に反映し、過去の表示名を保つ', async () => {
  const admin = randomUUID();
  const family = randomUUID();
  const familyTablet = randomUUID();
  const outsider = randomUUID();
  const { household_id: household } = await createHome(admin);
  const { member_id: memberId } = await invite(admin, family, household);
  await pair(family, familyTablet, household);
  const item = await rpc(family, 'create_product', randomUUID(), household,
    '布きん', '枚', null, 2, 1, null);
  await assert.rejects(rpc(outsider, 'rename_my_display_name', household, '変更できない'), /NOT_ALLOWED/);
  await assert.rejects(rpc(family, 'rename_my_display_name', household, null), /BAD_INPUT/);
  await assert.rejects(rpc(family, 'rename_my_display_name', household, '名'.repeat(61)), /BAD_INPUT/);
  assert.deepEqual(await rpc(familyTablet, 'rename_my_display_name', household, '  ゆうすけ  '),
    { member_id: memberId, display_name: 'ゆうすけ' });
  assert.equal((await rpc(family, 'my_households'))[0].display_name, 'ゆうすけ');
  assert.equal((await rpc(admin, 'my_households'))[0].display_name, '管理者');
  await rpc(family, 'rename_my_display_name', household, 'ゆうすけ');
  assert.deepEqual(await nameChanges(admin, household), [
    { member_id: memberId, actor_name: '家族', kind: 'display_name', old_name: '家族', new_name: 'ゆうすけ' },
  ]);
  await rpc(family, 'adjust_stock', randomUUID(), item.product_id, 'use', 1);
  const { rows } = await asUser(admin, (tx) => tx.query(`
    select kind, member_id, actor_name
    from public.movements where product_id=$1 order by created_at
  `, [item.product_id]));
  assert.deepEqual(rows, [
    { kind: 'initial', member_id: memberId, actor_name: '家族' },
    { kind: 'use', member_id: memberId, actor_name: 'ゆうすけ' },
  ]);
});
