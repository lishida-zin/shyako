import test from 'node:test'
import assert from 'node:assert/strict'
import { historySummary } from '../src/inventory.js'
import { packageText, requestPhotoSuggestion } from '../src/photo.js'

test('写真に写った文字を選び、改行と余分な空白を整える', () => {
  const text = '   \nバス  マジックリン\n330mL\n330mL\n'
  assert.deepEqual(packageText(text), ['バスマジックリン', '330mL'])
})

test('AIの上限を通知してもローカルで読んだ商品名は変更しない', async () => {
  const name = packageText('確認用ティッシュ')[0]
  await assert.rejects(() => requestPhotoSuggestion('https://unit.example/recognize', new Blob(), 'session', 'house',
    async () => new Response(null, { status: 429 })), /PHOTO_LIMIT/)
  assert.equal(name, '確認用ティッシュ')
})

test('購入額は金額入りの個数で加重平均し、未入力の購入と取り消しを区別する', () => {
  const created_at = '2026-12-01T00:00:00Z'
  const records = [
    ['a', 'purchase', 3, 600], ['b', 'purchase', 1, 100], ['c', 'purchase', 1, null],
    ['d', 'purchase', 2, 1000], ['e', 'purchase', 1, 0], ['f', 'use', 9, null],
  ].map(([id, kind, quantity, purchase_total_yen]) => ({ id, kind, quantity, purchase_total_yen, created_at }))
  records.push({ id: 'g', kind: 'undo', reverses: 'd', quantity: 2, created_at })
  const summary = historySummary(records, 6, new Date('2026-12-05T00:00:00Z'))
  assert.deepEqual(summary, { purchase: 6, use: 9, monthlyUse: 1.5, spending: 700, averagePrice: 140, unpricedPurchases: 1, pricedPurchases: 3, registeredPurchases: 0 })
})

test('取り消していない購入だけを、登録した値段で記録した件数に含める', () => {
  const created_at = '2026-12-01T00:00:00Z'
  const records = [
    { id: 'a', kind: 'purchase', quantity: 1, purchase_total_yen: 0, purchase_price_source: 'registered', created_at },
    { id: 'b', kind: 'purchase', quantity: 1, purchase_total_yen: 500, purchase_price_source: 'registered', created_at },
    { id: 'c', kind: 'undo', reverses: 'b', quantity: 1, created_at },
    { id: 'd', kind: 'purchase', quantity: 2, purchase_total_yen: 800, created_at },
  ]
  const summary = historySummary(records, 1, new Date('2026-12-05T00:00:00Z'))
  assert.equal(summary.registeredPurchases, 1)
  assert.equal(summary.spending, 800)
})

test('購入額の入力が一件もないと、1つあたりの平均は出さない', () => {
  const summary = historySummary([], 12)
  assert.equal(summary.averagePrice, null)
  assert.equal(summary.pricedPurchases, 0)
})

test('サーバーの時計が端末よりわずかに進んでいても直前の購入がすぐ集計される', () => {
  const rows = [{ id: 'a', kind: 'purchase', quantity: 1, purchase_total_yen: 200, created_at: '2026-12-05T00:00:00.500Z' }]
  assert.equal(historySummary(rows, 1, new Date('2026-12-05T00:00:00Z')).spending, 200)
})
