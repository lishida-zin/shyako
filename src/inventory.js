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

export function historyTotals(records, months, now = new Date()) {
  const reversed = new Set(records.filter(record => record.kind === 'undo').map(record => record.reverses))
  const japanOffset = 9 * 60 * 60 * 1000
  const start = new Date(now.getTime() + japanOffset)
  const day = start.getUTCDate()
  start.setUTCDate(1)
  start.setUTCMonth(start.getUTCMonth() - months)
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate()
  start.setUTCDate(Math.min(day, lastDay))
  const earliest = start.getTime() - japanOffset
  const totals = { purchase: 0, use: 0 }
  for (const record of records) {
    const timestamp = Date.parse(record.created_at)
    if (!(record.kind in totals) || reversed.has(record.id) || timestamp < earliest || timestamp > now.getTime()) continue
    totals[record.kind] += record.quantity
  }
  return totals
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
