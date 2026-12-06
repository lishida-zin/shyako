import test from 'node:test'
import assert from 'node:assert/strict'
import { createPhotoCamera } from '../src/photo.js'

test('背面を優先してカメラを開き、閉じたらすべての映像トラックを止める', async () => {
  let stopped = 0
  const stream = { getTracks: () => [{ stop: () => stopped++ }] }
  const media = { getUserMedia: async constraints => {
    assert.deepEqual(constraints, { audio: false, video: { facingMode: { ideal: 'environment' } } })
    return stream
  } }
  const video = { srcObject: null, play: async () => {} }
  const camera = createPhotoCamera(video, media)
  assert.equal(await camera.start(), true)
  assert.equal(video.srcObject, stream)
  camera.stop()
  assert.equal(stopped, 1)
  assert.equal(video.srcObject, null)
})

test('許可を待つ間に閉じた場合、後から開いた映像もすぐ止める', async () => {
  let allow
  let stopped = 0
  const stream = { getTracks: () => [{ stop: () => stopped++ }] }
  const media = { getUserMedia: () => new Promise(resolve => { allow = resolve }) }
  const video = { srcObject: null, play: async () => assert.fail('閉じた後に映像を表示') }
  const camera = createPhotoCamera(video, media)
  const pending = camera.start()
  camera.stop()
  allow(stream)
  assert.equal(await pending, false)
  assert.equal(video.srcObject, null)
  assert.equal(stopped, 1)
})

test('映像の準備ができるまで撮れず、撮影時は読み取り用JPEGを作る', async () => {
  const video = { videoWidth: 0, videoHeight: 0, play: async () => {}, srcObject: null }
  const stream = { getTracks: () => [] }
  const media = { getUserMedia: async () => stream }
  const canvas = {
    getContext: () => ({ drawImage: (source, x, y, width, height) => assert.deepEqual([source,x,y,width,height], [video,0,0,1600,900]) }),
    toBlob: (callback, type) => callback(new Blob(['image'], { type })),
  }
  const camera = createPhotoCamera(video, media, () => canvas)
  await camera.start()
  await assert.rejects(camera.capture, /PHOTO_NOT_READY/)
  Object.assign(video, { videoWidth: 1920, videoHeight: 1080 })
  assert.equal((await camera.capture()).type, 'image/jpeg')
})
