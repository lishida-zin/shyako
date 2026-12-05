import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

let db;
let householdId;
let legacyProductId;
const owner = randomUUID();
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
  await migrate('20261205000000_home_inventory.sql');
  await migrate('20261205000001_purchase_prices.sql');
  householdId = (await rpc(owner, 'create_household', '参考価格のテスト世帯', '管理者')).household_id;
  const { product_id } = await rpc(owner, 'create_product', ...productArgs());
  legacyProductId = product_id;
  await migrate('20261206000000_quick_purchase.sql');
});

after(async () => {
  await db?.close();
});

async function migrate(file) {
  const migration = new URL('../supabase/migrations/' + file, import.meta.url);
  await db.exec(await readFile(migration, 'utf8'));
}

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

function productArgs() {
  return [randomUUID(), householdId, 'せっけん', '個', null, 0, null, null];
}

function addAtPrice(price, units = 1) {
  return rpc(owner, 'create_product_with_price', ...productArgs(), price, units);
}

function changePrice(id, price, units = 1) {
  return rpc(owner, 'update_product_settings_with_price', id, null, null, price, units);
}

async function productState(id) {
  const { rows } = await asUser(owner, (tx) => tx.query(
    'select quantity, default_unit_price_yen from public.products where id = $1', [id]));
  return rows[0];
}

async function movementPrice(id) {
  const { rows } = await asUser(owner, (tx) => tx.query(
    'select purchase_total_yen, purchase_price_source from public.movements where id = $1', [id]));
  return rows[0];
}

test('移行前の商品では金額なしで一つ買ったと記録できる', async () => {
  const request = randomUUID();
  const purchase = await rpc(owner, 'record_quick_purchase', request, legacyProductId);
  assert.deepEqual(purchase, { movement_id: request, quantity: 1, quantity_added: 1, purchase_total_yen: null });
  await changePrice(legacyProductId, 140);
  assert.deepEqual(await rpc(owner, 'record_quick_purchase', request, legacyProductId), purchase);
  assert.deepEqual(await movementPrice(purchase.movement_id), {
    purchase_total_yen: null, purchase_price_source: null,
  });
});

test('参考価格0円の一押し購入は、実際の入力額と区別できる', async () => {
  const product = await addAtPrice(0);
  const purchase = await rpc(owner, 'record_quick_purchase', randomUUID(), product.product_id);
  assert.equal(purchase.quantity, 1);
  assert.equal(purchase.purchase_total_yen, 0);
  assert.deepEqual(await movementPrice(purchase.movement_id), {
    purchase_total_yen: 0, purchase_price_source: 'registered',
  });
  const manual = await rpc(owner, 'record_purchase', randomUUID(), product.product_id, 1, 222);
  assert.deepEqual(await movementPrice(manual.movement_id), {
    purchase_total_yen: 222, purchase_price_source: null,
  });
});

test('参考価格や入数の変更後に再送しても、当初の価格と数量を返す', async () => {
  const product = await addAtPrice(180, 6);
  const request = randomUUID();
  const purchase = await rpc(owner, 'record_quick_purchase', request, product.product_id);
  assert.equal(purchase.purchase_total_yen, 180);
  assert.equal(purchase.quantity_added, 6);
  await changePrice(product.product_id, 210, 4);
  assert.deepEqual(await rpc(owner, 'record_quick_purchase', request, product.product_id), purchase);
  assert.deepEqual(await productState(product.product_id), { quantity: 6, default_unit_price_yen: 210 });
  const next = await rpc(owner, 'record_quick_purchase', randomUUID(), product.product_id);
  assert.equal(next.quantity, 10);
  assert.equal(next.quantity_added, 4);
  assert.equal(next.purchase_total_yen, 210);
});

test('まとめて記録するときは、価格と入数をそれぞれセット数でかける', async () => {
  const product = await addAtPrice(140, 8);
  const request = randomUUID();
  const write = (count) => db.transaction(async (tx) => {
    await tx.query("select set_config('test.user_id', $1, true)", [owner]);
    const { rows } = await tx.query(
      'select inventory_private.record_registered_purchase($1, $2, $3) as result',
      [request, product.product_id, count]);
    return rows[0].result;
  });
  const purchase = await write(3);
  assert.equal(purchase.purchase_total_yen, 420);
  assert.equal(purchase.quantity_added, 24);
  assert.equal(purchase.quantity, 24);
  const usage = await rpc(owner, 'adjust_stock', randomUUID(), product.product_id, 'use', 1);
  assert.equal(usage.quantity, 23);
  const manual = await rpc(owner, 'record_purchase', randomUUID(), product.product_id, 1, 500);
  assert.equal(manual.quantity, 24);
  await changePrice(product.product_id, 200, 6);
  assert.deepEqual(await write(3), purchase);
  await assert.rejects(write(2), /REQUEST_CONFLICT/);
  await assert.rejects(asUser(owner, (tx) => tx.query(
    'select inventory_private.record_registered_purchase($1, $2, $3)', [request, product.product_id, 3])),
  /permission denied/);
});

test('商品作成を再送しても、設定済みの価格や入数を上書きしない', async () => {
  const args = [...productArgs(), 500, 2];
  const product = await rpc(owner, 'create_product_with_price', ...args);
  assert.equal((await productState(product.product_id)).default_unit_price_yen, 500);
  await changePrice(product.product_id, 600, 4);
  assert.deepEqual(await rpc(owner, 'create_product_with_price', ...args), product);
  await rpc(owner, 'update_product_settings', product.product_id, 2, 'いつもの店');
  assert.equal((await productState(product.product_id)).default_unit_price_yen, 600);
  const next = await rpc(owner, 'record_quick_purchase', randomUUID(), product.product_id);
  assert.equal(next.quantity_added, 4);
  await changePrice(product.product_id, null);
  assert.equal((await productState(product.product_id)).default_unit_price_yen, null);
});

test('別世帯と未ログインの利用者は、参考価格や一押し購入を書き込めない', async () => {
  const product = await addAtPrice(99);
  const id = product.product_id;
  const request = randomUUID();
  await assert.rejects(rpc(outsider, 'record_quick_purchase', request, id), /NOT_ALLOWED/);
  await assert.rejects(rpc(outsider, 'update_product_settings_with_price', id, null, null, 90, 1), /NOT_ALLOWED/);
  await assert.rejects(rpc(outsider, 'create_product_with_price', ...productArgs(), 120, 1), /NOT_ALLOWED/);
  await assert.rejects(db.transaction(async (tx) => {
    await tx.exec('set local role anon');
    await tx.query('select public.record_quick_purchase($1, $2)', [request, id]);
  }), /permission denied/);
  await assert.rejects(changePrice(id, -1), /BAD_INPUT/);
  await assert.rejects(addAtPrice(1000000000), /BAD_INPUT/);
  await assert.rejects(changePrice(id, 99, 0), /BAD_INPUT/);
  await assert.rejects(addAtPrice(99, 10000000), /BAD_INPUT/);
  assert.deepEqual(await productState(id), { quantity: 0, default_unit_price_yen: 99 });
});
