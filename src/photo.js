export function packageText(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim().replace(/\s+/g, ' ')
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]) +(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, '$1'))
  return [...new Set(lines.filter(line => /[\p{L}\p{N}]{2}/u.test(line)))].slice(0, 10).map(line => line.slice(0, 100))
}

export async function packagePhoto(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('PHOTO_SIZE')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return await jpegFrom(image, image.naturalWidth, image.naturalHeight, document.createElement('canvas'))
  } finally { URL.revokeObjectURL(url) }
}

async function jpegFrom(source, width, height, canvas) {
  const scale = Math.min(1, 1600 / Math.max(width, height))
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  canvas.getContext('2d', { alpha: false }).drawImage(source, 0, 0, canvas.width, canvas.height)
  for (const quality of [0.87, 0.65]) {
    const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (jpeg?.size <= 1_000_000) return jpeg
  }
  throw new Error('PHOTO_SIZE')
}

export function createPhotoCamera(video, media = navigator.mediaDevices, makeCanvas = () => document.createElement('canvas')) {
  let stream
  let generation = 0
  const stopTracks = value => value?.getTracks().forEach(track => track.stop())
  function stop() {
    generation++
    stopTracks(stream)
    stream = null
    video.srcObject = null
  }
  return {
    async start() {
      stop()
      if (!media?.getUserMedia) throw new Error('PHOTO_CAMERA_UNAVAILABLE')
      const attempt = generation
      const opened = await media.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } })
      if (generation !== attempt) {
        stopTracks(opened)
        return false
      }
      stream = opened
      try {
        video.srcObject = stream
        await video.play()
        return generation === attempt
      } catch (error) {
        if (generation !== attempt) return false
        stop()
        throw error
      }
    },
    async capture() {
      if (!stream || !video.videoWidth || !video.videoHeight) throw new Error('PHOTO_NOT_READY')
      return jpegFrom(video, video.videoWidth, video.videoHeight, makeCanvas())
    },
    stop,
  }
}

export async function readPackagePhoto(blob) {
  const [{ createWorker }, { default: workerPath }] = await Promise.all([
    import('tesseract.js'), import('tesseract.js/dist/worker.min.js?url'),
  ])
  const worker = await createWorker(['jpn', 'eng'], 1, { workerPath: new URL(workerPath, location.href).href, workerBlobURL: false })
  try {
    const { data } = await worker.recognize(blob)
    return packageText(data.text)
  } finally { await worker.terminate() }
}

export async function requestPhotoSuggestion(endpoint, photo, token, householdId, fetcher = fetch) {
  const response = await fetcher(endpoint, {
    method: 'POST', body: photo, signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg', 'X-Household-Id': householdId },
  })
  if (response.status === 429) throw new Error('PHOTO_LIMIT')
  if (response.status === 422) throw new Error('PHOTO_UNCLEAR')
  if (!response.ok) throw new Error('PHOTO_UNAVAILABLE')
  return response.json()
}
