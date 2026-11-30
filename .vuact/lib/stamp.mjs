#!/usr/bin/env node
// Stamp the @vuact identity onto packages/runtime-dom.
//
// Upstream keeps `"version": "<upstream>"` and `"@vue/*": "workspace:*"` in the
// source tree; both are wrong for a published package. We rewrite them here,
// at release time only, so the patch series on `dev` never has to touch
// package.json (that is what caused a conflict on every single upstream bump).
//
//   node .vuact/lib/stamp.mjs --upstream 3.5.46 --version 3.5.46-vuact.0

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const pkgDir = 'packages/runtime-dom'
const pkgFile = join(pkgDir, 'package.json')

const args = parseArgs(process.argv.slice(2))
const upstream = args.upstream
const version = args.version
if (!upstream || !version) fatal('usage: stamp.mjs --upstream <x.y.z> --version <x.y.z-vuact.n>')

const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
const before = { name: pkg.name, version: pkg.version, deps: { ...(pkg.dependencies ?? {}) } }

pkg.name = '@vuact/runtime-dom'
pkg.version = version
pkg.description = '@vuact/runtime-dom'

// Provenance verification rejects the upload when repository.url does not name
// the repo that produced the build ("expected to match ... from provenance"),
// and upstream's value still points at vuejs/core.
const buildRepo = process.env.GITHUB_REPOSITORY || 'yinhangfeng/vue-core'
const directory = pkg.repository && typeof pkg.repository === 'object' ? pkg.repository.directory : undefined
pkg.repository = {
  type: 'git',
  url: `git+https://github.com/${buildRepo}.git`,
  ...(directory ? { directory } : {}),
}

// `workspace:*` must never reach the registry: pnpm-only protocol, npm clients
// cannot resolve it. Two earlier manual releases shipped it by accident
// (3.5.13-vuact.0 and 3.5.28-vuact.1), which is what this rewrite prevents.
for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
  const deps = pkg[field]
  if (!deps) continue
  for (const [name, range] of Object.entries(deps)) {
    if (name.startsWith('@vue/')) deps[name] = upstream
    else if (typeof range === 'string' && range.includes('workspace:')) {
      fatal(`${field}.${name} still uses "${range}" and is not a @vue/* package`)
    }
  }
}

writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n')

console.log(`[stamp] ${before.name}@${before.version} -> ${pkg.name}@${pkg.version}`)
for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
  console.log(`[stamp] dep ${name}: ${before.deps[name] ?? '(new)'} -> ${range}`)
}
if (process.env.GITHUB_OUTPUT) {
  const { appendFileSync } = await import('node:fs')
  appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`)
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
  console.error(`[stamp] error: ${message}`)
  process.exit(1)
}
