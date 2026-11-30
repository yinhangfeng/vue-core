// Read published @vuact/runtime-dom versions from the npm registry.
// Kept dependency-free so it works before `pnpm install`.

export const PACKAGE = '@vuact/runtime-dom'
export const REGISTRY = process.env.VUACT_REGISTRY ?? 'https://registry.npmjs.org'

/** @returns {Promise<{versions: string[], distTags: Record<string,string>}>} */
export async function fetchPublished() {
  const url = `${REGISTRY}/${PACKAGE.replace('/', '%2F')}`
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  if (res.status === 404) return { versions: [], distTags: {} }
  if (!res.ok) {
    throw new Error(`registry lookup failed: ${res.status} ${res.statusText} (${url})`)
  }
  const body = await res.json()
  return {
    versions: Object.keys(body.versions ?? {}),
    distTags: body['dist-tags'] ?? {},
  }
}

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** All `<upstream>-vuact.<n>` versions already on the registry. */
export function vuactVersionsFor(upstream, versions) {
  const re = new RegExp(`^${escapeRe(upstream)}-vuact\\.(\\d+)$`)
  return versions
    .map(v => re.exec(v))
    .filter(Boolean)
    .map(m => Number(m[1]))
    .sort((a, b) => a - b)
}

export const isPublished = (upstream, versions) =>
  vuactVersionsFor(upstream, versions).length > 0

/**
 * Next free revision for an upstream version.
 * First release of an upstream version is `-vuact.0`, republishes bump the counter.
 */
export function nextVuactVersion(upstream, versions) {
  const used = vuactVersionsFor(upstream, versions)
  const next = used.length ? used[used.length - 1] + 1 : 0
  return `${upstream}-vuact.${next}`
}
