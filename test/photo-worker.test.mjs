import assert from 'node:assert/strict'
import test from 'node:test'
import { createPhotoWorker } from '../worker/photo-ai.js'

const appOrigin = 'https://example.github.io'
const household = 'dc59eddf-8d2d-4df9-ad41-2f21198fe818'
const member = 'ca0329fc-19fd-4db5-8b6b-60e3345ddd00'
const sampleJpeg = Uint8Array.of(
  0xff, 0xd8, // SOI
  0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, // SOF: 1x1
  0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, // SOS and sample bytes
  0xff, 0xd9, // EOI
)

function request(body = sampleJpeg, overrides = {}) {
  return new Request('https://photo.example.workers.dev/recognize', {
    method: 'POST', body,
    headers: {
      origin: appOrigin,
      authorization: 'Bearer user-jwt',
      'x-household-id': household,
      'content-type': 'image/jpeg',
      ...overrides,
    },
  })
}

function setup({ authorized = true, allowed = true, membershipStatus = 200, userId = member, limit = true, aiRun } = {}) {
  const authCalls = []
  const modelCalls = []
  const worker = createPhotoWorker(async (url, options) => {
    const requestUrl = new URL(url)
    authCalls.push(requestUrl)
    assert.equal(options.headers.authorization, 'Bearer user-jwt')
    assert.equal(options.headers.apikey, 'sb_publishable_example')
    if (requestUrl.pathname === '/auth/v1/user') {
      assert.equal(options.method ?? 'GET', 'GET')
      return authorized ? Response.json({ id: userId }) : new Response(null, { status: 401 })
    }
    assert.equal(requestUrl.pathname, '/rest/v1/rpc/is_inventory_member')
    assert.equal(requestUrl.search, '')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['content-type'], 'application/json')
    assert.deepEqual(JSON.parse(options.body), { p_household_id: household })
    return Response.json(allowed, { status: membershipStatus })
  })
  const env = {
    APP_ORIGIN: appOrigin,
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_example',
    PHOTO_LIMIT: { async limit({ key }) {
      assert.equal(key, userId)
      return { success: limit }
    } },
    AI: { async run(...args) {
      modelCalls.push(args)
      if (aiRun) return aiRun()
      return { choices: [{ message: { content: '{"name":"浴室用洗剤 詰め替え 330mL","unit":"袋"}' } }] }
    } },
  }
  return { worker, env, authCalls, modelCalls }
}

test('許可された公開元の事前リクエストに応答する', async () => {
  const { worker, env, authCalls } = setup()
  const response = await worker.fetch(new Request('https://photo.example.workers.dev/recognize', {
    method: 'OPTIONS', headers: { origin: appOrigin },
  }), env)
  assert.equal(response.status, 204)
  assert.equal(response.headers.get('access-control-allow-origin'), appOrigin)
  assert.match(response.headers.get('access-control-allow-headers'), /x-household-id/i)
  assert.equal(authCalls.length, 0)
})

test('許可した公開元とアクティブな世帯メンバーの写真だけをAIへ渡す', async () => {
  const { worker, env, authCalls, modelCalls } = setup()
  const response = await worker.fetch(request(), env)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { name: '浴室用洗剤 詰め替え 330mL', unit: '袋' })
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(authCalls.length, 2)
  assert.equal(modelCalls.length, 1)
  const [model, input] = modelCalls[0]
  assert.equal(model, '@cf/google/gemma-4-26b-a4b-it')
  assert.equal(input.store, false)
  assert.deepEqual(input.chat_template_kwargs, { enable_thinking: false })
  assert.equal(Object.hasOwn(input, 'response_format'), false)
  assert.match(input.messages[1].content[1].image_url.url, /^data:image\/jpeg;base64,/)
  assert.doesNotMatch(JSON.stringify(input), /user-jwt|dc59eddf/)
})

test('連携端末の本人確認には端末固有のユーザーIDを使い、世帯の確認はRPCに任せる', async () => {
  const linkedDeviceUserId = 'ac33ce4b-470c-43ee-a229-4f47758c89d9'
  const { worker, env, modelCalls } = setup({ userId: linkedDeviceUserId })
  assert.equal((await worker.fetch(request(), env)).status, 200)
  assert.equal(modelCalls.length, 1)
  assert.doesNotMatch(JSON.stringify(modelCalls[0]), new RegExp(linkedDeviceUserId))
})

test('無効なセッション、別世帯、別の公開元ではAIを呼ばない', async () => {
  for (const [settings, headers, status] of [
    [{ authorized: false }, {}, 401],
    [{ allowed: false }, {}, 403],
    [{}, { origin: 'https://other.example.org' }, 403],
  ]) {
    const { worker, env, modelCalls } = setup(settings)
    const response = await worker.fetch(request(sampleJpeg, headers), env)
    assert.equal(response.status, status)
    assert.equal(modelCalls.length, 0)
  }
})

test('世帯の確認が真偽値のtrue以外、またはエラーなら写真を送らない', async () => {
  for (const [settings, status] of [
    [{ allowed: 'true' }, 403],
    [{ allowed: { is_inventory_member: true } }, 403],
    [{ allowed: null }, 403],
    [{ membershipStatus: 401 }, 401],
    [{ membershipStatus: 403 }, 403],
    [{ membershipStatus: 500 }, 503],
  ]) {
    const { worker, env, modelCalls } = setup(settings)
    assert.equal((await worker.fetch(request(), env)).status, status)
    assert.equal(modelCalls.length, 0)
  }
})

test('形式が違う写真や上限を超えた写真を処理しない', async () => {
  const { worker, env, modelCalls } = setup()
  assert.equal((await worker.fetch(request(sampleJpeg, { 'content-type': 'image/png' }), env)).status, 415)
  assert.equal((await worker.fetch(request(new Uint8Array(16)), env)).status, 400)
  assert.equal((await worker.fetch(request(new Uint8Array(1_000_001)), env)).status, 413)
  const hugeResolution = sampleJpeg.slice()
  hugeResolution[9] = 32
  assert.equal((await worker.fetch(request(hugeResolution), env)).status, 400)
  assert.equal(modelCalls.length, 0)
})

test('AIの上限と障害で、写真や上流のエラー詳細を応答に含めない', async () => {
  for (const [settings, status] of [
    [{ limit: false }, 429],
    [{ aiRun() { throw new Error('3036 secret provider details') } }, 429],
    [{ aiRun() { throw new Error('provider details') } }, 503],
  ]) {
    const { worker, env } = setup(settings)
    const response = await worker.fetch(request(), env)
    assert.equal(response.status, status)
    assert.doesNotMatch(await response.text(), /provider details/)
  }
})

test('認証基盤とAIの障害を区別し、決まった項目だけを返す', async () => {
  const { env } = setup()
  const serviceDown = createPhotoWorker(async () => new Response('private content', { status: 502 }))
  const auth = await serviceDown.fetch(request(), env)
  assert.equal(auth.status, 503)
  assert.deepEqual(await auth.json(), { code: 'AI_UNAVAILABLE', stage: 'membership', upstreamStatus: 502 })

  const modelDown = setup({ aiRun() {
    throw Object.assign(new Error('5004: private model response'), { status: 400 })
  } })
  const inference = await modelDown.worker.fetch(request(), modelDown.env)
  assert.equal(inference.status, 503)
  assert.deepEqual(await inference.json(), { code: 'AI_UNAVAILABLE', stage: 'model', upstreamStatus: 400, providerCode: 5004 })
})

test('商品名が読めない場合は422で返し、単位の候補は認めた単位だけを使う', async () => {
  const unreadable = setup({ aiRun: () => ({ response: '{"name":null,"unit":null}' }) })
  assert.equal((await unreadable.worker.fetch(request(), unreadable.env)).status, 422)
  const noGuess = setup({ aiRun: () => ({ response: '{"name":"ティッシュ","unit":"unknown"}' }) })
  assert.deepEqual(await (await noGuess.worker.fetch(request(), noGuess.env)).json(), { name: 'ティッシュ', unit: null })
})
