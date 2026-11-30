#!/usr/bin/env node
// Fail the release unless the artifact is actually publishable.
//
// Every check here exists because something went wrong before:
//  - `workspace:*` leaked into 3.5.13-vuact.0 and 3.5.28-vuact.1 -> uninstallable
//  - versions were published whose code was not the version in the tag
//  - the rendererOptions export is the whole reason this fork exists; if a
//    rebase silently drops it we must not ship.
//
//   node .vuact/lib/verify.mjs --upstream 3.5.46 --version 3.5.46-vuact.0

import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

const PKG_DIR = 'packages/runtime-dom'
const EXPECTED_NAME = '@vuact/runtime-dom'

const args = parseArgs(process.argv.slice(2))
const upstream = args.upstream
const version = args.version
if (!upstream || !version) fatal('usage: verify.mjs --upstream <x.y.z> --version <x.y.z-vuact.n>')

const failures = []
const checks = []

function check(label, fn) {
  try {
    const detail = fn()
    checks.push({ ok: true, label, detail: detail ?? '' })
  } catch (e) {
    checks.push({ ok: false, label, detail: e.message })
    failures.push(`${label}: ${e.message}`)
  }
}

const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}

const pkgPath = join(PKG_DIR, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
const DEP_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies']

// --- manifest --------------------------------------------------------------

check('package name', () => {
  assert(pkg.name === EXPECTED_NAME, `expected "${EXPECTED_NAME}", got "${pkg.name}"`)
  return pkg.name
})

check('package version', () => {
  assert(pkg.version === version, `expected "${version}", got "${pkg.version}"`)
  return pkg.version
})

check('no workspace: protocol', () => {
  const offenders = []
  for (const field of DEP_FIELDS) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      if (typeof range === 'string' && range.includes('workspace:')) offenders.push(`${field}.${name}=${range}`)
    }
  }
  assert(offenders.length === 0, `still using workspace protocol: ${offenders.join(', ')}`)
  return 'clean'
})

check('@vue/* pinned to upstream', () => {
  const vueDeps = Object.entries({ ...(pkg.dependencies ?? {}), ...(pkg.peerDependencies ?? {}) }).filter(([n]) =>
    n.startsWith('@vue/'),
  )
  assert(vueDeps.length > 0, 'no @vue/* dependencies found — did the manifest change shape?')
  for (const [name, range] of vueDeps) {
    assert(range === upstream, `${name} is "${range}", expected exact "${upstream}"`)
  }
  return vueDeps.map(([n, r]) => `${n}@${r}`).join(', ')
})

check('repository points at the build repo', () => {
  const buildRepo = process.env.GITHUB_REPOSITORY || 'yinhangfeng/vue-core'
  const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  assert(url, 'package.json has no repository.url; provenance verification will reject the upload')
  const normalised = String(url).replace(/^git\+/, '').replace(/\.git$/, '')
  assert(
    normalised === `https://github.com/${buildRepo}`,
    `repository.url is "${url}", expected the build repo ${buildRepo} (provenance checks this)`,
  )
  return normalised
})

// --- build output ----------------------------------------------------------

const collectExportTargets = node => {
  if (typeof node === 'string') return [node]
  if (Array.isArray(node)) return node.flatMap(collectExportTargets)
  if (node && typeof node === 'object') return Object.values(node).flatMap(collectExportTargets)
  return []
}

// Normalise to `./relative` and drop wildcard/absolute entries such as "./*".
const toEntry = raw => {
  if (typeof raw !== 'string' || raw.includes('*') || isAbsolute(raw)) return null
  return raw.startsWith('./') ? raw : `./${raw}`
}

const entryFiles = [
  ...new Set(
    [pkg.main, pkg.module, pkg.types, pkg.unpkg, ...collectExportTargets(pkg.exports)].map(toEntry).filter(Boolean),
  ),
]

check('entry files built', () => {
  const missing = []
  for (const rel of entryFiles) {
    const abs = join(PKG_DIR, rel)
    if (!existsSync(abs) || statSync(abs).size === 0) missing.push(rel)
  }
  assert(missing.length === 0, `missing or empty build output: ${missing.join(', ')}`)
  return `${entryFiles.length} entries`
})

const esmEntry = (() => {
  const fromExports = pkg.exports?.['.']?.module ?? pkg.exports?.['.']?.import
  if (typeof fromExports === 'string') return join(PKG_DIR, fromExports)
  if (typeof pkg.module === 'string') return join(PKG_DIR, pkg.module)
  return null
})()

check('rendererOptions exported in esm bundle', () => {
  assert(esmEntry && existsSync(esmEntry), `esm entry not found: ${esmEntry}`)
  const code = readFileSync(esmEntry, 'utf8')
  const tail = code.slice(Math.max(0, code.lastIndexOf('export {')))
  assert(/\brendererOptions\b/.test(tail), `rendererOptions is not in the export list of ${esmEntry}`)
  return 'present'
})

check('rendererOptions typed in d.ts', () => {
  const dts = pkg.types ? join(PKG_DIR, pkg.types) : null
  assert(dts && existsSync(dts), `types entry not found: ${pkg.types}`)
  const types = readFileSync(dts, 'utf8')
  assert(/\brendererOptions\b/.test(types), `rendererOptions missing from ${pkg.types}`)
  return 'present'
})

// --- what npm will actually upload ----------------------------------------

let pack = null
check('npm pack manifest', () => {
  const raw = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: PKG_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const parsed = JSON.parse(raw)
  // npm <= 11 returns an array of results; npm 12 returns an object keyed by
  // package name. Both shapes have to work: the release workflow verifies before
  // upgrading npm, the backfill job after, so the npm version differs per path.
  pack = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0]
  const files = (pack.files ?? []).map(f => (typeof f === 'string' ? f : f.path))
  assert(files.includes('package.json'), 'package.json missing from tarball')
  assert(files.some(f => f.startsWith('dist/')), 'no dist/ files in tarball')

  const required = entryFiles.filter(r => r.startsWith('./')).map(r => r.slice(2))
  const missing = required.filter(r => !files.includes(r))
  assert(missing.length === 0, `declared entry files missing from tarball: ${missing.join(', ')}`)

  assert(pack.size > 0 && pack.size < 8 * 1024 * 1024, `suspicious tarball size: ${pack.size} bytes`)
  return `${files.length} files, ${(pack.size / 1024).toFixed(1)} KiB packed`
})

// --- report ----------------------------------------------------------------

const rows = checks.map(c => `| ${c.ok ? '✅' : '❌'} | ${c.label} | ${c.detail.replace(/\|/g, '\\|')} |`).join('\n')
const report = `| | check | detail |\n| --- | --- | --- |\n${rows}`
console.log(`\n[verify] ${version}\n${report}\n`)

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Artifact verification — \`${version}\`\n\n${report}\n\n${failures.length ? `**FAILED** (${failures.length})` : 'All checks passed.'}\n`,
  )
}

if (failures.length) {
  for (const f of failures) console.error(`[verify] FAIL ${f}`)
  process.exit(1)
}

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue
    const key = argv[i].slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[key] = true
    else {
      out[key] = next
      i++
    }
  }
  return out
}

function fatal(message) {
  console.error(`[verify] error: ${message}`)
  process.exit(1)
}
