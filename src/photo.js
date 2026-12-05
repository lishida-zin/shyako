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
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    canvas.getContext('2d', { alpha: false }).drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.87, 0.65]) {
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
      if (jpeg?.size <= 1_000_000) return jpeg
    }
    throw new Error('PHOTO_SIZE')
  } finally { URL.revokeObjectURL(url) }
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
