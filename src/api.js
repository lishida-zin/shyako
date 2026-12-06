import { createClient } from '@supabase/supabase-js'
import { isLow } from './inventory.js'

export function connect() {
  if (['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).get('demo') === '1') return demo()
  const url = import.meta.env.VITE_SUPABASE_URL
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) return null
  const client = createClient(url, key)
  async function result(query) {
    const { data, error, status } = await query
    if (error) {
      if (status === 0 || status >= 500) throw new TypeError('NETWORK')
      throw Object.assign(new Error(error.message), { details: error.details })
    }
    return data
  }
  async function session(create = false) {
    const { session: current } = await result(client.auth.getSession())
    if (current || !create) return current
    return (await result(client.auth.signInAnonymously())).session
  }
  async function pages(query) {
    const rows = []
    const batchSize = 500
    for (let offset = 0; ; offset += batchSize) {
      const next = await result(query().range(offset, offset + batchSize - 1))
      rows.push(...next)
      if (next.length < batchSize) return rows
    }
  }
  return {
    session,
    async homes(current) {
      if (!current) return []
      return result(client.rpc('my_households'))
    },
    async load(id) {
      const within = table => client.from(table).select('*').eq('household_id', id)
      const [products, movements, members, nameChanges, household] = await Promise.all([
        pages(() => within('products').order('name').order('id')),
        pages(() => within('movements').order('created_at', { ascending: false }).order('id', { ascending: false })),
        result(within('members').eq('active', true).order('display_name')),
        pages(() => within('name_changes').order('created_at', { ascending: false }).order('id', { ascending: false })),
        result(client.from('households').select('name').eq('id', id).maybeSingle()),
      ])
      return { householdName: household?.name, products, movements, members, nameChanges }
    },
    rpc(name, params) { return result(client.rpc(name, params)) },
  }
}

function demo() {
  const storageKey = 'shyako-demo-v1'
  const defaultHome = { id: 'demo', name: 'サンプルの家', member_id: 'me', is_admin: true, display_name: 'ゆうすけ' }
  const sample = [
    ['paper', 'トイレットペーパー', 'パック', 1, 1, 'Amazon定期便'],
    ['tissue', 'ティッシュ', '箱', 2, 1, null],
    ['cleaner', 'お風呂の洗剤', '袋', 2, 1, '楽天'],
    ['rice', 'お米', '袋', 1, 0, null],
  ].map(([id, name, unit, quantity, threshold, default_store]) => ({ id, name, unit, quantity, threshold, default_store }))
  const read = () => JSON.parse(localStorage.getItem(storageKey) || 'null') ?? {
    products: sample.map(product => ({ ...product })), movements: [], members: [{ id: 'me', display_name: 'ゆうすけ', is_admin: true }], responses: {},
  }
  return {
    isDemo: true,
    async session() { return { user: { id: 'me' } } },
    async homes() { return [defaultHome] },
    async load() { return read() },
    async rpc(name, p) {
      const state = read()
      if (state.responses[p.p_request_id]) return state.responses[p.p_request_id]
      let product = state.products.find(row => row.id === p.p_product_id)
      let movement
      let response = {}
      if (product?.archived_at && ['adjust_stock', 'record_purchase', 'record_quick_purchase'].includes(name)) throw new Error('PRODUCT_ARCHIVED')
      if (name === 'create_product' || name === 'create_product_with_price') {
        if (p.p_barcode && state.products.some(row => row.barcode === p.p_barcode)) throw new Error('BARCODE_EXISTS')
        product = { id: crypto.randomUUID(), name: p.p_name, unit: p.p_unit, barcode: p.p_barcode, quantity: p.p_quantity, threshold: p.p_threshold, default_store: p.p_default_store, default_unit_price_yen: p.p_default_unit_price_yen ?? null, units_per_purchase: p.p_units_per_purchase ?? 1 }
        state.products.push(product)
        movement = { kind: 'initial', quantity: product.quantity }
      }
      if (name === 'adjust_stock' || name === 'record_purchase') {
        const kind = name === 'record_purchase' ? 'purchase' : p.p_kind
        const delta = kind === 'use' ? -p.p_quantity : p.p_quantity
        if (product.quantity + delta < 0) throw new Error('STOCK_INSUFFICIENT')
        product.quantity += delta
        movement = { kind, quantity: p.p_quantity, purchase_total_yen: p.p_total_yen ?? null }
      }
      if (name === 'record_quick_purchase') {
        const quantity = product.units_per_purchase ?? 1
        const price = product.default_unit_price_yen ?? null
        product.quantity += quantity
        movement = { kind: 'purchase', quantity, purchase_total_yen: price, purchase_price_source: price == null ? null : 'registered' }
      }
      if (name === 'record_stock_batch') {
        const purchase = p.p_kind === 'purchase'
        const lines = p.p_lines.map(line => {
          const item = state.products.find(row => row.id === line.product_id)
          if (!item) throw new Error('BAD_INPUT')
          if (item.archived_at) throw new Error('PRODUCT_ARCHIVED')
          const quantity = purchase ? line.quantity * (item.units_per_purchase ?? 1) : line.quantity
          if (!purchase && item.quantity < quantity) {
            throw Object.assign(new Error('STOCK_INSUFFICIENT'), { details: JSON.stringify({ product_id: item.id, quantity: item.quantity }) })
          }
          if (purchase && item.quantity + quantity > 9_999_999) throw new Error('STOCK_LIMIT')
          const price = purchase && item.default_unit_price_yen != null ? line.quantity * item.default_unit_price_yen : null
          if (price > 999_999_999) throw new Error('PRICE_LIMIT')
          return { item, quantity, price }
        })
        for (const { item, quantity, price } of lines) {
          item.quantity += purchase ? quantity : -quantity
          if (!isLow(item)) item.trip_store = null
          addMovement(item, { kind: p.p_kind, quantity, purchase_total_yen: price, purchase_price_source: price == null ? null : 'registered' })
        }
        response = { count: lines.length }
      }
      if (name === 'undo_stock') {
        const original = state.movements.find(row => row.id === p.p_movement_id)
        if (state.movements.some(row => row.reverses === original.id)) throw new Error('ALREADY_UNDONE')
        product = state.products.find(row => row.id === original.product_id)
        const delta = original.kind === 'purchase' ? -original.quantity : original.quantity
        if (product.quantity + delta < 0) throw new Error('STOCK_INSUFFICIENT')
        product.quantity += delta
        movement = { kind: 'undo', quantity: original.quantity, reverses: original.id }
      }
      if (name === 'set_trip_store') product.trip_store = p.p_store
      if (name === 'set_product_archived') product.archived_at = p.p_archived ? (product.archived_at ?? new Date().toISOString()) : null
      if (name === 'update_product_settings' || name === 'update_product_settings_with_price') {
        product.threshold = p.p_threshold
        product.default_store = p.p_default_store
        if (name === 'update_product_settings_with_price') {
          product.default_unit_price_yen = p.p_default_unit_price_yen
          product.units_per_purchase = p.p_units_per_purchase
        }
      }
      if (product && !isLow(product)) product.trip_store = null
      if (movement) response = addMovement(product, movement)
      if (p.p_request_id) state.responses[p.p_request_id] = response
      localStorage.setItem(storageKey, JSON.stringify(state))
      return response

      function addMovement(item, entry) {
        const id = crypto.randomUUID()
        state.movements.unshift({ ...entry, id, product_id: item.id, actor_name: 'ゆうすけ', created_at: new Date().toISOString() })
        return { movement_id: id, product_id: item.id, quantity: item.quantity, quantity_added: entry.quantity }
      }
    },
  }
}
