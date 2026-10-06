import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { runMigrated } from '../src/cli/migrated'
import { handleStop, runAppend } from '../src/cli/event'
import { makeEvent } from '../src/core/envelope'
import { foldLog } from '../src/core/fold'
import { appendEvent } from '../src/core/log'
import { deltaTokens, parseGrep, sweep, sweepLines, sweepScope, type GrepLine } from '../src/core/sweep'
import { makeRepoFixture, type Fixture } from './helpers/mcp'

/**
 * r4-fixes A6 (supersession sweep): Δ sets, sites, the absent version, guard
 * scope with its exemptions, riding Stop's block, and `sofar migrated`.
 */

const roots: string[] = []
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const saved = { ...process.env }
afterEach(() => {
  for (const k of ['SOFAR_SWEEP']) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

function fx(): Fixture {
  const f = makeRepoFixture()
  roots.push(f.root)
  return f
}

function emit(root: string, slug: string, session: string, type: string, payload: Record<string, unknown>, ts?: string): string {
  const dir = join(root, '.sofar', 'initiatives', slug)
  mkdirSync(dir, { recursive: true })
  const event = makeEvent({ initiative: slug, session, source: 'claude-code', actor: 'agent', type, payload })
  appendEvent(join(dir, 'events.jsonl'), ts === undefined ? event : { ...event, ts })
  return event.id
}

// ---------------------------------------------------------------------------
// A6
// ---------------------------------------------------------------------------

const decision = (rule: string, chose: string, guard?: string) => ({ id: 'x', ts: '', chose, over: '', because: '', rule, ...(guard !== undefined ? { guard } : {}) })

describe('A6 sweep, pure', () => {
  it('Δ sets are the distinctive tokens one version writes and the other never does', () => {
    const d = deltaTokens(decision('Retry at 24h, 72h, 168h.', 'RETRY_HOURS'), decision('Retry at 48h, 120h, 216h.', 'RETRY_HOURS stackable'))
    expect(d.old.map((t) => t.text)).toEqual(['24h', '72h', '168h'])
    expect(d.new.map((t) => t.text)).toEqual(['48h', '120h', '216h', 'stackable'])
  })

  it('lists sites, drops a common plain word, and says when the new version is absent', () => {
    const lines: GrepLine[] = [
      { path: 'src/retry.ts', line: 3, text: 'const SCHEDULE = ["24h", "72h", "168h"]' },
      { path: 'docs/a.md', line: 1, text: 'we retry at 24h' },
      { path: '.sofar/x', line: 1, text: '24h' },
    ]
    const s = sweep(decision('Retry at 24h, 72h, 168h.', 'x') as never, decision('Retry at 48h, 120h.', 'x') as never, () => lines)!
    expect(s.sites.map((l) => l.path)).toEqual(['src/retry.ts', 'docs/a.md'])
    expect(s.absent.map((t) => t.text)).toEqual(['48h', '120h'])
    const text = sweepLines('D2·aaaa', 'D1·bbbb', s).join('\n')
    expect(text).toContain('D2·aaaa replaced D1·bbbb, and 2 line(s) in 2 file(s) it governs still carry words only D1·bbbb used — check each')
    expect(text).toContain('  src/retry.ts:3: const SCHEDULE')
    expect(text).toContain("none of D2·aaaa's own words (`48h`, `120h`) appear")
    expect(text).toContain('`sofar migrated D2·aaaa`')
    expect(text).not.toContain('migrate each')
  })

  it('a plain word counts only while rare in scope', () => {
    const lines: GrepLine[] = ['a', 'b', 'c', 'd'].map((p) => ({ path: `src/${p}.ts`, line: 1, text: 'monthly invoice' }))
    expect(sweep(decision('Bill monthly.', 'x') as never, decision('Bill in arrears.', 'x') as never, () => lines)).toEqual({ sites: [], files: 0, absent: [{ text: 'arrears', key: 'arrears', cls: 'word' }] })
  })

  it('honours guard scope and its exemptions — a legacy path is never a site', () => {
    const inScope = sweepScope(decision('a', 'b', 'path:src/**,!src/legacy/**'), decision('a', 'b'))
    expect([inScope('src/a.ts'), inScope('src/legacy/a.ts'), inScope('lib/a.ts'), inScope('.sofar/x')]).toEqual([true, false, false, false])
    const all = sweepScope(decision('a', 'b'), decision('a', 'b'))
    expect([all('lib/a.ts'), all('.sofar/initiatives/x/events.jsonl')]).toEqual([true, false])
  })

  it('parses git grep -n -z output', () => {
    expect(parseGrep('src/a.ts\x0012\x00const x = 1\nb c.ts\x003\x00y\n')).toEqual([
      { path: 'src/a.ts', line: 12, text: 'const x = 1' },
      { path: 'b c.ts', line: 3, text: 'y' },
    ])
  })
})

function gitRepo(): Fixture {
  const f = fx()
  rmSync(join(f.root, '.git'), { recursive: true, force: true })
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: f.root })
  return f
}

describe('A6 sweep, through git', () => {
  it('rides a Stop block that exists, until `sofar migrated` answers it', () => {
    const f = gitRepo()
    mkdirSync(join(f.root, 'src'), { recursive: true })
    writeFileSync(join(f.root, 'src/retry.ts'), 'export const SCHEDULE = ["24h", "72h", "168h"]\n')
    emit(f.root, f.slug, 'S', 'session_started', { tool: 'claude-code' }, '2026-01-01T00:00:00.000Z')
    emit(f.root, f.slug, 'S', 'decision_logged', { chose: 'retries at 24h, 72h, 168h', over: 'none', because: 'b', rule: 'Retry at +1, +3, +7 days.' }, '2026-01-01T00:00:01.000Z')
    emit(f.root, f.slug, 'S', 'decision_logged', { chose: 'retries at 48h, 120h, 216h', over: 'the old schedule', because: 'b', rule: 'Retry at +2, +5, +9 days.', supersedes: 'D1' }, '2026-01-01T00:00:02.000Z')
    const stop = handleStop(f.root, JSON.stringify({ session_id: 'S', hook_event_name: 'Stop' }))
    expect(stop.exitCode).toBe(2)
    expect(stop.stderr).toContain('replaced D1·')
    expect(stop.stderr).toContain('  src/retry.ts:1: export const SCHEDULE = ["24h", "72h", "168h"]')
    expect(stop.stderr).toContain("none of D2·")
    process.env.SOFAR_SWEEP = 'off'
    expect(handleStop(f.root, JSON.stringify({ session_id: 'S', hook_event_name: 'Stop' })).stderr).not.toContain('replaced D1·')
    delete process.env.SOFAR_SWEEP
    const answered = runMigrated(f.root, 'D2', { note: 'retry.ts keeps the old schedule for legacy invoices' })
    expect(answered.exitCode).toBe(0)
    const after = foldLog(f.eventsPath).state
    expect(after.decisions[1]!.migrated).toBe(true)
    expect(handleStop(f.root, JSON.stringify({ session_id: 'S', hook_event_name: 'Stop' })).stderr).not.toContain('replaced D1·')
    expect(runMigrated(f.root, 'D1').stderr).toContain('replaced nothing')
    const tail = readFileSync(f.eventsPath, 'utf8').trim().split('\n').at(-1)!
    expect(JSON.parse(tail)).toMatchObject({ type: 'decision_migrated', payload: { decision: 'D2', note: 'retry.ts keeps the old schedule for legacy invoices' } })
  })

  it('speaks in the write result that took the link, as `sweep`', () => {
    const f = gitRepo()
    writeFileSync(join(f.root, 'cache.ts'), 'export const TTL = "TTL_30D"\n')
    emit(f.root, f.slug, 'S', 'decision_logged', { chose: 'TTL_30D', over: 'none', because: 'b', rule: 'Cache for TTL_30D.' })
    const out = runAppend(f.root, {
      type: 'decision_logged',
      payload: JSON.stringify({ chose: 'TTL_14D', over: 'a month', because: 'b', rule: 'Cache for TTL_14D.', supersedes: 'D1' }),
      session: 'S',
      source: 'claude-code',
      actor: 'agent',
    })
    const result = JSON.parse(out.stdout) as { retires?: string; sweep?: string[] }
    expect(result.retires).toContain('D1·')
    expect(result.sweep?.join('\n')).toContain('  cache.ts:1: export const TTL = "TTL_30D"')
    expect(result.sweep?.join('\n')).toContain("none of D2·")
  })

  it('never makes a Stop block of its own', () => {
    const f = gitRepo()
    writeFileSync(join(f.root, 'a.ts'), 'const X = "24h"\n')
    emit(f.root, f.slug, 'S', 'session_started', { tool: 'claude-code' }, '2026-01-01T00:00:00.000Z')
    emit(f.root, f.slug, 'S', 'decision_logged', { chose: '24h', over: 'none', because: 'b', rule: 'Retry daily, 24h.' }, '2026-01-01T00:00:01.000Z')
    emit(f.root, f.slug, 'S', 'decision_logged', { chose: '48h', over: 'daily', because: 'b', rule: 'Retry every 48h.', supersedes: 'D1' }, '2026-01-01T00:00:02.000Z')
    emit(f.root, f.slug, 'S', 'session_ended', { summary: 's', next_action: 'n' }, '2026-01-01T00:00:03.000Z')
    expect(handleStop(f.root, JSON.stringify({ session_id: 'S', hook_event_name: 'Stop' })).exitCode).toBe(0)
  })
})
