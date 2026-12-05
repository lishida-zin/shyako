import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

let db;
const admin = randomUUID();
const family = randomUUID();
const stranger = randomUUID();
const replacement = randomUUID();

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
  const migration = new URL('../supabase/migrations/20261205000000_home_inventory.sql', import.meta.url);
  await db.exec(await readFile(migration, 'utf8'));
});

after(async () => {
  await db?.close();
});

async function asUser(user, callback) {
  return db.transaction(async (tx) => {
    await tx.exec('set local role authenticated');
    await tx.query("select set_config('test.user_id', $1, true)", [user]);
    return callback(tx);
  });
}

async function rpc(user, name, ...args) {
  const placeholders = args.map((_, index) => '$' + (index + 1)).join(', ');
  return asUser(user, async (tx) => {
    const { rows } = await tx.query('select public.' + name + '(' + placeholders + ') as result', args);
    return rows[0].result;
  });
}

test('世帯を分離し、招待・解除・復旧でアクセスを切り替える', async () => {
  const home = await rpc(admin, 'create_household', 'わが家', '管理者');
  const request = randomUUID();
  const product = await rpc(admin, 'create_product', request, home.household_id,
    'ティッシュ', '箱', '4900000000000', 1, 1, '楽天');
  const invite = await rpc(admin, 'create_invite', home.household_id);
  const joined = await rpc(family, 'join_household', invite.invite_code, '家族');
  assert.deepEqual(await rpc(family, 'join_household', invite.invite_code, '家族'), joined);
  const secondHome = await rpc(stranger, 'create_household', 'となりの家', '管理者2');
  assert.notEqual(secondHome.household_id, home.household_id);
  assert.equal((await asUser(family, (tx) => tx.query('select * from products'))).rows.length, 1);
  assert.equal((await asUser(stranger, (tx) => tx.query('select * from products'))).rows.length, 0);
  assert.equal((await asUser(stranger, (tx) => tx.query('select * from movements'))).rows.length, 0);
  await assert.rejects(rpc(stranger, 'join_household', invite.invite_code, '他の人'), /INVITE_INVALID/);
  await assert.rejects(rpc(stranger, 'adjust_stock', randomUUID(), product.product_id, 'use', 1), /NOT_ALLOWED/);
  await assert.rejects(rpc(family, 'create_invite', home.household_id), /NOT_ALLOWED/);
  await assert.rejects(asUser(family, (tx) => tx.query('update products set quantity = 99')), /permission denied/);
  await assert.rejects(asUser(admin, (tx) => tx.query('select * from inventory_private.recovery')), /permission denied/);
  await assert.rejects(db.transaction(async (tx) => {
    await tx.exec('set local role anon');
    await tx.query("select public.create_household('非公開', '未登録')");
  }), /permission denied/);
  await rpc(admin, 'revoke_member', joined.member_id);
  assert.equal((await asUser(family, (tx) => tx.query('select * from products'))).rows.length, 0);
  await assert.rejects(rpc(family, 'join_household', invite.invite_code, '家族'), /INVITE_INVALID/);
  const nextInvite = await rpc(admin, 'create_invite', home.household_id);
  await rpc(family, 'join_household', nextInvite.invite_code, '再招待');
  assert.equal((await asUser(family, (tx) => tx.query('select * from movements'))).rows.length, 1);
  const unusedInvite = await rpc(admin, 'create_invite', home.household_id);
  const restored = await rpc(replacement, 'recover_household', home.recovery_code);
  assert.equal(restored.household_id, home.household_id);
  assert.notEqual(restored.recovery_code, home.recovery_code);
  await assert.rejects(rpc(stranger, 'recover_household', home.recovery_code), /RECOVERY_INVALID/);
  await assert.rejects(rpc(stranger, 'join_household', unusedInvite.invite_code, '他の人'), /INVITE_INVALID/);
  assert.equal((await asUser(admin, (tx) => tx.query('select * from products'))).rows.length, 0);
  assert.equal((await asUser(replacement, (tx) => tx.query('select * from movements'))).rows.length, 1);
});

test('在庫と履歴をそろえ、再送・在庫不足・二重取り消しを処理する', async () => {
  const home = await rpc(admin, 'create_household', '自宅', 'ゆうすけ');
  const request = randomUUID();
  const input = [request, home.household_id, '洗剤', '袋', '4900000000001', 1, 1, null];
  const product = await rpc(admin, 'create_product', ...input);
  assert.deepEqual(await rpc(admin, 'create_product', ...input), product);
  await assert.rejects(rpc(admin, 'create_product', randomUUID(), ...input.slice(1)), /BARCODE_EXISTS/);
  const useId = randomUUID();
  const use = await rpc(admin, 'adjust_stock', useId, product.product_id, 'use', 1);
  assert.equal(use.quantity, 0);
  assert.deepEqual(await rpc(admin, 'adjust_stock', useId, product.product_id, 'use', 1), use);
  await assert.rejects(rpc(admin, 'adjust_stock', useId, product.product_id, 'purchase', 1), /REQUEST_CONFLICT/);
  await assert.rejects(rpc(admin, 'adjust_stock', randomUUID(), product.product_id, 'use', 1), /STOCK_INSUFFICIENT/);
  const undoId = randomUUID();
  const undo = await rpc(admin, 'undo_stock', undoId, use.movement_id);
  assert.equal(undo.quantity, 1);
  assert.deepEqual(await rpc(admin, 'undo_stock', undoId, use.movement_id), undo);
  await assert.rejects(rpc(admin, 'undo_stock', randomUUID(), use.movement_id), /ALREADY_UNDONE/);
  await rpc(admin, 'set_trip_store', product.product_id, '近くの店');
  assert.equal((await asUser(admin, (tx) => tx.query('select trip_store from products where id=$1', [product.product_id]))).rows[0].trip_store, '近くの店');
  await rpc(admin, 'adjust_stock', randomUUID(), product.product_id, 'purchase', 1);
  assert.equal((await asUser(admin, (tx) => tx.query('select trip_store from products where id=$1', [product.product_id]))).rows[0].trip_store, null);
  const { rows } = await asUser(admin, (tx) => tx.query('select kind, quantity, reverses from movements where product_id=$1 order by created_at', [product.product_id]));
  assert.deepEqual(rows.map((row) => row.kind), ['initial', 'use', 'undo', 'purchase']);
  assert.equal(rows[2].reverses, use.movement_id);

  await assert.rejects(rpc(admin, 'set_trip_store', product.product_id, '近くの店'), /PURCHASE_NOT_NEEDED/);
  await rpc(admin, 'update_product_settings', product.product_id, 2, '楽天');
  await rpc(admin, 'set_trip_store', product.product_id, '');
  const settings = await asUser(admin, (tx) => tx.query(
    'select default_store, trip_store, threshold from products where id=$1', [product.product_id]));
  assert.deepEqual(settings.rows[0], { default_store: '楽天', trip_store: '', threshold: 2 });
  await rpc(admin, 'update_product_settings', product.product_id, null, null);
  await assert.rejects(rpc(admin, 'set_trip_store', product.product_id, '近くの店'), /PURCHASE_NOT_NEEDED/);
});

test('使い切った購入の取り消しは履歴も在庫も変更しない', async () => {
  const home = await rpc(admin, 'create_household', '実家', 'ゆうすけ');
  const product = await rpc(admin, 'create_product', randomUUID(), home.household_id,
    'ラップ', '個', null, 0, null, null);
  const purchase = await rpc(admin, 'adjust_stock', randomUUID(), product.product_id, 'purchase', 1);
  await rpc(admin, 'adjust_stock', randomUUID(), product.product_id, 'use', 1);
  await assert.rejects(rpc(admin, 'undo_stock', randomUUID(), purchase.movement_id), (error) => {
    assert.match(error.message, /STOCK_INSUFFICIENT/);
    assert.equal(error.detail, '0');
    return true;
  });
  const products = await asUser(admin, (tx) => tx.query(
    'select quantity from products where id=$1', [product.product_id]));
  const movements = await asUser(admin, (tx) => tx.query(
    'select kind from movements where product_id=$1 order by created_at', [product.product_id]));
  assert.equal(products.rows[0].quantity, 0);
  assert.deepEqual(movements.rows.map((row) => row.kind), ['initial', 'purchase', 'use']);
});
