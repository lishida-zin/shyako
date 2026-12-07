import '@fontsource/biz-udpgothic/400.css'
import '@fontsource/biz-udpgothic/700.css'
import './style.css'
import { connect } from './api.js'
import { isTheme, themes } from './themes.js'
import { fonts, isFont } from './fonts.js'
import { makeAccessLink, readAccessLink } from './device-links.js'
import { calendarDate, dateRange, groupShopping, historySummaryForRange, isLow, mutationQueue, purchaseSpendingByPeriod, undoPreview } from './inventory.js'
import { createPhotoCamera, packagePhoto, readPackagePhoto, requestPhotoSuggestion } from './photo.js'
import { filterRecords, mergeRecords, recordKind, recordPeople } from './record-filters.js'

const app = document.querySelector('#app')
const api = connect()
const paletteParam = new URLSearchParams(location.search).get('palette')
const themeKey = api?.isDemo ? 'shyako-demo-theme' : 'shyako-theme'
const savedTheme = localStorage.getItem(themeKey)
let palette = isTheme(paletteParam) ? paletteParam : isTheme(savedTheme) ? savedTheme : 'classic'
const fontKey = api?.isDemo ? 'shyako-demo-font' : 'shyako-font'
const savedFont = localStorage.getItem(fontKey)
let font = isFont(savedFont) ? savedFont : 'default'
let fontRequest = 0
applyTheme(palette)
applyFont(font).catch(() => {})

async function applyFont(id) {
  const request = ++fontRequest
  const choice = fonts[id]
  await choice.load?.()
  if (request !== fontRequest) return false
  document.documentElement.style.setProperty('--chosen-font', JSON.stringify(choice.family))
  font = id
  return true
}

function applyTheme(theme) {
  document.documentElement.dataset.palette = theme
  const background = getComputedStyle(document.documentElement).backgroundColor
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background)
}
const queue = mutationQueue()
const state = { page: 'stock', stockMode: 'active', historyMode: 'records', homes: [], products: [], movements: [], members: [], nameChanges: [], orderEvents: [], statsPeriod: 'past1', recordFilters: {}, busy: false }
const labels = { stock: '在庫', shopping: '買い足し', history: '記録と集計', family: '設定' }
const reasons = {
  BAD_INPUT: '入力した名前や数を確認してください。',
  BARCODE_EXISTS: 'このバーコードの商品は登録済みです。',
  STOCK_INSUFFICIENT: '在庫が足りません。今の残りを確認してください。',
  STOCK_LIMIT: '登録できる数の上限をこえています。',
  PRICE_LIMIT: '購入額が上限をこえています。数や、いつもの値段を確認してください。',
  INVITE_INVALID: '招待リンクが使えません。新しいリンクをもらってください。',
  INVITE_ALREADY_MEMBER: 'この端末はすでに参加しています。招待する家族の端末で開いてください。',
  DEVICE_LINK_INVALID: 'このリンクは使えません。今使っている端末で新しく作ってください。',
  DEVICE_ALREADY_LINKED: 'この端末はすでに追加されています。',
  DEVICE_MEMBERSHIP_CONFLICT: 'この端末は、同じ家の在庫を別の名前で使っています。',
  DEVICE_CURRENT: '今使っている端末は、ここから外せません。',
  RECOVERY_INVALID: '復旧コードを確認してください。',
  ALREADY_UNDONE: 'この記録はすでに取り消されています。',
  NOT_ALLOWED: '操作するには、世帯に参加してください。',
  PURCHASE_NOT_NEEDED: 'この商品は買い足し一覧から外れました。',
  ORDER_CHANGED: 'この注文はすでに変更されています。画面を開き直して確認してください。',
  PRODUCT_ARCHIVED: 'この商品はアーカイブにあります。在庫一覧に戻すと記録できます。',
}
const date = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'medium', timeStyle: 'short' })
const dayLabel = new Intl.DateTimeFormat('ja-JP', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' })
const amount = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 })
const yen = number => `${amount.format(number)}円`
const aiEndpoint = import.meta.env.VITE_PHOTO_AI_URL
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
const button = (label, action, id = '', cls = '', aria = '') => `<button type="button" data-action="${action}" data-id="${escape(id)}" class="${cls}"${aria ? ` aria-label="${escape(aria)}"` : ''}>${label}</button>`
const remaining = product => `のこり <strong class="quantity">${product.quantity}${escape(product.unit)}</strong>`
const productById = id => state.products.find(product => product.id === id)
const activeProducts = () => state.products.filter(product => !product.archived_at)
const archiveHint = '在庫画面の「アーカイブ」から戻せます。'
const cancelledRecords = () => new Set(state.movements.filter(row => row.kind === 'undo').map(row => row.reverses))
const movementLabel = { purchase: '買った', use: '使った', initial: 'はじめの在庫', undo: '取り消し' }
const nameChangeLabel = { household_name: '世帯の名前を変更', display_name: '表示名を変更' }
const orderLabels = { order_placed: '注文済み', order_received: '届いた', order_cancelled: '注文済みを取り消した' }
const recordKinds = { ...movementLabel, ...orderLabels, ...nameChangeLabel }
const options = (values, selected) => values.map(([key, label]) => `<option value="${escape(key)}" ${String(key) === String(selected) ? 'selected' : ''}>${escape(label)}</option>`).join('')
const productChoices = () => state.products.map(product => [product.id, product.name + (product.archived_at ? '（アーカイブ）' : '')])
const periodOptions = period => `<optgroup label="今日まで">${options([['past1', '過去1か月'], ['past6', '過去半年'], ['past12', '過去1年']], period)}</optgroup><optgroup label="開始日から">${options([['from1', '指定日から1か月'], ['from6', '指定日から半年'], ['from12', '指定日から1年']], period)}</optgroup>${options([['range', '開始日と終了日を選ぶ']], period)}`
const storeName = product => (product.trip_store ?? product.default_store) || 'まだ決めていない'
const unitsPerPurchase = product => product.units_per_purchase ?? 1
let scanner
let stopPhotoCamera
let refreshId = 0
let lastQuickAction

app.innerHTML = `<header><div class="mast"><h1>うちの在庫</h1><span id="home-name"></span></div><nav aria-label="メニュー"></nav></header>
  <main id="content" tabindex="-1"><div id="stock-heading"></div><div class="message" id="message" role="status" aria-live="polite"></div><div id="screen"></div></main>
  <dialog id="dialog" aria-labelledby="dialog-title"></dialog>`
const screen = document.querySelector('#screen')
const stockHeading = document.querySelector('#stock-heading')
const dialog = document.querySelector('#dialog')
const message = document.querySelector('#message')
const nav = document.querySelector('nav')

function show(text, { error = false, retry } = {}) {
  message.classList.toggle('error', error)
  message.replaceChildren(document.createTextNode(text))
  if (retry) {
    const block = document.createElement('div')
    block.innerHTML = button('同じ操作をもう一度送る', 'retry')
    message.append(block)
  }
}

function draw() {
  const home = state.home
  const focus = document.activeElement?.dataset
  document.querySelector('#home-name').textContent = api?.isDemo ? 'おためし用' : home?.name || ''
  app.dataset.section = home ? state.page : 'stock'
  nav.hidden = !home
  stockHeading.innerHTML = home && state.page === 'stock' ? stockHeader() : ''
  const lowCount = activeProducts().filter(product => isLow(product) && !product.order_id).length
  nav.innerHTML = home ? Object.entries(labels).map(([key, label]) => `<button type="button" data-action="page" data-id="${key}" data-section="${key}" ${key === state.page ? 'aria-current="page"' : ''}>${label}${key === 'shopping' && lowCount ? ` (${lowCount})` : ''}</button>`).join('') : ''
  screen.innerHTML = !api ? '<h2>準備中です</h2><p>在庫の保存先を設定すると、家族で使えるようになります。</p>' : !home ? welcome() : ({ stock, shopping, history, family })[state.page]()
  if (focus?.action) {
    const next = [...app.querySelectorAll('[data-action]')].find(elem => elem.dataset.action === focus.action && elem.dataset.id === focus.id)
    next?.focus({ preventScroll: true })
  }
  if (state.busy) setBusy(true)
}

function welcome() {
  if (state.deviceCode) return `<h2>自分の端末を追加</h2><p>今までと同じ名前で、家の在庫を使えます。</p><div class="panel actions">${button('この端末を追加する', 'join-device', '', 'primary')}</div>`
  return `<h2>家族で在庫を使う</h2>${state.invite ? '<p>招待リンクを受け取りました。表示名を入れると参加できます。</p>' : '<p>わが家の在庫を作るか、招待リンクで参加します。</p>'}
    <div class="panel actions">${state.invite ? button('家族に参加する', 'join', '', 'primary') : button('わが家の在庫を作る', 'create-home', '', 'primary') + button('招待コードで参加', 'join') + button('管理者の復旧', 'recover')}</div>`
}

function stockHeader() {
  if (state.stockMode === 'archive') return `<div class="title-row page-heading"><div><h2>アーカイブ</h2><p class="muted">また使う商品を在庫一覧に戻せます。</p></div>${button('在庫一覧へ', 'stock-mode', 'active')}</div>`
  return `<div class="title-row page-heading"><div><h2>在庫</h2><p class="muted">予備を出したら「使った」。</p></div><div class="stock-heading-actions">${activeProducts().length ? button('まとめて記録', 'batch-all', '', 'batch-button') : ''}${button('商品を追加', 'add', '', 'add-product')}</div></div>`
}

function stock() {
  const archived = state.products.filter(product => product.archived_at)
  if (state.stockMode === 'archive') return archiveList(archived)
  const products = activeProducts()
  const archiveButton = archived.length ? `<div class="archive-tools">${button(`アーカイブ (${archived.length})`, 'stock-mode', 'archive', 'secondary')}</div>` : ''
  if (!products.length) return `${archiveButton}<p class="panel">在庫一覧に商品がありません。</p>`
  return `${archiveButton}<ul class="inventory-items">${products.map(product => `<li class="stock-item" data-low="${isLow(product) && !product.order_id}"><div class="product-main"><h3>${escape(product.name)}</h3><div class="product-meta"><span>${remaining(product)}</span>${product.order_id ? '<strong class="order-status">注文済み</strong>' : isLow(product) ? '<strong class="low">そろそろ買い足し</strong>' : ''}</div>
    ${api.isDemo && product.default_unit_price_yen != null ? `<p class="muted demo-price">いつもの値段　${yen(product.default_unit_price_yen)}</p>` : ''}</div>
    <div class="stock-actions">
      ${button(`買った${unitsPerPurchase(product) > 1 ? `<small>${unitsPerPurchase(product)}${escape(product.unit)}増える</small>` : ''}`, 'purchase', product.id, 'primary daily-action', unitsPerPurchase(product) > 1 ? `${product.name}を買った。${unitsPerPurchase(product)}${product.unit}増える` : `${product.name}を買った`)}
      ${button('使った', 'use', product.id, 'use daily-action', `${product.name}を使った`)}
      ${button('設定', 'settings', product.id, 'secondary item-settings', `${product.name}の設定`)}
    </div></li>`).join('')}</ul>`
}

function archiveList(products) {
  if (!products.length) return '<p class="panel">アーカイブに商品はありません。</p>'
  return `<ul class="stock-list">${products.map(product => `<li class="row"><div><h3>${escape(product.name)}</h3><span>${remaining(product)}</span></div>${button('在庫一覧に戻す', 'restore-product', product.id, '', `${product.name}を在庫一覧に戻す`)}</li>`).join('')}</ul>`
}

function shopping() {
  const products = activeProducts()
  const waiting = groupShopping(products)
  const orders = groupShopping(products, true)
  return `<div class="page-heading"><h2>買い足し</h2><p>買う場所が決まったら、今回の購入先を選べます。</p></div>
    ${!waiting.size && !orders.size ? '<p class="panel">今は買い足す物がありません。</p>' : ''}
    ${waiting.size ? `<section class="shopping-group" aria-labelledby="waiting-title"><h3 id="waiting-title">これから買う</h3>${shoppingGroups(waiting)}</section>` : ''}
    ${orders.size ? `<section class="shopping-group" aria-labelledby="orders-title"><h3 id="orders-title">注文済み</h3>${shoppingGroups(orders, true)}</section>` : ''}`
}

function shoppingGroups(groups, ordered = false) {
  return [...groups].map(([store, products]) => `<section class="store${ordered ? ' ordered-store' : ''}"><h4>${escape(store)}</h4>
    <ul class="stock-list">${products.map(product => {
      const result = `${unitsPerPurchase(product)}${escape(product.unit)}増える`
      const actions = ordered
        ? button(`届いた<small>${result}</small>`, 'finish-order', product.id, 'primary order-arrived', `${product.name}が届いた。${unitsPerPurchase(product)}${product.unit}増える`)
          + button('注文済みを取り消す', 'cancel-order', product.id, 'secondary', `${product.name}の注文済みを取り消す`)
        : button('購入先を選ぶ', 'store', product.id, '', `${product.name}の購入先を選ぶ`)
          + button('注文済みにする', 'mark-order', product.id, 'order-button', `${product.name}を注文済みにする`)
          + button('届いた数を記録', 'arrived', product.id, 'primary', `${product.name}の届いた数を記録`)
      return `<li class="row"><div><strong>${escape(product.name)}</strong><br>${remaining(product)}</div><div class="actions">${actions}</div></li>`
    }).join('')}</ul>
  </section>`).join('')
}

function history() {
  return `<div class="page-heading"><h2>記録と集計</h2></div><div class="actions history-views" role="group" aria-label="記録と集計の表示切り替え">
    ${[['records', '記録'], ['summary', '集計']].map(([mode, label]) => `<button type="button" data-action="history-mode" data-id="${mode}" aria-pressed="${state.historyMode === mode}">${label}</button>`).join('')}
    </div>${state.historyMode === 'summary' ? historyStats() : historyRecords()}`
}

function historyStats() {
  if (!state.products.length) return '<p class="panel">商品を登録すると、集計を見られます。</p>'
  const product = productById(state.statsProduct)
  const today = calendarDate()
  const start = state.statsStart ?? today
  const end = state.statsEnd ?? today
  const period = state.statsPeriod
  const range = dateRange({ period, start, end })
  const filters = `<div class="filters analytics-filters">
      <label>集計する範囲<select id="stats-product">${options([['', '全体（すべての商品）'], ...productChoices()], product?.id ?? '')}</select></label>
      <label>集計する期間<select id="stats-period">${periodOptions(period)}</select></label>
    </div>
    ${period.startsWith('from') || period === 'range' ? `<div class="filters analytics-filters">
      <label>開始日<input id="stats-start" type="date" value="${escape(start)}"></label>
      ${period === 'range' ? `<label>終了日<input id="stats-end" type="date" value="${escape(end)}"></label>` : ''}
    </div>` : ''}`
  if (!range) return `${filters}<p class="panel" role="status">開始日と終了日を確認してください。開始日から終了日までを集計します。</p>`
  const formatDay = iso => dayLabel.format(new Date(`${iso}T00:00:00Z`))
  return `${filters}<p class="summary-period"><time datetime="${range.startDate}">${formatDay(range.startDate)}</time><span>〜</span><time datetime="${range.endDate}">${formatDay(range.endDate)}</time></p>
    ${product ? oneProductStats(product, range) : allProductStats(range)}`
}

function chartTrack(value, scale, type) {
  return `<div class="chart-track" aria-hidden="true"><span class="${type}" style="width:${value / scale * 100}%"></span></div>`
}

function quantityBars(totals, unit) {
  const max = Math.max(totals.purchase, totals.use, 1)
  return `<div class="counts-chart">
    ${[[totals.purchase, '買った数', 'bar-paid'], [totals.use, '使った数', 'bar-used']].map(([count, label, type]) => `<div class="count-row">
      <div class="row"><span>${label}</span><strong>${amount.format(count)}${unit}</strong></div>
      ${chartTrack(count, max, type)}
    </div>`).join('')}
  </div>`
}

function spendingChart(records, range) {
  const { granularity, rows } = purchaseSpendingByPeriod(records, range)
  if (!rows.length) return ''
  const title = { week: '週ごとの購入額', month: '月ごとの購入額', year: '年ごとの購入額' }[granularity]
  const format = key => {
    const [year, month, day] = key.split('-').map(Number)
    if (granularity === 'week') return `${month}月${day}日の週`
    return granularity === 'month' ? `${year}年${month}月` : `${year}年`
  }
  const max = rows.reduce((largest, [, value]) => Math.max(largest, value), 1)
  return `<section class="panel spending-chart" aria-labelledby="spending-title">
    <h3 id="spending-title">${title}</h3>
    <p class="muted chart-note">金額の記録がある時期を表示しています。</p>
    <ol class="chart-rows">${rows.map(([key, value]) => `<li class="count-row">
      <div class="row"><span>${format(key)}</span><strong>${yen(value)}</strong></div>
      ${chartTrack(value, max, 'bar-spending')}
    </li>`).join('')}</ol>
  </section>`
}

function oneProductStats(product, range) {
  const records = state.movements.filter(row => row.product_id === product.id)
  const totals = historySummaryForRange(records, range)
  const unit = escape(product.unit)
  return `<section class="panel" aria-labelledby="product-summary"><h3 id="product-summary">${escape(product.name)}</h3>
      ${quantityBars(totals, unit)}
      <dl class="metrics">
        ${totals.monthlyUse == null ? '' : `<div><dt>月あたりに使った数</dt><dd>${amount.format(totals.monthlyUse)}${unit}</dd></div>`}
        <div><dt>買った金額</dt><dd>${totals.pricedPurchases ? yen(totals.spending) : '記録なし'}</dd></div>
        <div><dt>1${unit}あたりの平均額</dt><dd>${totals.averagePrice == null ? '記録なし' : yen(totals.averagePrice)}</dd></div>
      </dl>
      ${totals.unpricedPurchases ? `<p class="muted">金額が空欄の購入${totals.unpricedPurchases}件は、金額の集計から外れています。</p>` : ''}
      ${totals.registeredPurchases ? `<p class="muted">いつもの値段で記録した購入を${totals.registeredPurchases}件含みます。</p>` : ''}
    </section>${spendingChart(records, range)}`
}

function spendingMix(products, total) {
  if (total <= 0) return ''
  const priced = products.filter(({ totals }) => totals.spending > 0)
  const named = priced.slice(0, priced.length > 5 ? 4 : 5).map(({ product, totals }) => [product.name, totals.spending])
  if (priced.length > 5) {
    named.push(['その他', total - named.reduce((sum, [, value]) => sum + value, 0)])
  }

  let cursor = 0
  const segments = named.map(([label, value], index) => {
    const percent = value / total * 100
    const startAt = cursor
    cursor += percent
    return { label, value, percent, startAt, endAt: index === named.length - 1 ? 100 : cursor, color: index + 1 }
  })
  const stops = segments.map(segment => `var(--mix-${segment.color}) ${segment.startAt}% ${segment.endAt}%`).join(', ')

  return `<section class="panel spending-mix" aria-labelledby="spending-mix-title">
    <h3 id="spending-mix-title">購入額の内訳</h3>
    <p class="muted chart-note">金額を記録した購入の割合です。</p>
    <div class="mix-layout">
      <div class="mix-donut" style="--mix-segments:${stops}" aria-hidden="true"></div>
      <ul class="mix-legend">${segments.map(({ label, value, percent, color }) => `<li>
        <span class="mix-swatch" style="--swatch:var(--mix-${color})" aria-hidden="true"></span>
        <strong>${escape(label)}</strong>
        <span class="mix-value">${yen(value)}<span>${percent < .1 ? '0.1%未満' : `${amount.format(percent)}%`}</span></span>
      </li>`).join('')}</ul>
    </div>
  </section>`
}

function allProductStats(range) {
  const recordsByProduct = new Map()
  for (const row of state.movements) {
    if (!recordsByProduct.has(row.product_id)) recordsByProduct.set(row.product_id, [])
    recordsByProduct.get(row.product_id).push(row)
  }
  const products = state.products.map(product => ({
    product, totals: historySummaryForRange(recordsByProduct.get(product.id) ?? [], range),
  })).filter(({ totals }) => totals.purchase || totals.use)
    .sort((first, second) => second.totals.spending - first.totals.spending)
  if (!products.length) return '<p class="panel">この期間の購入・使用の記録はありません。</p>'
  const household = historySummaryForRange(state.movements, range)
  const max = Math.max(products[0].totals.spending, 1)
  const bought = products.filter(({ totals }) => totals.purchase > 0).length
  const used = products.filter(({ totals }) => totals.use > 0).length
  return `<section class="panel summary-total" aria-labelledby="total-label">
    <h3 id="total-label">全体の集計</h3>
    <dl class="overview-metrics">
      <div class="overview-spending"><dt>家の購入額</dt><dd>${household.pricedPurchases ? yen(household.spending) : '記録なし'}</dd></div>
      <div><dt>買った商品</dt><dd>${amount.format(bought)}種類</dd></div>
      <div><dt>使った商品</dt><dd>${amount.format(used)}種類</dd></div>
    </dl>
    ${household.registeredPurchases ? `<p class="muted">うち、いつもの値段で記録した分は ${yen(household.registeredSpending)}。</p>` : ''}
    ${household.unpricedPurchases ? `<p class="muted">金額が空欄の購入 ${household.unpricedPurchases}件。</p>` : ''}
    </section>
    ${spendingMix(products, household.spending)}
    ${spendingChart(state.movements, range)}
    <h3>商品ごとの記録</h3>
    ${household.spending ? `<p class="muted chart-note">棒の長さで購入額を比べられます。${household.registeredPurchases ? 'しま模様は、いつもの値段で記録した金額です。' : ''}</p>` : ''}
    <ul class="inventory-items summary-list">${products.map(({ product, totals }) => {
      const unit = escape(product.unit)
      return `<li class="panel summary-item"><h4>${escape(product.name)}</h4>
        ${quantityBars(totals, unit)}
        <div class="row spending-total"><span>購入額</span><strong>${totals.pricedPurchases ? yen(totals.spending) : '記録なし'}</strong></div>
        ${totals.spending ? `<div class="chart-track" aria-hidden="true"><span class="bar-paid" style="width:${(totals.spending - totals.registeredSpending) / max * 100}%"></span><span class="bar-registered" style="width:${totals.registeredSpending / max * 100}%"></span></div>` : ''}
        ${totals.registeredPurchases ? `<p class="muted">うち、いつもの値段 ${yen(totals.registeredSpending)}</p>` : ''}
        ${totals.unpricedPurchases ? `<p class="muted">金額が空欄の購入 ${totals.unpricedPurchases}件</p>` : ''}
      </li>`
    }).join('')}</ul>`
}

function historyRecords() {
  const { period = 'all', start = calendarDate(), end = calendarDate(), productId = '', person = '', kind = '' } = state.recordFilters
  const records = mergeRecords(state.movements, state.nameChanges, state.orderEvents)
  const { rows, invalidRange } = filterRecords(records, { productId, person, kind, period, start, end })
  const undone = cancelledRecords()
  const filterCount = [period !== 'all', productId, person, kind].filter(Boolean).length
  const filters = `<details class="record-filters" id="record-filters" ${filterCount ? 'open' : ''}><summary>記録を絞る${filterCount ? ` (${filterCount})` : ''}</summary>
    <div class="filters">
      <label>期間<select id="record-period">${options([['all', 'すべての期間']], period)}${periodOptions(period)}</select></label>
      <label>商品<select id="record-product">${options([['', 'すべての商品'], ...productChoices()], productId)}</select></label>
      <label>記録した人<select id="record-person">${options([['', 'すべての人'], ...recordPeople(records).map(name => [name, name])], person)}</select></label>
      <label>記録の種類<select id="record-kind">${options([['', 'すべての種類'], ...Object.entries(recordKinds)], kind)}</select></label>
      ${period.startsWith('from') || period === 'range' ? `<label>開始日<input id="record-start" type="date" value="${escape(start)}"></label>` : ''}
      ${period === 'range' ? `<label>終了日<input id="record-end" type="date" value="${escape(end)}"></label>` : ''}
    </div>${filterCount ? button('絞り込みを解除', 'clear-record-filters') : ''}</details>`
  if (invalidRange) return `${filters}<p class="panel" role="status">開始日と終了日を確認してください。</p>`
  return `${filters}
    ${rows.length ? `<ul class="activity">${rows.map(record => {
      const at = date.format(new Date(record.created_at))
      if (nameChangeLabel[record.kind]) return `<li class="row"><div class="movement-details">
        <strong class="record-kind">${nameChangeLabel[record.kind]}</strong><dl class="name-change">
        <div><dt>前の名前</dt><dd>${escape(record.old_name)}</dd></div>
        <div><dt>新しい名前</dt><dd>${escape(record.new_name)}</dd></div></dl>
        <span class="muted">${at}　${escape(record.actor_name)}</span></div></li>`
      const item = productById(record.product_id)
      const kindId = recordKind(record)
      const kind = recordKinds[kindId]
      const canOpen = item && undoPreview(record, item.quantity, undone)
      const price = record.purchase_total_yen == null ? '' : `<span>${yen(record.purchase_total_yen)}${record.purchase_price_source === 'registered' ? '（いつもの値段）' : ''}</span>`
      return `<li class="row" id="record-${escape(record.id)}" tabindex="-1"><div class="movement-details"><strong>${escape(item?.name)}</strong>
        <div class="movement-amount">
          ${record.quantity != null ? `<span>${record.quantity}${escape(item?.unit)}</span>` : ''}
          <span class="record-kind" data-kind="${kindId}">${kind}${undone.has(record.id) ? '（取り消し済み）' : ''}</span>
          ${record.store_name ? `<span>${escape(record.store_name)}</span>` : ''}${price}
        </div>
        <span class="muted">${at}　${escape(record.actor_name)}</span></div>
        ${canOpen ? button('記録を取り消す', 'review-undo', record.id, 'danger-outline', `${item.name}の「${kind}」を取り消す。${at}`) : ''}</li>`
    }).join('')}</ul>` : `<p class="panel">${filterCount ? 'この条件に合う記録はありません。' : 'まだ記録がありません。'}</p>`}`
}

function family() {
  return `<div class="page-heading"><h2>設定</h2></div>
    <section class="panel theme-panel">
      <label for="theme-palette">テーマカラー</label>
      <select id="theme-palette">${options(Object.entries(themes), palette)}</select>
      <div class="theme-colors" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
      <p id="theme-status" class="muted preference-status" role="status"></p>
    </section>
    <section class="panel theme-panel">
      <label for="font-choice">文字の種類</label>
      <select id="font-choice">${options(Object.entries(fonts).map(([id, choice]) => [id, choice.label]), font)}</select>
      <p class="font-sample">トイレットペーパー　のこり2パック</p>
      <p id="font-status" class="muted preference-status" role="status"></p>
    </section>
    <h3 class="family-member-heading">家族と端末</h3>
    ${api.isDemo ? '<p class="muted">おためし版では、操作はこのブラウザーにだけ保存されます。</p>' : ''}
    ${state.homes.length > 1 ? `<label>使う世帯<select id="household">${options(state.homes.map(home => [home.id, home.name]), state.home.id)}</select></label>` : ''}
    <div class="family-access">
      <section class="panel family-devices"><h3>自分の端末</h3><p>別のスマホやパソコンでも、同じ名前で使えます。</p>
        <div class="actions">${button('自分の端末を追加', 'device-link', '', 'primary')}${button('使っている端末', 'devices')}</div></section>
      ${state.home.is_admin ? `<section class="panel family-invite"><h3>家族の参加</h3><p>招待された人は、自分の名前で在庫を使えます。</p>
        ${button('家族を招待する', 'invite', '', 'primary')}</section>` : ''}
      <section class="panel family-names"><h3>名前の設定</h3>
        <p>世帯の名前　<strong>${escape(state.home.name)}</strong><br>自分の表示名　<strong>${escape(state.home.display_name)}</strong></p>
        <div class="actions">${state.home.is_admin ? button('世帯の名前を変更', 'rename-household') : ''}
          ${button('自分の表示名を変更', 'rename-display')}</div></section>
    </div>
    <h3 class="family-member-heading">参加している人</h3><ul class="activity">${state.members.map(member => `<li class="row"><span><strong>${escape(member.display_name)}</strong>${member.is_admin ? '（管理者）' : ''}${member.id === state.home.member_id ? '　自分' : ''}</span>${state.home.is_admin && !member.is_admin ? `<div class="actions">
      ${button('端末を追加', 'family-device-link', member.id, 'family-device-button', `${member.display_name}の端末を追加`)}
      ${button('参加を解除', 'revoke', member.id, '', `${member.display_name}の参加を解除`)}
      </div>` : ''}</li>`).join('')}</ul>
    <div class="actions">${button('別の世帯に参加', 'join')}${button('別の世帯を作る', 'create-home')}${button('管理者の復旧', 'recover')}</div>`
}

function modal(title, fields, submit = '保存する', confirmation = false) {
  const submitButton = submit ? `<button class="${confirmation ? 'danger' : 'primary'}" type="submit">${submit}</button>` : ''
  const back = button(confirmation ? '戻る' : '閉じる', 'close')
  dialog.innerHTML = `<form class="form"><h2 id="dialog-title">${escape(title)}</h2>${fields}<p class="muted" id="dialog-help" role="status"></p><div class="actions">${confirmation ? back + submitButton : submitButton + back}</div></form>`
  if (!dialog.open) dialog.showModal()
  return dialog.querySelector('form')
}

function info(title, detail, copyLabel = 'コピーする') {
  dialog.innerHTML = `<h2 id="dialog-title">${escape(title)}</h2>${detail}<div class="actions help">${button(copyLabel, 'copy', '', 'primary')}${button('閉じる', 'close')}</div><p id="dialog-help" role="status"></p>`
  if (!dialog.open) dialog.showModal()
  if (state.busy) setBusy(true)
}

const input = (label, name, attrs = '') => `<label>${label}<input name="${name}" ${attrs}></label>`
const textInput = (label, name, max, value = '', required = false) => input(label, name, `type="text" maxlength="${max}" value="${escape(value)}" ${required ? 'required' : ''}`)
const numberInput = (label, name, min, value = '', required = false) => input(label, name, `type="number" inputmode="numeric" min="${min}" max="999999" step="1" value="${escape(value)}" ${required ? 'required' : ''}`)
const priceInput = (label, name, value = '') => input(label, name, `type="number" inputmode="numeric" min="0" max="999999999" step="1" value="${escape(value)}"`)
const optionalNumber = value => value == null || value === '' ? null : Number(value)
const registeredPrice = value => `<div>${priceInput('いつもの値段（円・空欄でもOK）', 'price', value ?? '')}<p class="muted field-note">「買った」1回分の値段です。</p></div>`
const purchaseSize = (current = 1, unit = '') => `<details class="set-options"><summary>${current > 1 ? `セットで買う・1回で${current}${escape(unit)}増える` : 'セットで買うとき'}</summary>${numberInput('1回買うと増える数', 'pack-size', 1, current, true)}<p class="muted field-note">例　6ロール入りなら「6」。使うときは1つずつ減らせます。</p></details>`

function formAction(form, fn) {
  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (state.busy) return
    const data = new FormData(form)
    try { await fn(data) } catch (error) { failure(error) }
  })
}

function failure(error) {
  let text = reasons[error.message] || '読み込みや保存ができませんでした。通信を確認して、もう一度試してください。'
  if (error.message === 'STOCK_INSUFFICIENT' && error.details) {
    try {
      const detail = JSON.parse(error.details)
      const product = productById(detail.product_id)
      if (product) text = `${product.name}の在庫が足りません。今の残りは${detail.quantity}${product.unit}です。`
    } catch { /* A single-item error can carry the remaining number instead. */ }
  }
  if (dialog.open) dialog.querySelector('#dialog-help').textContent = text
  else show(text, { error: true })
}

async function refresh(force = false) {
  if (!state.home) return
  const version = ++refreshId
  const id = state.home.id
  const { householdName = state.home.name, ...data } = await api.load(id)
  if (version !== refreshId || id !== state.home?.id || (!force && (state.busy || dialog.open))) return
  const member = data.members.find(item => item.id === state.home.member_id)
  if (!member) {
    await setHome()
    show('この世帯への参加が終了しました。', { error: true })
    return
  }
  const homeChanged = householdName !== state.home.name || member.display_name !== state.home.display_name
  if (homeChanged) {
    state.home = { ...state.home, name: householdName, display_name: member.display_name }
    state.homes = state.homes.map(home => home.id === id ? state.home : home)
  }
  if (homeChanged || Object.entries(data).some(([key, value]) => JSON.stringify(state[key]) !== JSON.stringify(value))) {
    Object.assign(state, data)
    draw()
  }
}

async function setHome(id, explicit = false) {
  state.homes = await api.homes(await api.session())
  const selected = id || state.home?.id || (!api.isDemo && localStorage.getItem('shyako-active-home'))
  const home = state.homes.find(item => item.id === selected) || state.homes[0]
  if (home && !api.isDemo) localStorage.setItem('shyako-active-home', home.id)
  if (explicit || home?.id !== state.home?.id) {
    Object.assign(state, { page: 'stock', stockMode: 'active', recordFilters: {}, statsProduct: '', products: [], movements: [], members: [], nameChanges: [], orderEvents: [], pending: null })
    show('')
  }
  state.home = home
  if (home) await refresh(true)
  draw()
}

function setBusy(busy) {
  state.busy = busy
  document.querySelectorAll('[data-action], dialog button[type="submit"]').forEach(element => { element.disabled = busy })
}

async function send(action, formatter) {
  if (state.busy) return
  if (state.pending && state.pending.action !== action) {
    if (dialog.open) dialog.close()
    show('前の操作が保存されたか確認できません。同じ操作をもう一度送ってください。', { error: true, retry: true })
    return
  }
  setBusy(true)
  try {
    const value = await queue.send(action, params => api.rpc(action.name, params))
    state.pending = null
    if (dialog.open) dialog.close()
    const notice = formatter(value)
    show(notice.text, notice)
    try {
      await refresh(true)
      if (notice.focusId) document.getElementById(notice.focusId)?.focus({ preventScroll: true })
    } catch { show(`${notice.text}　一覧を更新できませんでした。`, notice) }
  } catch (error) {
    if (error instanceof TypeError) {
      state.pending = { action, formatter }
      if (dialog.open) dialog.close()
      show('保存されたか確認できません。同じ操作をもう一度送ってください。', { error: true, retry: true })
    } else {
      state.pending = null
      failure(error)
      await refresh(true).catch(() => {})
    }
  } finally { setBusy(false) }
}

function record(product, kind, quantity = 1, total = null, quick = false) {
  const fields = { p_product_id: product.id, p_quantity: quantity }
  const action = quick && kind === 'purchase' ? queue.prepare('record_quick_purchase', { p_product_id: product.id })
    : kind === 'purchase' ? queue.prepare('record_purchase', { ...fields, p_total_yen: total })
      : queue.prepare('adjust_stock', { ...fields, p_kind: kind })
  return send(action, value => ({
    text: `${product.name}を${value.quantity_added ?? quantity}${product.unit}${kind === 'use' ? '使いました' : '追加しました'}。のこり${value.quantity}${product.unit}。${isLow({ ...product, quantity: value.quantity }) ? ' そろそろ買い足し。' : ''}`,
  }))
}

function reviewUndo(id) {
  const record = state.movements.find(item => item.id === id)
  const product = record && productById(record.product_id)
  const preview = product && undoPreview(record, product.quantity, cancelledRecords())
  if (!preview) return
  const unit = escape(product.unit)
  const price = record.purchase_total_yen == null ? '' : `　${yen(record.purchase_total_yen)}`
  const impact = preview.blocked
    ? `<p class="undo-warning">${preview.after < 0 ? 'この購入を取り消すには、今の在庫が足りません。' : '取り消すと、登録できる在庫の上限を超えます。'}</p><p>今の在庫は${preview.before}${unit}です。</p>`
    : `<p>のこりが <strong>${preview.before}${unit} から ${preview.after}${unit}</strong> になります。</p>`
  const form = modal('この記録を取り消しますか？', `<div class="undo-record"><strong>${escape(product.name)}</strong><br>${recordKinds[recordKind(record)]}　${record.quantity}${unit}${price}<br><span class="muted">${date.format(new Date(record.created_at))}　${escape(record.actor_name)}</span></div>${impact}`, preview.blocked ? null : '取り消しを確定', true)
  form.querySelector('[data-action="close"]').focus()
  if (!preview.blocked) formAction(form, () => send(queue.prepare('undo_stock', { p_movement_id: id }), value => ({
    text: `${product.name}の記録を取り消しました。のこり${value.quantity}${product.unit}。`,
    focusId: `record-${id}`,
  })))
}

function addProduct() {
  const form = modal('商品を追加', `<fieldset class="photo-tools"><legend>写真で商品名を入れる</legend>
      <div class="actions photo-actions"><button type="button" class="primary photo-open">カメラを開く</button><button type="button" class="photo-file">写真ファイルを選ぶ</button></div>
      <input type="file" name="photo" accept="image/*" hidden>
      <div class="photo-preview" hidden><video class="package-video" muted playsinline aria-label="商品写真のプレビュー"></video>
      <div class="actions"><button type="button" class="primary photo-capture" disabled>写真を撮る</button><button type="button" class="photo-close">カメラを閉じる</button></div></div>
      <p class="muted photo-camera-status" role="status"></p>
      <p class="muted photo-status" role="status"></p><div class="photo-options"></div>
      <p class="muted photo-match" role="status"></p>
      ${aiEndpoint && !api.isDemo ? '<button type="button" class="photo-ai" hidden>AIで調べる</button><p class="muted photo-note" hidden>このボタンを押すと、商品写真をCloudflareに送ります。</p><p class="muted photo-ai-status" role="status"></p>' : ''}
    </fieldset>
    ${textInput('商品名', 'name', 100, '', true)}
    <div class="grid">${textInput('数え方（例　箱、袋、個）', 'unit', 20, '', true)}${numberInput('いま家にある数', 'quantity', 0, 0, true)}</div>
    ${registeredPrice()}${purchaseSize()}
    <div class="grid">${numberInput('買い足しを知らせる残りの数', 'threshold', 0)}${textInput('いつもの購入先', 'store', 80)}</div>
    ${textInput('バーコード番号（空欄でも登録できます）', 'barcode', 80)}
    <div class="actions">${button('バーコードを読む', 'scan')}</div><video class="barcode-video" muted playsinline hidden></video>`, '登録する')
  enablePhoto(form)
  function inspectBarcode() {
    const barcode = form.elements.barcode.value.trim()
    const match = barcode && state.products.find(product => product.barcode === barcode)
    form.elements.barcode.setCustomValidity(match ? 'この商品はすでに登録されています。' : '')
    form.querySelector('#dialog-help').textContent = match ? match.archived_at
      ? `「${match.name}」はアーカイブにあります。${archiveHint}`
      : `登録済みの商品です。${match.name}（のこり${match.quantity}${match.unit}）` : ''
  }
  form.elements.barcode.addEventListener('input', inspectBarcode)
  formAction(form, data => send(queue.prepare('create_product_with_price', {
    p_household_id: state.home.id, p_name: data.get('name').trim(), p_unit: data.get('unit').trim(),
    p_barcode: data.get('barcode').trim() || null, p_quantity: Number(data.get('quantity')),
    p_threshold: optionalNumber(data.get('threshold')), p_default_store: data.get('store').trim() || null,
    p_default_unit_price_yen: optionalNumber(data.get('price')),
    p_units_per_purchase: Number(data.get('pack-size')),
  }), () => ({ text: `${data.get('name')}を登録しました。` })))
}

function enablePhoto(form) {
  const input = form.elements.photo
  const status = form.querySelector('.photo-status')
  const choices = form.querySelector('.photo-options')
  const ai = form.querySelector('.photo-ai')
  const note = form.querySelector('.photo-note')
  const aiStatus = form.querySelector('.photo-ai-status')
  const matchStatus = form.querySelector('.photo-match')
  const preview = form.querySelector('.photo-preview')
  const open = form.querySelector('.photo-open')
  const capture = form.querySelector('.photo-capture')
  const cameraStatus = form.querySelector('.photo-camera-status')
  const camera = createPhotoCamera(form.querySelector('.package-video'))
  let cameraGeneration = 0
  let photo
  let generation = 0
  let lastPhotoName
  let lastPhotoUnit

  function chooseName(name, unit) {
    form.elements.name.value = name
    lastPhotoName = name
    if (unit && (!form.elements.unit.value.trim() || form.elements.unit.value === lastPhotoUnit)) {
      form.elements.unit.value = unit
      lastPhotoUnit = unit
    }
    checkMatch()
  }

  function checkMatch() {
    const normalize = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
    const name = normalize(form.elements.name.value)
    const match = name && state.products.find(product => normalize(product.name) === name)
    matchStatus.textContent = match ? match.archived_at
      ? `「${match.name}」はアーカイブにあります。${archiveHint}`
      : `「${match.name}」は登録済みです。のこり${match.quantity}${match.unit}。` : ''
  }
  form.elements.name.addEventListener('input', checkMatch)

  function addChoice(name, unit, label = name) {
    const choice = document.createElement('button')
    choice.type = 'button'
    choice.textContent = label
    choice.addEventListener('click', () => chooseName(name, unit))
    choices.append(choice)
  }

  function closeCamera() {
    cameraGeneration++
    camera.stop()
    preview.hidden = true
    open.hidden = false
    capture.disabled = true
    cameraStatus.textContent = ''
  }
  stopPhotoCamera = closeCamera
  open.addEventListener('click', async () => {
    if (state.busy || !preview.hidden) return
    stopBarcode()
    const attempt = ++cameraGeneration
    preview.hidden = false
    open.hidden = true
    const close = form.querySelector('.photo-close')
    close.focus()
    cameraStatus.textContent = 'カメラを開いています。'
    try {
      if (await camera.start() && attempt === cameraGeneration) {
        capture.disabled = false
        cameraStatus.textContent = '商品の表が映ったら「写真を撮る」を押してください。'
      }
    } catch {
      if (attempt !== cameraGeneration) return
      closeCamera()
      open.focus()
      cameraStatus.textContent = 'カメラを開けませんでした。カメラの許可を確認するか、写真ファイルを選んでください。'
    }
  })
  form.querySelector('.photo-close').addEventListener('click', () => { closeCamera(); open.focus() })
  form.querySelector('.photo-file').addEventListener('click', () => {
    if (state.busy) return
    closeCamera()
    stopBarcode()
    input.click()
  })
  capture.addEventListener('click', async () => {
    if (state.busy || preview.hidden) return
    const attempt = cameraGeneration
    capture.disabled = true
    try {
      const jpeg = await camera.capture()
      if (attempt !== cameraGeneration || !dialog.open) return
      closeCamera()
      open.focus()
      input.value = ''
      await readPhoto(jpeg, true)
    } catch (error) {
      if (attempt !== cameraGeneration) return
      capture.disabled = false
      cameraStatus.textContent = error.message === 'PHOTO_NOT_READY'
        ? 'まだ映像の準備中です。少し待って、もう一度撮ってください。'
        : '写真を撮れませんでした。もう一度お試しください。'
    }
  })
  input.addEventListener('change', () => { if (input.files[0]) readPhoto(input.files[0]) })

  async function readPhoto(file, encoded = false) {
    const task = ++generation
    const current = () => form.isConnected && dialog.open && generation === task
    photo = null
    choices.replaceChildren()
    if (form.elements.name.value === lastPhotoName) form.elements.name.value = ''
    if (form.elements.unit.value === lastPhotoUnit) form.elements.unit.value = ''
    lastPhotoName = lastPhotoUnit = undefined
    checkMatch()
    if (ai) { ai.hidden = true; note.hidden = true; aiStatus.textContent = '' }
    status.textContent = '写真の文字を読んでいます。初回は少し時間がかかります。'
    try {
      const jpeg = encoded ? file : await packagePhoto(file)
      if (!current()) return
      photo = jpeg
      if (ai) { ai.hidden = false; ai.disabled = false; note.hidden = false }
      const lines = await readPackagePhoto(jpeg)
      if (!current()) return
      if (!lines.length) {
        status.textContent = '文字がよく読めませんでした。商品名を手で入れることもできます。'
        return
      }
      status.textContent = '写真から読めた文字です。商品名に使う文字を選ぶか、入力欄で直してください。'
      if (!form.elements.name.value.trim()) {
        const firstName = lines.find(line => !/^\p{N}+(?:[.,]\p{N}+)?\s*(?:mL|L|g|kg|個|枚|袋|箱|本)$/iu.test(line))
        if (firstName) chooseName(firstName)
      }
      lines.forEach(line => addChoice(line))
    } catch (error) {
      if (current()) status.textContent = error.message === 'PHOTO_SIZE'
        ? '写真が大きすぎます。撮り直すか、商品名を手で入れてください。'
        : '写真の文字を読めませんでした。撮り直すか、商品名を手で入れてください。'
    }
  }

  ai?.addEventListener('click', async () => {
    if (!photo || state.busy) return
    const task = generation
    const current = () => form.isConnected && dialog.open && generation === task
    ai.disabled = true
    aiStatus.textContent = 'AIで商品を調べています。'
    try {
      const session = await api.session()
      if (!current()) return
      if (!session) throw new Error('PHOTO_UNAVAILABLE')
      const candidate = await requestPhotoSuggestion(aiEndpoint, photo, session.access_token, state.home.id)
      if (!current()) return
      aiStatus.textContent = 'AIの候補です。商品と合っていれば選んでください。'
      addChoice(candidate.name, candidate.unit, `AIの候補　${candidate.name}`)
    } catch (error) {
      if (current()) aiStatus.textContent = error.message === 'PHOTO_LIMIT'
        ? 'AIの利用上限に達しました。写真から読んだ文字や、手入力で登録できます。'
        : 'AIで商品を確認できませんでした。写真から読んだ文字や、手入力で登録できます。'
    } finally { if (current()) ai.disabled = false }
  })
}

function stopBarcode() {
  const scan = scanner
  if (!scan) return
  scanner = null
  scan.controls?.stop()
  scan.video.srcObject?.getTracks().forEach(track => track.stop())
  scan.video.srcObject = null
  scan.video.hidden = true
  scan.control.disabled = false
}

async function scanBarcode() {
  const form = dialog.querySelector('form')
  const video = form.querySelector('.barcode-video')
  const control = form.querySelector('[data-action="scan"]')
  if (scanner) return
  if (!navigator.mediaDevices?.getUserMedia) {
    form.querySelector('#dialog-help').textContent = 'カメラを使えません。バーコード番号を手入力できます。'
    return
  }
  stopPhotoCamera?.()
  const scan = { controls: null, video, control }
  scanner = scan
  control.disabled = true
  video.hidden = false
  form.querySelector('#dialog-help').textContent = 'カメラにバーコードを向けてください。'
  try {
    const { BrowserMultiFormatOneDReader } = await import('@zxing/browser')
    if (scanner !== scan) return
    scan.controls = await new BrowserMultiFormatOneDReader().decodeFromConstraints({ audio: false, video: { facingMode: { ideal: 'environment' } } }, video, (result, _error, controls) => {
      if (scanner !== scan || !result) return
      controls.stop()
      scanner = null
      control.disabled = false
      video.hidden = true
      form.elements.barcode.value = result.getText()
      form.elements.barcode.dispatchEvent(new Event('input'))
      const help = form.querySelector('#dialog-help')
      if (!help.textContent) help.textContent = 'バーコードを読み取りました。'
    })
    if (scanner !== scan) scan.controls.stop()
  } catch {
    if (scanner !== scan) return
    scanner = null
    video.hidden = true
    control.disabled = false
    form.querySelector('#dialog-help').textContent = 'カメラを開けませんでした。許可を確認するか、番号を手入力してください。'
  }
}

function changeOrder(product, ordered) {
  return simple('set_product_order', { p_product_id: product.id, p_ordered: ordered, p_order_id: product.order_id ?? null }, async () => {
    show(ordered ? `${product.name}を注文済みにしました。` : `${product.name}の注文済みを取り消しました。`)
    await refresh(true)
  })
}

function finishOrder(product) {
  const action = queue.prepare('record_order_delivery', { p_product_id: product.id, p_order_id: product.order_id })
  return send(action, result => ({
    text: `${product.name}が届きました。${result.quantity_added}${product.unit}追加しました。`,
  }))
}

function recordDelivery(product) {
  const form = modal(`${product.name}の購入`, `${numberInput(`届いた数（${escape(product.unit)}）`, 'quantity', 1, 1, true)}${priceInput('払った合計（円・空欄でもOK）', 'total')}<p class="muted price-preview" aria-live="polite"></p>`)
  function previewPrice() {
    const total = form.elements.total.value
    const quantity = Number(form.elements.quantity.value)
    form.querySelector('.price-preview').textContent = total !== '' && quantity > 0 && form.elements.total.validity.valid
      ? `1${product.unit}あたり ${yen(Number(total) / quantity)}` : ''
  }
  form.addEventListener('input', previewPrice)
  formAction(form, data => record(product, 'purchase', Number(data.get('quantity')), optionalNumber(data.get('total'))))
}

function recordTogether() {
  const form = modal('まとめて記録', `<label>何を記録しますか<select name="kind">${options([['purchase', '買った'], ['use', '使った']], 'purchase')}</select></label>
    <p class="muted">記録する商品を選んで、数を入れます。</p>
    <ul class="batch-list">${activeProducts().map(product => `<li data-batch-product="${escape(product.id)}">
      <label class="batch-select"><input type="checkbox" name="selected" value="${escape(product.id)}"><span><strong>${escape(product.name)}</strong><span class="muted batch-remaining">のこり ${product.quantity}${escape(product.unit)}</span></span></label>
      <label class="batch-quantity" hidden><span class="batch-quantity-label"></span><input type="number" name="count-${escape(product.id)}" min="1" max="999999" step="1" inputmode="numeric" value="1" disabled required></label>
      <p class="muted batch-effect" hidden></p>
    </li>`).join('')}</ul>`, 'まとめて記録する')
  const mode = form.elements.kind
  const rows = [...form.querySelectorAll('[data-batch-product]')]
  function updateRows() {
    form.querySelector('[type="submit"]').textContent = mode.value === 'purchase' ? '買った分を記録する' : '使った分を記録する'
    for (const row of rows) {
      const selected = row.querySelector('input[type="checkbox"]').checked
      const number = row.querySelector('input[type="number"]')
      const product = productById(row.dataset.batchProduct)
      const inPacks = mode.value === 'purchase' && unitsPerPurchase(product) > 1
      number.disabled = !selected
      row.querySelector('.batch-quantity').hidden = !selected
      row.querySelector('.batch-quantity-label').textContent = `数（${inPacks ? 'セット' : product.unit}）`
      number.setAttribute('aria-label', `${product.name}の数（${inPacks ? 'セット' : product.unit}）`)
      const effect = row.querySelector('.batch-effect')
      effect.hidden = !selected || !inPacks || !number.validity.valid
      effect.textContent = effect.hidden ? '' : `${Number(number.value) * unitsPerPurchase(product)}${product.unit} 増えます。`
    }
  }
  form.addEventListener('input', updateRows)
  updateRows()
  formAction(form, data => {
    const kind = data.get('kind')
    const lines = data.getAll('selected').map(id => ({ product_id: id, quantity: Number(data.get(`count-${id}`)) }))
    const help = form.querySelector('#dialog-help')
    if (!lines.length) { help.textContent = '記録する商品を選んでください。'; return }
    const shortage = kind === 'use' && lines.find(line => line.quantity > productById(line.product_id).quantity)
    if (shortage) {
      const product = productById(shortage.product_id)
      help.textContent = `${product.name}の在庫が足りません。今の残りは${product.quantity}${product.unit}です。`
      return
    }
    return send(queue.prepare('record_stock_batch', { p_household_id: state.home.id, p_kind: kind, p_lines: lines }), value => ({
      text: `${value.count}種類の${kind === 'purchase' ? '購入' : '使用'}をまとめて記録しました。`,
    }))
  })
}

function purchaseSettings(product, thisTrip = false) {
  const fields = thisTrip ? `<p>今の購入先は「${escape(storeName(product))}」です。</p><label>今回の購入先<select name="mode">${options([['default', 'いつもの購入先'], ['custom', '今回だけ別の店'], ['undecided', 'まだ決めていない']], product.trip_store === '' ? 'undecided' : product.trip_store ? 'custom' : 'default')}</select></label>${textInput('今回だけの店の名前', 'store', 80, product.trip_store || '')}` : `${registeredPrice(product.default_unit_price_yen)}${purchaseSize(unitsPerPurchase(product), product.unit)}${numberInput('買い足しを知らせる残りの数', 'threshold', 0, product.threshold ?? '')}${textInput('いつもの購入先', 'store', 80, product.default_store || '')}`
  const form = modal(thisTrip ? '購入先を選ぶ' : `${product.name}の設定`, fields)
  if (!thisTrip) form.insertAdjacentHTML('beforeend', `<div>${button('アーカイブする', 'archive-product', product.id, 'danger-outline')}</div>`)
  formAction(form, async data => {
    const store = data.get('store').trim()
    const mode = data.get('mode')
    if (mode === 'custom' && !store) {
      dialog.querySelector('#dialog-help').textContent = '店の名前を入れてください。'
      return
    }
    await simple(thisTrip ? 'set_trip_store' : 'update_product_settings_with_price', {
      p_product_id: product.id,
      ...(thisTrip ? { p_store: mode === 'custom' ? store : mode === 'undecided' ? '' : null } : {
        p_default_store: store || null, p_threshold: optionalNumber(data.get('threshold')),
        p_default_unit_price_yen: optionalNumber(data.get('price')), p_units_per_purchase: Number(data.get('pack-size')),
      }),
    }, async () => {
      dialog.close()
      show(thisTrip ? '今回の購入先を保存しました。' : '設定を保存しました。')
      await refresh(true)
    })
  })
}

function archiveProduct(product, archive) {
  const text = archive ? '在庫一覧と買い足し一覧から外します。在庫の数とこれまでの記録は残ります。' : 'この商品を在庫一覧に戻します。'
  const form = modal(archive ? 'この商品をアーカイブしますか？' : '在庫一覧に戻しますか？', `<p><strong>${escape(product.name)}</strong></p><p>${text}</p>`, archive ? 'アーカイブを確定' : '在庫一覧に戻す', archive)
  form.querySelector('[data-action="close"]').focus()
  formAction(form, () => simple('set_product_archived', { p_product_id: product.id, p_archived: archive }, async () => {
    dialog.close()
    show(`${product.name}を${archive ? 'アーカイブしました。' : '在庫一覧に戻しました。'}`)
    await refresh(true)
  }))
}

async function simple(name, params, after, createSession = false) {
  if (state.busy) return
  setBusy(true)
  try {
    if (createSession) await api.session(true)
    await after(await api.rpc(name, params))
  } catch (error) { failure(error) } finally { setBusy(false) }
}

function changeHome(action) {
  const flow = {
    'create-home': ['わが家の在庫を作る', textInput('世帯の名前', 'home', 80, '', true), '作る', 'create_household'],
    join: ['家族に参加する', state.invite ? '' : textInput('招待コード', 'invite', 200, '', true), '参加する', 'join_household'],
    recover: ['管理者の復旧', textInput('復旧コード', 'recovery', 200, '', true), '復旧する', 'recover_household'],
  }[action]
  const [title, field, submit, rpc] = flow
  const form = modal(title, `${field}${action === 'recover' ? '' : textInput('表示名', 'display', 60, '', true)}`, submit)
  formAction(form, data => {
    const display = { p_display_name: data.get('display')?.trim() }
    const params = action === 'create-home' ? { p_name: data.get('home').trim(), ...display }
      : action === 'join' ? { p_invite_code: state.invite || data.get('invite').trim(), ...display }
        : { p_recovery_code: data.get('recovery').trim() }
    if (api.isDemo) {
      modal(title, '<p>この操作は通常版で使えます。おためし版の世帯はこのまま使えます。</p>', '')
      return
    }
    return simple(rpc, params, async result => {
      if (action === 'join' && state.invite) {
        state.invite = ''
        window.history.replaceState(null, '', location.pathname + location.search)
      }
      dialog.close()
      if (result.recovery_code) info('復旧コードを保存する', `<p>管理者のスマホが使えなくなったときに必要です。このスマホの外にも控えてください。</p><p><code>${escape(result.recovery_code)}</code></p>`)
      await setHome(result.household_id, true)
      show(action === 'join' ? '家族の在庫に参加しました。' : 'わが家の在庫を開きました。')
    }, true)
  })
}

async function showAccessLink(type, code, { displayName, sample = false } = {}) {
  const own = type === 'device'
  const url = sample ? new URL(`?demo=1&palette=${palette}`, location.href).href : makeAccessLink(location.href, type, code)
  let qr = ''
  try {
    const { default: QRCode } = await import('qrcode')
    const image = await QRCode.toDataURL(url, { width: 224, margin: 4, color: { light: '#fdfbf6', dark: '#20333b' } })
    qr = `<img class="access-qr" width="224" height="224" src="${escape(image)}" alt="${own ? '追加する端末で読むQRコード' : '家族が読むQRコード'}">`
  } catch {
    // The link can still be copied if the QR code cannot be generated.
  }
  const target = own ? '追加する端末' : '招待する家族'
  const how = qr ? `${target}のカメラでQRコードを読むか、リンクを開いてください。` : `${target}でリンクを開いてください。`
  const title = displayName ? '家族の端末を追加' : (own ? '自分の端末を追加' : '家族を招待する')
  const targetName = displayName ? `<p>追加する人　<strong>${escape(displayName)}</strong></p>` : ''
  info(title, `${targetName}<p>${how}</p><p><strong>${sample ? '見本です。リンクを開くと、おためしページが開きます。' : `${own ? '10分以内' : '7日以内'}に1回使えます。`}</strong></p>${qr}
    <details><summary>リンクを表示</summary><p><code>${escape(url)}</code></p></details>
    ${own || sample ? '' : `<details><summary>招待コードを表示</summary><p><code>${escape(code)}</code></p></details>`}`, 'リンクをコピー')
}

function invite() {
  if (api.isDemo) return showAccessLink('invite', '', { sample: true })
  return simple('create_invite', { p_household_id: state.home.id }, result => showAccessLink('invite', result.invite_code))
}

function deviceLink() {
  if (api.isDemo) return showAccessLink('device', '', { sample: true })
  return simple('create_device_link', { p_household_id: state.home.id }, result => showAccessLink('device', result.device_code))
}

function familyDeviceLink(id) {
  const member = state.members.find(item => item.id === id && !item.is_admin)
  if (!member || !state.home.is_admin) return

  const form = modal('家族の端末を追加', `<p>追加する人　<strong>${escape(member.display_name)}</strong></p><p>この人のスマホやパソコンで、今までと同じ名前で使えるようにします。</p>`, 'QRコードを表示')
  form.querySelector('[data-action="close"]').focus()
  formAction(form, () => {
    if (api.isDemo) return showAccessLink('device', '', { displayName: member.display_name, sample: true })
    return simple('create_family_device_link', { p_household_id: state.home.id, p_member_id: member.id },
      result => showAccessLink('device', result.device_code, { displayName: result.display_name }))
  })
}

function joinDevice() {
  const form = modal('この端末を追加しますか？', '<p>今までと同じ名前で、家の在庫や記録を使えます。</p><p>自分の端末で開いていることを確認してください。</p>', 'この端末を追加する')
  form.querySelector('[data-action="close"]').focus()
  formAction(form, () => simple('join_device', { p_device_code: state.deviceCode }, async result => {
    state.deviceCode = ''
    window.history.replaceState(null, '', location.pathname + location.search)
    dialog.close()
    await setHome(result.household_id, true)
    show('この端末を追加しました。')
  }, true))
}

function showDevices(devices) {
  const list = devices.map(device => `<li class="row"><div><strong>${device.is_current ? '今使っている端末' : '別の端末'}</strong>
    <div class="muted">追加　${date.format(new Date(device.created_at))}</div></div>
    ${device.is_current ? '' : button('この端末を外す', 'revoke-device', device.id, 'danger-outline', `${date.format(new Date(device.created_at))}に追加した端末を外す`)}</li>`).join('')
  modal('使っている端末', `<ul class="activity">${list}</ul>`, '')
}

function devices() {
  return simple('list_my_devices', { p_household_id: state.home.id }, showDevices)
}

function rename(household) {
  const label = household ? '世帯の名前' : '自分の表示名'
  const current = household ? state.home.name : state.home.display_name
  const param = household ? 'p_name' : 'p_display_name'
  const rpc = household ? 'rename_household' : 'rename_my_display_name'
  const form = modal(`${label}を変更`, textInput(label, 'name', household ? 80 : 60, current, true))
  formAction(form, data => simple(rpc, { p_household_id: state.home.id, [param]: data.get('name').trim() }, async () => {
    dialog.close()
    await setHome()
    show(`${label}を保存しました。`)
  }))
}

function revokeDevice(id) {
  const form = modal('別の端末を外しますか？', '<p>外した端末では、この家の在庫が開けなくなります。</p>', '端末を外す', true)
  form.querySelector('[data-action="close"]').focus()
  formAction(form, () => simple('revoke_my_device', { p_household_id: state.home.id, p_device_id: id }, async () => {
    dialog.close()
    show('端末を外しました。')
  }))
}

function revoke(id) {
  const member = state.members.find(item => item.id === id)
  const form = modal('参加を解除する', `<p>${escape(member.display_name)}の参加を解除します。これまでの履歴は残ります。</p>`, '参加を解除する')
  formAction(form, () => simple('revoke_member', { p_member_id: id }, async () => {
    dialog.close()
    show('参加を解除しました。')
    await refresh(true)
  }))
}

dialog.addEventListener('cancel', event => { if (state.busy) event.preventDefault() })
dialog.addEventListener('close', () => { stopPhotoCamera?.(); stopPhotoCamera = null; stopBarcode() })
window.addEventListener('pagehide', () => { stopPhotoCamera?.(); stopBarcode() })

app.addEventListener('click', async event => {
  const target = event.target.closest('[data-action]')
  if (!target || state.busy) return
  const { action, id } = target.dataset
  const product = productById(id)
  try {
    if (action === 'page') {
      if (id === 'history' && state.page !== id) state.historyMode = 'records'
      if (id === 'stock') state.stockMode = 'active'
      state.page = id
      draw()
      await refresh()
    }
    if (action === 'add') addProduct()
    if (action === 'scan') await scanBarcode()
    if (action === 'close') dialog.close()
    if (action === 'purchase' || action === 'use') {
      const at = performance.now()
      if (lastQuickAction?.id === id && lastQuickAction.action === action && at - lastQuickAction.at < 500) return
      lastQuickAction = { at, id, action }
      await record(product, action, 1, null, true)
    }
    if (action === 'batch-all') recordTogether()
    if (action === 'arrived') recordDelivery(product)
    if (action === 'mark-order' || action === 'cancel-order') await changeOrder(product, action === 'mark-order')
    if (action === 'finish-order') await finishOrder(product)
    if (action === 'store' || action === 'settings') purchaseSettings(product, action === 'store')
    if (action === 'archive-product' || action === 'restore-product') archiveProduct(product, action === 'archive-product')
    if (action === 'stock-mode') {
      state.stockMode = id
      draw()
      const heading = stockHeading.querySelector('h2')
      heading.tabIndex = -1
      heading.focus()
    }
    if (action === 'history-mode') { state.historyMode = id; draw() }
    if (action === 'clear-record-filters') {
      state.recordFilters = {}
      draw()
      screen.querySelector('#record-filters summary').focus()
    }
    if (action === 'review-undo') reviewUndo(id)
    if (action === 'retry' && state.pending) await send(state.pending.action, state.pending.formatter)
    if (['create-home', 'join', 'recover'].includes(action)) changeHome(action)
    if (action === 'invite') await invite()
    if (action === 'device-link') await deviceLink()
    if (action === 'family-device-link') familyDeviceLink(id)
    if (action === 'join-device') joinDevice()
    if (action === 'devices') await devices()
    if (action === 'revoke-device') revokeDevice(id)
    if (action === 'rename-household' || action === 'rename-display') rename(action === 'rename-household')
    if (action === 'revoke') revoke(id)
    if (action === 'copy') {
      const code = dialog.querySelector('code')
      try {
        await navigator.clipboard.writeText(code.textContent)
        dialog.querySelector('#dialog-help').textContent = 'コピーしました。'
      } catch {
        const details = code.closest('details')
        if (details) details.open = true
        const range = document.createRange()
        range.selectNodeContents(code)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        dialog.querySelector('#dialog-help').textContent = '選んだ文字をコピーしてください。'
      }
    }
  } catch (error) { failure(error) }
})

app.addEventListener('change', async event => {
  const { id, value } = event.target
  if (id === 'theme-palette' && isTheme(value)) {
    palette = value
    applyTheme(palette)
    localStorage.setItem(themeKey, palette)
    if (paletteParam || api.isDemo) {
      const url = new URL(location.href)
      url.searchParams.set('palette', palette)
      window.history.replaceState(null, '', url)
    }
    document.querySelector('#theme-status').textContent = `「${themes[palette]}」に変えました。`
  }
  if (id === 'font-choice' && isFont(value)) {
    const status = document.querySelector('#font-status')
    status.textContent = '文字を読み込んでいます。'
    try {
      if (await applyFont(value)) {
        localStorage.setItem(fontKey, value)
        const select = document.querySelector('#font-choice')
        if (select) select.value = value
        status.textContent = '文字の種類を変えました。'
      }
    } catch {
      if (event.target.value === value) {
        status.textContent = '文字を読み込めませんでした。もう一度試してください。'
        event.target.value = font
      }
    }
  }
  if (id === 'household') await setHome(value, true).catch(failure)
  if (id === 'stats-product') { state.statsProduct = value; draw(); document.getElementById(id)?.focus() }
  const recordField = { 'record-period': 'period', 'record-product': 'productId', 'record-person': 'person', 'record-kind': 'kind', 'record-start': 'start', 'record-end': 'end' }[id]
  if (recordField) { state.recordFilters[recordField] = value; draw(); document.getElementById(id)?.focus() }
  const rangeField = { 'stats-period': 'statsPeriod', 'stats-start': 'statsStart', 'stats-end': 'statsEnd' }[id]
  if (rangeField) { state[rangeField] = value; draw(); document.getElementById(id)?.focus() }
})

function update() {
  if (!document.hidden && !state.busy && !dialog.open) refresh().catch(() => {})
}

function openAccessLink() {
  const link = !api.isDemo && readAccessLink(location.href)
  if (!link) return
  state.invite = link.type === 'invite' ? link.code : ''
  state.deviceCode = link.type === 'device' ? link.code : ''
  draw()
  if (state.deviceCode) joinDevice()
  else changeHome('join')
}

draw()
if (api) {
  setHome().then(() => {
    openAccessLink()
    window.addEventListener('hashchange', openAccessLink)
  }).catch(failure)
  document.addEventListener('visibilitychange', update)
  window.addEventListener('online', update)
  setInterval(update, 12000)
}
