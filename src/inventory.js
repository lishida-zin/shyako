export function isLow(product) {
  return product.threshold != null && product.quantity <= product.threshold
}

export function groupShopping(products, ordered = false) {
  const groups = new Map()
  for (const product of products) {
    if (ordered ? !product.order_id : (!isLow(product) || product.order_id)) continue
    const store = (ordered ? product.ordered_store : (product.trip_store ?? product.default_store)) || 'まだ決めていない'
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

const dayMilliseconds = 24 * 60 * 60 * 1000
const japanOffset = 9 * 60 * 60 * 1000

function dateLabel(milliseconds) {
  const date = new Date(milliseconds)
  const year = date.getUTCFullYear()
  return year >= 1 && year <= 9999 ? date.toISOString().slice(0, 10) : null
}

function midnight(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
  const time = Date.parse(`${value}T00:00:00Z`)
  return dateLabel(time) === value ? time : NaN
}

function shiftMonth(milliseconds, months) {
  const shifted = new Date(milliseconds)
  const originalDay = shifted.getUTCDate()
  shifted.setUTCDate(1)
  shifted.setUTCMonth(shifted.getUTCMonth() + months + 1, 0)
  shifted.setUTCDate(Math.min(originalDay, shifted.getUTCDate()))
  return shifted.getTime()
}

export function calendarDate(now = new Date()) {
  return dateLabel(now.getTime() + japanOffset)
}

export function dateRange({ period, start, end } = {}, now = new Date()) {
  let firstDay
  let lastDay
  let months = null
  if (period === 'range') {
    firstDay = midnight(start)
    lastDay = midnight(end)
  } else {
    const option = /^(past|from)(1|6|12)$/.exec(period)
    if (!option) return null
    months = Number(option[2])
    if (option[1] === 'past') {
      lastDay = midnight(calendarDate(now))
      firstDay = shiftMonth(lastDay, -months)
    } else {
      firstDay = midnight(start)
      lastDay = shiftMonth(firstDay, months) - dayMilliseconds
    }
  }
  const startDate = dateLabel(firstDay)
  const endDate = dateLabel(lastDay)
  if (!startDate || !endDate || firstDay > lastDay) return null
  return {
    startDate, endDate, startMs: firstDay - japanOffset,
    endMs: lastDay + dayMilliseconds - japanOffset, months,
  }
}

export function historySummary(records, months, now = new Date()) {
  const earliest = shiftMonth(now.getTime() + japanOffset, -months) - japanOffset
  // Allow a slightly ahead server clock. The final allowed millisecond is inclusive.
  const latest = now.getTime() + 60_001
  const { registeredSpending: _, ...summary } = summarize(records, earliest, latest, months)
  return summary
}

export function historySummaryForRange(records, range) {
  return range ? summarize(records, range.startMs, range.endMs, range.months) : null
}

export function purchaseSpendingByPeriod(records, range) {
  const reversed = new Set(records.filter(record => record.kind === 'undo').map(record => record.reverses))
  const days = (range.endMs - range.startMs) / dayMilliseconds
  const granularity = days <= 35 ? 'week' : days <= 400 ? 'month' : 'year'
  const buckets = new Map()
  for (const record of records) {
    const timestamp = Date.parse(record.created_at)
    if (record.kind !== 'purchase' || record.purchase_total_yen == null || reversed.has(record.id)) continue
    if (!Number.isFinite(timestamp) || timestamp < range.startMs || timestamp >= range.endMs) continue

    const day = new Date(timestamp + japanOffset)
    const weekday = (day.getUTCDay() + 6) % 7
    const monday = dateLabel(day.getTime() - weekday * dayMilliseconds)
    const key = granularity === 'week' ? (monday ?? range.startDate)
      : dateLabel(day.getTime()).slice(0, granularity === 'month' ? 7 : 4)
    buckets.set(key, (buckets.get(key) ?? 0) + record.purchase_total_yen)
  }
  return { granularity, rows: [...buckets].sort(([a], [b]) => a.localeCompare(b)) }
}

function summarize(records, startMs, endMs, months) {
  const reversed = new Set(records.filter(record => record.kind === 'undo').map(record => record.reverses))
  let spending = 0
  let pricedQuantity = 0
  let pricedPurchases = 0
  let registeredPurchases = 0
  let registeredSpending = 0
  let unpricedPurchases = 0
  const totals = { purchase: 0, use: 0 }
  for (const record of records) {
    const timestamp = Date.parse(record.created_at)
    if (!Object.hasOwn(totals, record.kind) || reversed.has(record.id) || !Number.isFinite(timestamp) || timestamp < startMs || timestamp >= endMs) continue
    totals[record.kind] += record.quantity
    if (record.kind !== 'purchase') continue
    if (record.purchase_total_yen == null) { unpricedPurchases++; continue }
    spending += record.purchase_total_yen
    pricedQuantity += record.quantity
    pricedPurchases++
    if (record.purchase_price_source === 'registered') {
      registeredPurchases++
      registeredSpending += record.purchase_total_yen
    }
  }
  return {
    ...totals, monthlyUse: months === null ? null : totals.use / months,
    spending, averagePrice: pricedQuantity ? spending / pricedQuantity : null,
    unpricedPurchases, pricedPurchases, registeredPurchases, registeredSpending,
  }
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
