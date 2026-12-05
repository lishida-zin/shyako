import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupShopping, historyTotals, mutationQueue, undoPreview } from '../src/inventory.js'

test('残りが少ない物を今回の購入先で集める', () => {
  const paper = { quantity: 1, threshold: 1, default_store: 'Amazon定期便', trip_store: '楽天' }
  const soap = { quantity: 0, threshold: 1, default_store: 'Amazon定期便', trip_store: '' }
  assert.deepEqual([...groupShopping([paper, soap, { quantity: 2, threshold: 1 }])], [
    ['楽天', [paper]], ['まだ決めていない', [soap]],
  ])
})

test('開始時と取り消し済みを集計から外す', () => {
  const date = '2026-12-02T01:00:00Z'
  const records = [
    { id: 'one', created_at: date, kind: 'initial', quantity: 8 },
    { id: 'two', created_at: date, kind: 'purchase', quantity: 5 },
    { id: 'three', created_at: date, kind: 'use', quantity: 3 },
    { id: 'four', created_at: '2026-12-05T01:00:00Z', kind: 'undo', reverses: 'two' },
    { id: 'five', created_at: '2026-10-01T01:00:00Z', kind: 'purchase', quantity: 9 },
  ]
  assert.deepEqual(historyTotals(records, 1, new Date('2026-12-05T12:00:00Z')), { purchase: 0, use: 3 })
  assert.deepEqual(historyTotals(records, 6, new Date('2026-12-05T12:00:00Z')), { purchase: 9, use: 3 })
})

test('再送する操作は最初のIDで実行する', async () => {
  const queue = mutationQueue()
  const received = []
  const send = async (args) => {
    received.push(args)
    if (received.length === 1) throw new TypeError('network')
  }
  const action = queue.prepare('adjust_stock', { p_product_id: 'soap' })
  await assert.rejects(() => queue.send(action, send))
  await queue.send(action, send)
  assert.ok(received[0].p_request_id)
  assert.deepEqual(received[0], received[1])
})

test('購入と使用の取り消しで、残りの数がどう変わるかを示す', () => {
  const purchase = { id: 'a', kind: 'purchase', quantity: 3 }
  const use = { id: 'b', kind: 'use', quantity: 2 }
  assert.deepEqual(undoPreview(purchase, 5, new Set()), { before: 5, after: 2, blocked: false })
  assert.deepEqual(undoPreview(use, 5, new Set()), { before: 5, after: 7, blocked: false })
})

test('開始時の在庫と取り消し済みの記録には再取り消しを出さない', () => {
  const undone = new Set(['a'])
  assert.equal(undoPreview({ id: 'a', kind: 'purchase', quantity: 1 }, 3, undone), null)
  assert.equal(undoPreview({ id: 'b', kind: 'initial', quantity: 1 }, 3, undone), null)
  assert.equal(undoPreview({ id: 'c', kind: 'undo', quantity: 1 }, 3, undone), null)
})

test('在庫が足りないときは購入の取り消しを止める', () => {
  const purchase = { id: 'a', kind: 'purchase', quantity: 3 }
  assert.deepEqual(undoPreview(purchase, 2, new Set()), { before: 2, after: -1, blocked: true })
})
