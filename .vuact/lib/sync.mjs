#!/usr/bin/env node
// Rebase the vuact patch branch onto the newest upstream vue tag.
//
// Runs before any dependency install, so it must stay dependency-free.
//
//   node .vuact/lib/sync.mjs --track stable|prerelease [--target 3.5.46] [--force]
//
// Exit codes: 0 = ok (maybe skipped), 2 = rebase conflict, 1 = fatal.

import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { compare, isPrerelease, isValid } from './semver.mjs'
import { fetchPublished, isPublished } from './registry.mjs'

const TRACKS = {
  stable: { branch: 'dev', distTag: 'latest', bootstrapFrom: null },
  prerelease: { branch: 'next', distTag: 'next', bootstrapFrom: 'dev' },
}

const args = parseArgs(process.argv.slice(2))
const track = args.track ?? 'stable'
const conf = TRACKS[track]
if (!conf) fatal(`unknown --track "${track}" (expected stable or prerelease)`)

const branch = args.branch ?? conf.branch
const force = Boolean(args.force)
const wantTarget = args.target ? String(args.target).replace(/^v/, '') : null

const log = (...m) => console.log('[sync]', ...m)

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) continue
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[key] = true
    else {
      out[key] = next
      i++
    }
  }
  return out
}

function git(...a) {
  return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function tryGit(...a) {
  try {
    return git(...a)
  } catch {
    return ''
  }
}

function setOutput(key, value) {
  log(`output ${key}=${value}`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`)
}

function summary(lines) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines + '\n')
}

function fatal(message) {
  console.error(`[sync] error: ${message}`)
  process.exit(1)
}

function skip(reason) {
  log(`skip: ${reason}`)
  setOutput('changed', 'false')
  setOutput('need_release', 'false')
  summary(`### ${track}: skipped\n\n\`${reason}\``)
  process.exit(0)
}

// --- preconditions ---------------------------------------------------------

if (tryGit('rev-parse', '--is-inside-work-tree') !== 'true') fatal('not inside a git work tree')
const dirty = tryGit('status', '--porcelain')
if (dirty) fatal(`work tree is dirty, refusing to rebase:\n${dirty}`)

// --- pick the branch -------------------------------------------------------

const remoteRef = `refs/remotes/origin/${branch}`
const originSha = tryGit('rev-parse', '--verify', `${remoteRef}^{commit}`)
setOutput('origin_sha', originSha || '')
if (originSha) {
  git('checkout', '-B', branch, `origin/${branch}`)
  log(`checked out ${branch} from origin/${branch}`)
} else if (conf.bootstrapFrom) {
  const seed = `origin/${conf.bootstrapFrom}`
  if (!tryGit('rev-parse', '--verify', seed)) fatal(`neither ${remoteRef} nor ${seed} exists`)
  git('checkout', '-B', branch, seed)
  log(`created ${branch} from ${seed} (first run for this track)`)
} else {
  fatal(`branch ${branch} does not exist on origin`)
}

// --- resolve versions ------------------------------------------------------

const baseTag = tryGit('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', branch)
if (!baseTag) fatal(`cannot determine upstream base of ${branch} (no reachable v* tag)`)
const base = baseTag.replace(/^v/, '')

const tags = git('tag', '--list', 'v[0-9]*')
  .split('\n')
  .map(t => t.trim().replace(/^v/, ''))
  .filter(Boolean)
  .filter(isValid)

const stable = tags.filter(v => !isPrerelease(v)).sort(compare)
const prerelease = tags.filter(isPrerelease).sort(compare)

let target
if (wantTarget) {
  if (!isValid(wantTarget)) fatal(`--target "${wantTarget}" is not a valid version`)
  if (!tags.includes(wantTarget)) fatal(`tag v${wantTarget} not found; did the workflow fetch upstream tags?`)
  target = wantTarget
} else if (track === 'stable') {
  target = stable.at(-1)
  if (!target) fatal('no stable upstream tags found')
} else {
  target = prerelease.at(-1)
  if (!target) skip('upstream has no prerelease tags')
  const newestStable = stable.at(-1)
  // Once 3.6.0 ships, 3.6.0-rc.17 is no longer interesting: stable has caught up.
  if (newestStable && compare(target, newestStable) <= 0) {
    skip(`newest prerelease ${target} is not newer than newest stable ${newestStable}`)
  }
}

log(`track=${track} branch=${branch} base=v${base} target=v${target}`)

if (compare(base, target) > 0) {
  skip(`${branch} is already ahead of ${target} (based on ${base})`)
}

// --- rebase ----------------------------------------------------------------

const changed = base !== target
if (changed) {
  log(`rebasing ${branch} onto v${target} (was based on v${base})`)
  try {
    git('rebase', '--onto', `v${target}`, `v${base}`, branch)
  } catch (err) {
    const conflicts = tryGit('diff', '--name-only', '--diff-filter=U')
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean)
    tryGit('rebase', '--abort')
    const detail = (err.stderr || '').toString().trim()

    // No unmerged files means the rebase never got as far as comparing content
    // (missing git identity, bad ref, ...). Report that honestly instead of
    // sending someone hunting for a conflict that does not exist.
    if (conflicts.length === 0) {
      console.error(`[sync] error: rebase onto v${target} failed before touching content`)
      console.error(detail)
      summary(`### ${track}: rebase failed\n\n\`${branch}\` could not be rebased onto \`v${target}\`.\n\n\`\`\`\n${detail}\n\`\`\``)
      process.exit(1)
    }

    console.error(`[sync] error: rebase onto v${target} hit a conflict`)
    console.error(`[sync] conflicted files:\n  ${conflicts.join('\n  ')}`)
    console.error(detail)
    console.error(
      `\n[sync] resolve locally:\n` +
        `  git fetch upstream --tags\n` +
        `  git checkout ${branch}\n` +
        `  git rebase --onto v${target} v${base}\n` +
        `  # resolve, git add, git rebase --continue\n` +
        `  git push --force-with-lease origin ${branch}\n`,
    )
    summary(
      `### ${track}: rebase conflict\n\n` +
        `\`${branch}\` could not be rebased from \`v${base}\` to \`v${target}\`.\n\n` +
        `Conflicted files:\n${conflicts.map(f => `- \`${f}\``).join('\n') || '- (none reported)'}\n\n` +
        `Resolve locally, push \`${branch}\`, then re-run this workflow.`,
    )
    process.exit(2)
  }
  const after = tryGit('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', branch).replace(/^v/, '')
  if (after !== target) fatal(`rebase finished but ${branch} is based on ${after}, expected ${target}`)
}

// --- does this need a release? --------------------------------------------

const { versions } = await fetchPublished()
const published = isPublished(target, versions)
const needRelease = changed || force || !published

log(`already published for ${target}: ${published}`)
if (!needRelease) skip(`@vuact/runtime-dom already has a ${target}-vuact.* release and ${branch} is unchanged`)

setOutput('branch', branch)
setOutput('upstream', target)
setOutput('base', base)
setOutput('changed', String(changed))
setOutput('need_release', 'true')
setOutput('dist_tag', conf.distTag)

summary(
  `### ${track}: v${base} → v${target}\n\n` +
    `| item | value |\n| --- | --- |\n` +
    `| branch | \`${branch}\` |\n` +
    `| rebased | ${changed ? 'yes' : 'no (already based on target)'} |\n` +
    `| published before | ${published ? 'yes' : 'no'} |\n` +
    `| npm dist-tag | \`${conf.distTag}\` |\n`,
)
