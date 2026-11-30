#!/usr/bin/env node
// Compute the next @vuact/runtime-dom version for an upstream vue version.
//
//   node .vuact/lib/version.mjs --upstream 3.5.46
//   -> 3.5.46-vuact.0   (first release of that upstream version)
//   -> 3.5.46-vuact.1   (already published once)
//
// Revisions are read straight from the registry, so the workflow is idempotent
// without keeping any state in the repo.

import { fetchPublished, nextVuactVersion } from './registry.mjs'

const args = parseArgs(process.argv.slice(2))
const upstream = args.upstream
if (!upstream) fatal('usage: version.mjs --upstream <x.y.z>')

const { versions } = await fetchPublished()
const version = nextVuactVersion(upstream, versions)

if (args.plain) {
  // machine-readable: used by the backfill loop
  console.log(version)
} else {
  console.log(`[version] next release for upstream ${upstream}: ${version}`)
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
  console.error(`[version] error: ${message}`)
  process.exit(1)
}
