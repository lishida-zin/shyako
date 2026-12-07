import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filterRecords, recordPeople, mergeRecords } from '../src/record-filters.js'

const rows = [
  { id: '1', product_id: 'tissue', actor_name: 'ゆうすけ', kind: 'purchase', created_at: '2026-12-05T15:00:00.000Z' },
  { id: '2', product_id: 'soap', actor_name: 'ゆうすけ', kind: 'purchase', created_at: '2026-12-05T15:00:00.000Z' },
  { id: '3', product_id: 'tissue', actor_name: 'はな', kind: 'purchase', created_at: '2026-12-06T14:59:59.999Z' },
  { id: '4', product_id: 'tissue', actor_name: 'ゆうすけ', kind: 'use', created_at: '2026-12-06T14:59:59.999Z' },
  { id: '5', product_id: 'tissue', actor_name: 'ゆうすけ', kind: 'purchase', created_at: '2026-12-06T14:59:59.999Z' },
  { id: '6', product_id: 'tissue', actor_name: 'ゆうすけ', kind: 'purchase', created_at: '2026-12-06T15:00:00.000Z' },
  { id: '7', product_id: 'tissue', actor_name: 'ゆうすけ', kind: 'purchase', created_at: '2026-12-05T14:59:59.999Z' },
  { id: '8', product_id: 'tissue', actor_name: 'ゆうすけ', kind: 'undo', reverses: '1', created_at: '2026-12-07T10:00:00.000Z' },
  { id: '9', product_id: 'archived', actor_name: 'あき', kind: 'initial', created_at: '2025-12-07T10:00:00.000Z' },
]

test('名前の変更が日時順で並び、名前の変更だけを絞り込める', () => {
  const change = { id: 'rename', actor_name: 'あき', kind: 'display_name', created_at: '2026-12-06T15:00:00.001Z' }
  const records = mergeRecords([rows[7], rows[5]], [change])
  assert.deepEqual(records.map(record => record.id), ['8', 'rename', '6'])
  assert.deepEqual(filterRecords(records, { kind: 'display_name', person: 'あき' }).rows, [change])
  assert.deepEqual(filterRecords(records, { productId: 'tissue' }).rows, [rows[7], rows[5]])
})

test('初期表示では取り消し前の記録、取り消し、開始時の在庫も元の順に表示する', () => {
  assert.deepEqual(filterRecords(rows), { rows, invalidRange: false })
})

test('日付、商品、記録した人、操作の条件を組み合わせる', () => {
  const result = filterRecords(rows, {
    productId: 'tissue', person: 'ゆうすけ', kind: 'purchase',
    period: 'range', start: '2026-12-06', end: '2026-12-06',
  })
  assert.deepEqual(result, { rows: [rows[0], rows[4]], invalidRange: false })
})

test('過去1か月は日本時間の今日の終わりまで含める', () => {
  const now = new Date('2026-12-06T14:00:00.000Z')
  const result = filterRecords(rows, { period: 'past1', kind: 'purchase' }, now)
  assert.deepEqual(result, { rows: [rows[0], rows[1], rows[2], rows[4], rows[6]], invalidRange: false })
})

test('範囲が未入力または逆順のときは、結果なしとして日付の入力を促せる', () => {
  assert.deepEqual(filterRecords(rows, { period: 'range', start: '2026-12-06' }), { rows: [], invalidRange: true })
  assert.deepEqual(filterRecords(rows, { period: 'range', start: '2026-12-06', end: '2026-12-05' }), { rows: [], invalidRange: true })
})

test('取り消しで絞ると取り消し記録だけが出る', () => {
  assert.deepEqual(filterRecords(rows, { kind: 'undo' }), { rows: [rows[7]], invalidRange: false })
})

test('記録した人の選択肢に、保存済みの名前を重複なく日本語順で出す', () => {
  assert.deepEqual(recordPeople([...rows, { actor_name: '' }, {}]), ['あき', 'はな', 'ゆうすけ'])
})

test('注文の記録は日付と商品で絞れ、受け取りにだけ届いたを使う', () => {
  const received = { ...rows[0], id: 'received', completed_order_id: 'order' }
  const order = { ...rows[0], id: 'order', kind: 'order_placed' }
  const records = mergeRecords([rows[0], received], [], [order])
  assert.deepEqual(filterRecords(records, { kind: 'order_received', productId: 'tissue' }).rows, [received])
  assert.deepEqual(filterRecords(records, { kind: 'order_placed' }).rows, [order])
  assert.deepEqual(filterRecords(records, { kind: 'purchase' }).rows, [rows[0]])
})
