import { dateRange } from './inventory.js'

export function mergeRecords(movements, ...changes) {
  if (!changes.some(rows => rows.length)) return movements
  return movements.concat(...changes).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
}

export function recordKind(record) {
  return record.completed_order_id ? 'order_received' : record.kind
}

export function filterRecords(records, {
  productId = '', person = '', kind = '', period = 'all', start = '', end = '',
} = {}, now = new Date()) {
  const range = period === 'all' ? null : dateRange({ period, start, end }, now)
  if (period !== 'all' && !range) return { rows: [], invalidRange: true }

  const rows = records.filter(record => {
    if (productId && record.product_id !== productId) return false
    if (person && record.actor_name !== person) return false
    if (kind && recordKind(record) !== kind) return false
    if (!range) return true

    const timestamp = Date.parse(record.created_at)
    return timestamp >= range.startMs && timestamp < range.endMs
  })
  return { rows, invalidRange: false }
}

export function recordPeople(records) {
  const names = records.map(record => record.actor_name)
    .filter(name => typeof name === 'string' && name.trim().length > 0)
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, 'ja'))
}
