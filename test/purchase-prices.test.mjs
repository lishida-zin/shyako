import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

let db;
let householdId;
let legacyPurchase;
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
  const home = await rpc(owner, 'create_household', '価格のテスト世帯', '管理者');
  householdId = home.household_id;
  const product = await addProduct();
  legacyPurchase = await rpc(owner, 'adjust_stock', randomUUID(), product.product_id, 'purchase', 1);
  await migrate('20261205000001_purchase_prices.sql');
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

function addProduct(quantity = 0) {
  return rpc(owner, 'create_product', randomUUID(), householdId, 'せっけん', '個', null,
    quantity, null, null);
}

async function readMovement(id, user = owner) {
  const { rows } = await asUser(user, (tx) => tx.query(
    'select kind, quantity, reverses, purchase_total_yen from public.movements where id = $1', [id]));
  return rows[0];
}

async function readQuantity(id) {
  const { rows } = await asUser(owner, (tx) => tx.query(
    'select quantity from public.products where id = $1', [id]));
  return rows[0].quantity;
}

test('移行前の購入記録と旧画面の購入記録は、金額未入力のまま扱える', async () => {
  assert.equal((await readMovement(legacyPurchase.movement_id)).purchase_total_yen, null);
  const product = await addProduct();
  const next = await rpc(owner, 'adjust_stock', randomUUID(), product.product_id, 'purchase', 2);
  assert.equal(next.quantity, 2);
  assert.equal((await readMovement(next.movement_id)).purchase_total_yen, null);
});

test('購入の数量と合計額を保存し、無料の購入と金額未入力を区別できる', async () => {
  const product = await addProduct();
  const amounts = [460, 0, null];
  for (const [index, amount] of amounts.entries()) {
    const purchase = await rpc(owner, 'record_purchase', randomUUID(), product.product_id, 3, amount);
    assert.equal(purchase.quantity, (index + 1) * 3);
    const movement = await readMovement(purchase.movement_id);
    assert.equal(movement.quantity, 3);
    assert.equal(movement.kind, 'purchase');
    assert.equal(movement.purchase_total_yen, amount);
  }
});

test('同じ購入を再送しても1回だけ記録し、金額を変えた再送は拒否する', async () => {
  const product = await addProduct();
  const requestId = randomUUID();
  const args = [requestId, product.product_id, 3, 280];
  const first = await rpc(owner, 'record_purchase', ...args);
  assert.deepEqual(await rpc(owner, 'record_purchase', ...args), first);
  await assert.rejects(rpc(owner, 'record_purchase', requestId, product.product_id, 3, 281), /REQUEST_CONFLICT/);
  await assert.rejects(rpc(owner, 'record_purchase', requestId, product.product_id, 3, null), /REQUEST_CONFLICT/);
  await assert.rejects(rpc(owner, 'adjust_stock', requestId, product.product_id, 'purchase', 3), /REQUEST_CONFLICT/);
  assert.equal(await readQuantity(product.product_id), 3);
  assert.equal((await readMovement(first.movement_id)).purchase_total_yen, 280);
});

test('購入を取り消したあとも元の金額と取り消しの記録を残す', async () => {
  const product = await addProduct();
  const purchase = await rpc(owner, 'record_purchase', randomUUID(), product.product_id, 4, 800);
  const undo = await rpc(owner, 'undo_stock', randomUUID(), purchase.movement_id);
  assert.equal(undo.quantity, 0);
  assert.equal((await readMovement(purchase.movement_id)).purchase_total_yen, 800);
  assert.deepEqual(await readMovement(undo.movement_id), {
    kind: 'undo', quantity: 4, reverses: purchase.movement_id, purchase_total_yen: null,
  });
});

test('範囲外の金額は在庫を変えず、別の世帯への記録や直接変更を拒否する', async () => {
  const product = await addProduct(2);
  const invalidPriceRequest = randomUUID();
  for (const invalid of [-1, 1_000_000_000]) {
    await assert.rejects(rpc(owner, 'record_purchase', invalidPriceRequest, product.product_id, 3, invalid), /BAD_INPUT/);
  }
  assert.equal(await readQuantity(product.product_id), 2);
  assert.equal(await readMovement(invalidPriceRequest), undefined);
  const purchase = await rpc(owner, 'record_purchase', randomUUID(), product.product_id, 3, 999_999_999);
  assert.equal((await readMovement(purchase.movement_id)).purchase_total_yen, 999_999_999);
  await assert.rejects(rpc(outsider, 'record_purchase', randomUUID(), product.product_id, 1, 1), /NOT_ALLOWED/);
  assert.equal(await readMovement(purchase.movement_id, outsider), undefined);
  await assert.rejects(asUser(owner, (tx) => tx.query('update public.movements set purchase_total_yen = 1')),
    /permission denied/);
  await assert.rejects(db.transaction(async (tx) => {
    await tx.exec('set local role anon');
    await tx.query('select public.record_purchase($1, $2, 1, 1)', [randomUUID(), product.product_id]);
  }), /permission denied/);
});
