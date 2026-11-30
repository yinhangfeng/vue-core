#!/usr/bin/env node
// Decide which stable upstream versions still need a @vuact/runtime-dom release.
//
//   node .vuact/lib/backfill-plan.mjs                       # auto: everything missed
//   node .vuact/lib/backfill-plan.mjs --versions 3.5.29,3.5.30
//
// "Missed" = stable upstream tag newer than the newest upstream version that
// already has a -vuact.* release on the registry, up to the newest stable tag.
// Emits a JSON array for the workflow matrix plus the newest version.

import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { compare, isPrerelease, isValid } from './semver.mjs'
import { fetchPublished, vuactVersionsFor } from './registry.mjs'

const MAX_BACKFILL = 40

const args = parseArgs(process.argv.slice(2))
// The workflow passes the list through the environment; accepting both keeps it
// usable from a shell without a wrapper.
const rawRequested = args.versions ?? process.env.VERSIONS ?? ''
const requested = rawRequested === true ? '' : String(rawRequested)

const { versions: published } = await fetchPublished()
const tags = gitTags()
const stable = tags.filter(v => !isPrerelease(v)).sort(compare)

let versions
if (requested.trim()) {
  versions = requested
    .split(',')
    .map(s => s.trim().replace(/^v/, ''))
    .filter(Boolean)
    .map(v => {
      if (!isValid(v)) fatal(`"${v}" is not a valid version`)
      if (isPrerelease(v)) fatal(`"${v}" is a prerelease; backfill only handles stable versions`)
      if (!tags.includes(v)) fatal(`tag v${v} not found (did the workflow fetch upstream tags?)`)
      return v
    })
  versions = [...new Set(versions)].sort(compare)
} else {
  const upstreamSeen = [...new Set(published.map(v => v.split('-vuact.')[0]))].filter(v => v && isValid(v) && !isPrerelease(v))
  const newest = upstreamSeen.sort(compare).at(-1)
  versions = stable.filter(v => (newest ? compare(v, newest) > 0 : true))
  log(`newest upstream version already published: ${newest ?? '(none)'}`)
}

// Never re-publish something that already exists.
const todo = []
for (const v of versions) {
  const have = vuactVersionsFor(v, published)
  if (have.length) {
    log(`skip ${v}: already published as ${v}-vuact.${have.at(-1)}`)
    continue
  }
  todo.push(v)
}

if (todo.length > MAX_BACKFILL) fatal(`refusing to backfill ${todo.length} versions at once (max ${MAX_BACKFILL})`)

log(`planned ${todo.length} version(s): ${todo.join(', ') || '(none)'}`)

setOutput('versions', JSON.stringify(todo))
setOutput('count', String(todo.length))
// Who is allowed to claim the `latest` dist-tag: the newest stable upstream
// version overall. If that one is already published (so it is not in this
// batch), nobody claims latest and the existing tag is left alone.
setOutput('latest', stable.at(-1) ?? '')
setOutput('list', todo.join(' '))

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    todo.length
      ? `### Backfill plan\n\n${todo.length} version(s): ${todo.map(v => `\`${v}\``).join(', ')}\n`
      : '### Backfill plan\n\nNothing to do — registry already covers every stable upstream tag.\n',
  )
}

function gitTags() {
  return execFileSync('git', ['tag', '--list', 'v[0-9]*'], { encoding: 'utf8' })
    .split('\n')
    .map(s => s.trim().replace(/^v/, ''))
    .filter(Boolean)
    .filter(isValid)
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

function setOutput(key, value) {
  log(`output ${key}=${value}`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`)
}

function log(...m) {
  console.log('[plan]', ...m)
}

function fatal(message) {
  console.error(`[plan] error: ${message}`)
  process.exit(1)
}
