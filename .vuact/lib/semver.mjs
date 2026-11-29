// Minimal semver parsing/comparison.
// Deliberately dependency-free: this runs on a bare GitHub runner before any install.
// Only supports the subset upstream Vue uses: v1.2.3 and v1.2.3-rc.4 / -beta.5.

const RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

export function parse(input) {
  const m = RE.exec(String(input ?? '').trim())
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  }
}

/** Returns -1 / 0 / 1, following semver §11 precedence (a release outranks its prereleases). */
export function compare(a, b) {
  const x = parse(a)
  const y = parse(b)
  if (!x) throw new Error(`not a semver version: ${a}`)
  if (!y) throw new Error(`not a semver version: ${b}`)

  for (const key of ['major', 'minor', 'patch']) {
    if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1
  }

  if (!x.pre.length && !y.pre.length) return 0
  if (!x.pre.length) return 1 // 1.0.0 > 1.0.0-rc.1
  if (!y.pre.length) return -1

  const len = Math.max(x.pre.length, y.pre.length)
  for (let i = 0; i < len; i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1 // shorter prerelease is lower
    if (q === undefined) return 1
    const pNum = /^\d+$/.test(p)
    const qNum = /^\d+$/.test(q)
    if (pNum && qNum) {
      if (Number(p) !== Number(q)) return Number(p) < Number(q) ? -1 : 1
      continue
    }
    if (pNum) return -1 // numeric identifiers are lower than alphanumeric
    if (qNum) return 1
    if (p !== q) return p < q ? -1 : 1
  }
  return 0
}

export const isPrerelease = v => {
  const p = parse(v)
  return Boolean(p && p.pre.length)
}

export const isValid = v => parse(v) !== null
