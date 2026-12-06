export function makeAccessLink(href, type, code) {
  const url = new URL(href)
  url.search = ''
  url.hash = new URLSearchParams({ [type]: code }).toString()
  return url.href
}

export function readAccessLink(href) {
  const params = new URLSearchParams(new URL(href).hash.slice(1))
  const types = ['device', 'invite'].filter(type => params.has(type))
  if (types.length !== 1) return null
  const [type] = types
  const codes = params.getAll(type)
  if (codes.length !== 1 || !codes[0] || codes[0].length > 200) return null
  return { type, code: codes[0] }
}
