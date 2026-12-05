export function isLow(product) {
  return product.threshold != null && product.quantity <= product.threshold
}

export function groupShopping(products) {
  const groups = new Map()
  for (const product of products.filter(isLow)) {
    const store = (product.trip_store ?? product.default_store) || 'まだ決めていない'
    if (!groups.has(store)) groups.set(store, [])
    groups.get(store).push(product)
  }
  return groups
}

export function undoPreview(record, quantity, undone) {
  if (!record || !['purchase', 'use'].includes(record.kind) || undone.has(record.id)) return null
  const after = quantity + (record.kind === 'purchase' ? -record.quantity : record.quantity)
  return { before: quantity, after, blocked: after < 0 || after > 9_999_999 }
}

export function historyTotals(records, months, now = new Date()) {
  const { purchase, use } = historySummary(records, months, now)
  return { purchase, use }
}

export function historySummary(records, months, now = new Date()) {
  const reversed = new Set(records.filter(record => record.kind === 'undo').map(record => record.reverses))
  const japanOffset = 9 * 60 * 60 * 1000
  const start = new Date(now.getTime() + japanOffset)
  const day = start.getUTCDate()
  start.setUTCDate(1)
  start.setUTCMonth(start.getUTCMonth() - months)
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate()
  start.setUTCDate(Math.min(day, lastDay))
  const earliest = start.getTime() - japanOffset
  // Supabase records time on the server, which can be slightly ahead of the browser.
  const latest = now.getTime() + 60_000
  let spending = 0
  let pricedQuantity = 0
  let pricedPurchases = 0
  let registeredPurchases = 0
  let unpricedPurchases = 0
  const totals = { purchase: 0, use: 0 }
  for (const record of records) {
    const timestamp = Date.parse(record.created_at)
    if (!(record.kind in totals) || reversed.has(record.id) || !Number.isFinite(timestamp) || timestamp < earliest || timestamp > latest) continue
    totals[record.kind] += record.quantity
    if (record.kind !== 'purchase') continue
    if (record.purchase_total_yen == null) { unpricedPurchases++; continue }
    spending += record.purchase_total_yen
    pricedQuantity += record.quantity
    pricedPurchases++
    if (record.purchase_price_source === 'registered') registeredPurchases++
  }
  return { ...totals, monthlyUse: totals.use / months, spending, averagePrice: pricedQuantity ? spending / pricedQuantity : null, unpricedPurchases, pricedPurchases, registeredPurchases }
}

export function mutationQueue() {
  return {
    prepare(name, params) {
      return { name, params: { ...params, p_request_id: crypto.randomUUID() } }
    },
    send(action, request) {
      return request(action.params)
    },
  }
}
