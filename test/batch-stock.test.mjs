import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

let db;
let home;
let secondHome;
const owner = randomUUID();
const member = randomUUID();
const outsider = randomUUID();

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
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }
  home = await rpc(owner, 'create_household', '自宅', '家族1');
  const invite = await rpc(owner, 'create_invite', home.household_id);
  await rpc(member, 'join_household', invite.invite_code, '家族2');
  secondHome = await rpc(outsider, 'create_household', '別の家', '管理者');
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

async function product(quantity, user = owner, householdId = home.household_id) {
  const result = await rpc(user, 'create_product', randomUUID(), householdId,
    'せっけん', '個', null, quantity, 0, null);
  return result.product_id;
}

function batch(lines, kind = 'purchase', request = randomUUID(), user = owner, household = home.household_id) {
  return rpc(user, 'record_stock_batch', request, household, kind, JSON.stringify(lines));
}

function line(productId, quantity) {
  return { product_id: productId, quantity };
}

async function history(productId, kind, user = owner) {
  const { rows } = await asUser(user, (tx) => tx.query(`
    select quantity, quantity_after, actor_name, purchase_total_yen
    from public.movements where product_id=$1 and kind=$2
  `, [productId, kind]));
  return rows;
}

test('購入と使用を複数商品に記録し、順番違いの再送で重複しない', async () => {
  const first = await product(2);
  const second = await product(4);
  const purchases = [line(first, 3), line(second, 1)];
  const purchaseRequest = randomUUID();
  assert.deepEqual(await batch(purchases, 'purchase', purchaseRequest), { count: 2 });
  assert.deepEqual(await batch(purchases.toReversed(), 'purchase', purchaseRequest), { count: 2 });
  await assert.rejects(batch([line(first, 4), line(second, 1)], 'purchase', purchaseRequest), /REQUEST_CONFLICT/);

  const useRequest = randomUUID();
  const uses = [line(first, 5), line(second, 1)];
  assert.deepEqual(await batch(uses, 'use', useRequest, member), { count: 2 });
  assert.deepEqual(await batch(uses, 'use', useRequest, member), { count: 2 });
  assert.deepEqual(await history(first, 'purchase', member), [
    { quantity: 3, quantity_after: 5, actor_name: '家族1', purchase_total_yen: null },
  ]);
  assert.deepEqual(await history(first, 'use'), [
    { quantity: 5, quantity_after: 0, actor_name: '家族2', purchase_total_yen: null },
  ]);
  assert.deepEqual(await history(second, 'use'), [
    { quantity: 1, quantity_after: 4, actor_name: '家族2', purchase_total_yen: null },
  ]);
});

test('在庫不足のときは先に処理した行を含めすべて元のままにする', async () => {
  const [first, second] = [await product(1), await product(1)].sort();
  const request = randomUUID();
  await assert.rejects(batch([line(first, 1), line(second, 2)], 'use', request), (error) => {
    assert.match(error.message, /STOCK_INSUFFICIENT/);
    assert.deepEqual(JSON.parse(error.detail), { product_id: second, quantity: 1 });
    return true;
  });
  assert.deepEqual(await history(first, 'use'), []);
  assert.deepEqual(await history(second, 'use'), []);
  assert.deepEqual(await batch([line(first, 1), line(second, 1)], 'use', request), { count: 2 });
  assert.equal((await history(first, 'use'))[0].quantity_after, 0);
});

test('まとめ買いでセットの入数と価格を使い、設定を変えたあとも元の記録を保つ', async () => {
  const first = await product(0);
  const second = await product(0);
  await rpc(owner, 'update_product_settings_with_price', first, 0, null, 400, 6);
  await rpc(owner, 'update_product_settings_with_price', second, 0, null, 900, 12);
  const request = randomUUID();
  const lines = [line(first, 2), line(second, 3)];
  assert.deepEqual(await batch(lines, 'purchase', request), { count: 2 });
  await rpc(owner, 'update_product_settings_with_price', first, 0, null, 500, 8);
  await rpc(owner, 'update_product_settings_with_price', second, 0, null, 1_000, 10);
  assert.deepEqual(await batch(lines.toReversed(), 'purchase', request), { count: 2 });
  assert.deepEqual(await history(first, 'purchase'), [
    { quantity: 12, quantity_after: 12, actor_name: '家族1', purchase_total_yen: 800 },
  ]);
  assert.deepEqual(await history(second, 'purchase'), [
    { quantity: 36, quantity_after: 36, actor_name: '家族1', purchase_total_yen: 2_700 },
  ]);
});

test('同じ記録IDでも、別の家族が行った記録は別に保存する', async () => {
  const item = await product(0);
  const request = randomUUID();
  const lines = [line(item, 2)];
  assert.deepEqual(await batch(lines, 'purchase', request, owner), { count: 1 });
  assert.deepEqual(await batch(lines, 'purchase', request, member), { count: 1 });
  const movements = await history(item, 'purchase');
  assert.deepEqual(movements.map((movement) => movement.quantity_after).sort(), [2, 4]);
  assert.deepEqual(movements.map((movement) => movement.actor_name).sort(), ['家族1', '家族2']);
});

test('商品が重複する行、形式が違う行、別の世帯の商品を受け付けない', async () => {
  const own = await product(1);
  const outside = await product(2, outsider, secondHome.household_id);
  for (const invalid of [
    [], null, { lines: [] }, [null], [{}], [line(own, '1')], [line(own, 0)], [line(own, 1.5)],
    [line(own, 1), line(own.toUpperCase(), 1)], [line('missing', 1)],
  ]) {
    await assert.rejects(batch(invalid), /BAD_INPUT/);
  }
  await assert.rejects(batch([line(own, 1), line(outside, 1)]), /NOT_ALLOWED/);
  await assert.rejects(batch([line(own, 1)], 'purchase', randomUUID(), outsider), /NOT_ALLOWED/);
  await assert.rejects(asUser(owner, (tx) => tx.query('select * from inventory_private.stock_batches')),
    /permission denied/);
  assert.deepEqual(await history(own, 'purchase'), []);
  assert.deepEqual(await history(outside, 'purchase', outsider), []);
});
