import test from 'node:test'
import assert from 'node:assert/strict'
import { makeAccessLink, readAccessLink } from '../src/device-links.js'

const base = 'https://example.test/shyako/?preview=1#invite=old'

test('links keep the app path and put the new code only in a fragment', () => {
  for (const type of ['invite', 'device']) {
    const url = makeAccessLink(base, type, 'new+code')
    assert.equal(url, `https://example.test/shyako/#${type}=new%2Bcode`)
    assert.deepEqual(readAccessLink(url), { type, code: 'new+code' })
  }
})

test('old invite links work and ambiguous links do not select an identity', () => {
  assert.deepEqual(readAccessLink(base), { type: 'invite', code: 'old' })
  for (const hash of ['device=', 'device=one&invite=two', 'device=one&device=two', 'access_token=other']) {
    assert.equal(readAccessLink(`https://example.test/#${hash}`), null)
  }
})
