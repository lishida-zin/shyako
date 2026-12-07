import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

let db;
let home;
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
  home = await rpc(owner, 'create_household', '自宅', '管理者');
  const invite = await rpc(owner, 'create_invite', home.household_id);
  await rpc(member, 'join_household', invite.invite_code, '家族');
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

async function product(quantity = 0, barcode = null) {
  const result = await rpc(owner, 'create_product', randomUUID(), home.household_id,
    'せっけん', '個', barcode, quantity, 0, '楽天');
  return result.product_id;
}

function archive(productId, user = member) {
  return rpc(user, 'set_product_archived', productId, true);
}

function batch(productIds, kind, request = randomUUID()) {
  const lines = productIds.map(productId => ({ product_id: productId, quantity: 1 }));
  return rpc(owner, 'record_stock_batch', request, home.household_id, kind, JSON.stringify(lines));
}

async function readProduct(productId) {
  const { rows } = await asUser(member, (tx) => tx.query(`
    select quantity, barcode, threshold, default_store, archived_at is not null as archived
    from public.products where id=$1
  `, [productId]));
  return rows[0];
}

async function history(productId) {
  const { rows } = await asUser(member, (tx) => tx.query(`
    select id, kind, quantity, purchase_total_yen from public.movements where product_id=$1 order by created_at
  `, [productId]));
  return rows;
}

test('商品をしまい、在庫と履歴を保ったまま戻せる', async () => {
  const item = await product(2, '4900000000000');
  const purchase = await rpc(owner, 'record_purchase', randomUUID(), item, 4, 560);
  const before = await readProduct(item);
  const earlier = await history(item);
  assert.equal(earlier[1].id, purchase.movement_id);
  const hidden = await archive(item);
  assert.equal(hidden.product_id, item);
  assert.ok(Number.isFinite(Date.parse(hidden.archived_at)));
  assert.deepEqual(await archive(item), hidden);
  assert.deepEqual(await readProduct(item), { ...before, archived: true });
  assert.deepEqual(await history(item), earlier);
  await assert.rejects(product(0, '4900000000000'), /BARCODE_EXISTS/);

  const restored = { product_id: item, archived_at: null };
  assert.deepEqual(await rpc(owner, 'set_product_archived', item, false), restored);
  assert.deepEqual(await rpc(owner, 'set_product_archived', item, false), restored);
  assert.deepEqual(await readProduct(item), before);
  assert.equal((await rpc(owner, 'adjust_stock', randomUUID(), item, 'use', 1)).quantity, 5);
});

test('しまった商品への新しい購入・使用を、すべての記録方法で止める', async () => {
  const item = await product();
  await archive(item);
  await assert.rejects(rpc(owner, 'adjust_stock', randomUUID(), item, 'use', 1), /PRODUCT_ARCHIVED/);
  await assert.rejects(rpc(owner, 'adjust_stock', randomUUID(), item, 'purchase', 1), /PRODUCT_ARCHIVED/);
  await assert.rejects(rpc(owner, 'record_purchase', randomUUID(), item, 1, 100), /PRODUCT_ARCHIVED/);
  await assert.rejects(rpc(owner, 'record_quick_purchase', randomUUID(), item), /PRODUCT_ARCHIVED/);
  assert.equal((await readProduct(item)).quantity, 0);
  assert.deepEqual((await history(item)).map(row => row.kind), ['initial']);
});

test('しまった商品でも、すでに保存した記録の再送と取り消しができる', async () => {
  const item = await product(1);
  const request = randomUUID();
  const purchase = await rpc(owner, 'record_quick_purchase', request, item);
  const useRequest = randomUUID();
  const use = await rpc(member, 'adjust_stock', useRequest, item, 'use', 1);
  await archive(item);
  assert.deepEqual(await rpc(owner, 'record_quick_purchase', request, item), purchase);
  assert.deepEqual(await rpc(member, 'adjust_stock', useRequest, item, 'use', 1), use);
  const undo = await rpc(member, 'undo_stock', randomUUID(), use.movement_id);
  assert.equal(undo.quantity, 2);
  assert.deepEqual((await history(item)).map(row => row.kind), ['initial', 'purchase', 'use', 'undo']);
});

test('しまった商品を含むまとめ記録を全件止め、保存済みの再送は受け付ける', async () => {
  const items = [await product(3), await product(3)].sort();
  const request = randomUUID();
  assert.deepEqual(await batch(items, 'purchase', request), { count: 2 });
  await archive(items[1]);
  assert.deepEqual(await batch(items, 'purchase', request), { count: 2 });
  await assert.rejects(batch(items, 'purchase'), /PRODUCT_ARCHIVED/);
  await assert.rejects(batch(items, 'use'), /PRODUCT_ARCHIVED/);
  for (const item of items) {
    assert.equal((await readProduct(item)).quantity, 4);
    assert.deepEqual((await history(item)).map(row => row.kind), ['initial', 'purchase']);
  }
});

test('参加していない人と認証前の人は商品をしまえない', async () => {
  const item = await product(1);
  await assert.rejects(archive(item, outsider), /NOT_ALLOWED/);
  await assert.rejects(rpc(member, 'set_product_archived', item, null), /BAD_INPUT/);
  await assert.rejects(asUser(member, (tx) => tx.query('update public.products set archived_at = now()')),
    /permission denied/);
  await assert.rejects(db.transaction(async (tx) => {
    await tx.exec('set local role anon');
    await tx.query('select public.set_product_archived($1, true)', [item]);
  }), /permission denied/);
  assert.equal((await readProduct(item)).archived, false);
});

test('注文済みは在庫を増やさず、受け取り時に一度だけ在庫を増やす', async () => {
  const id = await product()
  await assert.rejects(rpc(outsider, 'set_product_order', id, true, null), /NOT_ALLOWED/)
  await rpc(owner, 'set_trip_store', id, 'Amazon')
  const { order_id: first } = await rpc(owner, 'set_product_order', id, true, null)
  assert.equal((await readProduct(id)).quantity, 0)
  assert.deepEqual(await rpc(member, 'set_product_order', id, true, null), { order_id: first })
  const { rows } = await asUser(member, tx => tx.query('select ordered_store from public.products where id=$1', [id]))
  assert.equal(rows[0].ordered_store, 'Amazon')

  const request = randomUUID()
  const received = await rpc(member, 'record_order_delivery', request, id, first)
  assert.equal(received.quantity_added, 1)
  assert.equal((await readProduct(id)).quantity, 1)
  assert.deepEqual(await rpc(member, 'record_order_delivery', request, id, first), received)
  await assert.rejects(rpc(owner, 'record_order_delivery', randomUUID(), id, first), /ORDER_CHANGED/)
  await rpc(owner, 'adjust_stock', randomUUID(), id, 'use', 1)

  const { order_id: next } = await rpc(owner, 'set_product_order', id, true, null)
  assert.notEqual(next, first)
  assert.deepEqual(await rpc(member, 'record_order_delivery', request, id, first), received)
  await assert.rejects(rpc(owner, 'set_product_order', id, false, first), /ORDER_CHANGED/)
  assert.deepEqual(await rpc(owner, 'set_product_order', id, false, next), { order_id: null })
  assert.equal((await readProduct(id)).quantity, 0)
  const audit = tx => tx.query(
    'select order_id, actor_name, kind, store_name from public.order_events where product_id=$1 order by created_at',
    [id]
  )
  assert.deepEqual((await asUser(member, audit)).rows, [
    { order_id: first, actor_name: '管理者', kind: 'order_placed', store_name: 'Amazon' },
    { order_id: next, actor_name: '管理者', kind: 'order_placed', store_name: '楽天' },
    { order_id: next, actor_name: '管理者', kind: 'order_cancelled', store_name: '楽天' },
  ])
  assert.deepEqual((await asUser(outsider, audit)).rows, [])
  const deliveries = await asUser(owner, tx => tx.query(
    'select kind, actor_name, completed_order_id from public.movements where product_id=$1 and completed_order_id is not null',
    [id]
  ))
  assert.deepEqual(deliveries.rows, [{ kind: 'purchase', actor_name: '家族', completed_order_id: first }])
})
