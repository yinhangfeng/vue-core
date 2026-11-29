#!/usr/bin/env node
// Decide which release tracks this run covers.
//
// A job-level `if` cannot read `matrix` (matrix is only in scope for steps), so
// the track selection has to happen before the matrix is built: this emits the
// matrix itself, and the release job consumes it via fromJSON.

import { appendFileSync } from 'node:fs'

const TRACKS = {
  stable: { track: 'stable', branch: 'dev', dist_tag: 'latest' },
  prerelease: { track: 'prerelease', branch: 'next', dist_tag: 'next' },
}

const want = (process.env.TRACK || 'both').trim() || 'both'
const keys = want === 'both' ? Object.keys(TRACKS) : [want]

const matrix = keys.map(k => TRACKS[k])
if (matrix.some(m => !m)) {
  console.error(`[tracks] error: unknown track "${want}" (expected both, stable or prerelease)`)
  process.exit(1)
}

const json = JSON.stringify(matrix)
console.log(`[tracks] ${want} -> ${json}`)

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${json}\n`)
}
