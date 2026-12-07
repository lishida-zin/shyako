import assert from 'node:assert/strict'
import test from 'node:test'
import { calendarDate, dateRange, historySummaryForRange, purchaseSpendingByPeriod } from '../src/inventory.js'

test('今日の日付は日本時間の午前0時に切り替わる', () => {
  assert.equal(calendarDate(new Date('2026-04-30T14:59:59.999Z')), '2026-04-30')
  assert.equal(calendarDate(new Date('2026-04-30T15:00:00.000Z')), '2026-05-01')
})

test('今日までの期間は月末を補正し、今日の終わりまでを含む', () => {
  const now = new Date('2024-03-30T15:00:00Z')
  const range = dateRange({ period: 'past1' }, now)
  assert.deepEqual(range, {
    startDate: '2024-02-29', endDate: '2024-03-31',
    startMs: Date.parse('2024-02-28T15:00:00Z'), endMs: Date.parse('2024-03-31T15:00:00Z'), months: 1,
  })
  assert.equal(dateRange({ period: 'past6' }, now).startDate, '2023-09-30')
  assert.equal(dateRange({ period: 'past12' }, now).startDate, '2023-03-31')
})

test('指定日からの期間は1・6・12か月後の午前0時で終わる', () => {
  for (const [months, endDate, boundary] of [
    [1, '2026-02-27', '2026-02-27T15:00:00Z'],
    [6, '2026-07-30', '2026-07-30T15:00:00Z'],
    [12, '2027-01-30', '2027-01-30T15:00:00Z'],
  ]) {
    assert.deepEqual(dateRange({ period: `from${months}`, start: '2026-01-31' }), {
      startDate: '2026-01-31', endDate,
      startMs: Date.parse('2026-01-30T15:00:00Z'), endMs: Date.parse(boundary), months,
    })
  }
})

test('任意の日付は両端の1日を含め、同じ日も指定できる', () => {
  const range = dateRange({ period: 'range', start: '2026-03-01', end: '2026-03-01' })
  assert.deepEqual(range, {
    startDate: '2026-03-01', endDate: '2026-03-01', months: null,
    startMs: Date.parse('2026-02-28T15:00:00Z'), endMs: Date.parse('2026-03-01T15:00:00Z'),
  })
})

test('日付が欠けている、存在しない、前後が逆の場合は集計しない', () => {
  for (const query of [
    { period: 'other' },
    { period: 'from1' },
    { period: 'from1', start: '2026-02-29' },
    { period: 'from6', start: '2026-2-01' },
    { period: 'range', start: '2026-03-01' },
    { period: 'range', start: '2026-03-01', end: '2026-02-28' },
  ]) assert.equal(dateRange(query), null)
})

test('期間内の購入・使用・支出を集計し、期間外で取り消した記録も外す', () => {
  const at = '2026-02-28T15:00:00.000Z'
  const end = '2026-03-01T14:59:59.999Z'
  const records = [
    { id: 'before', kind: 'purchase', quantity: 10, purchase_total_yen: 600, created_at: '2026-02-28T14:59:59.999Z' },
    { id: 'purchase', kind: 'purchase', quantity: 2, purchase_total_yen: 380, created_at: at },
    { id: 'registered', kind: 'purchase', quantity: 3, purchase_total_yen: 600, purchase_price_source: 'registered', created_at: at },
    { id: 'unpriced', kind: 'purchase', quantity: 1, created_at: at },
    { id: 'zero', kind: 'purchase', quantity: 2, purchase_total_yen: 0, purchase_price_source: 'registered', created_at: at },
    { id: 'use', kind: 'use', quantity: 4, created_at: end },
    { id: 'undone', kind: 'purchase', quantity: 300, purchase_total_yen: 9_000, purchase_price_source: 'registered', created_at: at },
    { id: 'later-undo', kind: 'undo', reverses: 'undone', created_at: '2026-03-02T00:00:00Z' },
    { id: 'next', kind: 'use', quantity: 50, created_at: '2026-03-01T15:00:00Z' },
  ]
  const range = dateRange({ period: 'range', start: '2026-03-01', end: '2026-03-01' })
  assert.deepEqual(historySummaryForRange(records, range), {
    purchase: 8, use: 4, monthlyUse: null, spending: 980, registeredSpending: 600,
    averagePrice: 140, unpricedPurchases: 1, pricedPurchases: 3, registeredPurchases: 2,
  })
})

test('6か月の期間では使用数から月あたりを計算する', () => {
  const range = dateRange({ period: 'from6', start: '2026-01-01' })
  const records = [{ kind: 'use', quantity: 9, created_at: '2026-04-01T00:00:00Z' }]
  assert.equal(historySummaryForRange(records, range).monthlyUse, 1.5)
})

test('購入額のグラフを日本時間の週や月に分け、取り消しと空欄を外す', () => {
  const records = [
    { id: 'before-midnight', kind: 'purchase', purchase_total_yen: 500, created_at: '2026-05-03T14:59:59.999Z' },
    { id: 'after-midnight', kind: 'purchase', purchase_total_yen: 700, created_at: '2026-05-03T15:00:00.000Z' },
    { id: 'unknown', kind: 'purchase', purchase_total_yen: null, created_at: '2026-05-04T00:00:00.000Z' },
    { id: 'cancelled', kind: 'purchase', purchase_total_yen: 320, created_at: '2026-05-04T08:00:00.000Z' },
    { id: 'next', kind: 'purchase', purchase_total_yen: 320, created_at: '2026-05-04T15:00:00.000Z' },
    { kind: 'undo', reverses: 'cancelled', created_at: '2026-05-11T00:00:00.000Z' },
  ]
  const week = dateRange({ period: 'range', start: '2026-05-03', end: '2026-05-04' })
  const halfYear = dateRange({ period: 'from6', start: '2026-01-01' })
  assert.deepEqual(purchaseSpendingByPeriod(records, week), {
    granularity: 'week', rows: [['2026-04-27', 500], ['2026-05-04', 700]],
  })
  assert.deepEqual(purchaseSpendingByPeriod(records, halfYear), { granularity: 'month', rows: [['2026-05', 1520]] })
})
