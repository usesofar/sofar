// quieter-layer 2.1 (the digest scoped to the session's work) and 2.2 (the
// re-injection on compact/resume): the BEARING and RE-INJECTION paragraphs of
// SPEC §Digest composition.
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { makeEvent } from '../src/core/envelope'
import { emptyState } from '../src/core/fold'
import { appendEvent } from '../src/core/log'
import { lexicalCounts } from '../src/core/lexicon'
import { readInjected, snapshotOf, writeInjected } from '../src/core/injected'
import { readTold } from '../src/core/told'
import { handleSessionStart } from '../src/cli/event'
import { bearingMask, ruleBearsOnFiles, scopeRepoMemory } from '../src/projections/templates/shared'
import { scopeLine } from '../src/projections/templates/status'
import { makeRepoFixture, type Fixture } from './helpers/mcp'

const roots: string[] = []
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

function fx(): Fixture {
  const f = makeRepoFixture({ slug: 'trips' })
  roots.push(f.root)
  return f
}

function emit(f: Fixture, type: string, payload: Record<string, unknown>): void {
  mkdirSync(f.initiativeDir, { recursive: true })
  appendEvent(f.eventsPath, makeEvent({ initiative: f.slug, session: 'author', source: 'claude-code', actor: 'agent', type, payload }))
}

const start = (f: Fixture, source: string, session = 'sess-1'): string => {
  const out = handleSessionStart(f.root, JSON.stringify({ session_id: session, hook_event_name: 'SessionStart', source, cwd: f.root })).stdout
  return (JSON.parse(out) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext
}

describe('bearing (2.1)', () => {
  const focus = new Set(Object.keys(lexicalCounts('Undo a trip delete')))

  it('two rare focus terms bear; one does not; a term every candidate shares is not rare', () => {
    expect(bearingMask(['Never delete a trip.', 'A trip is shared.'], focus, [false, false])).toEqual([true, false])
    const common = Array.from({ length: 10 }, (_, i) => `Trip delete rule ${i}.`)
    expect(bearingMask(common, focus, common.map(() => false)).every((b) => !b)).toBe(true)
    expect(bearingMask(['x'], focus, [true])).toEqual([true])
  })

  it('a path guard or a mention matching a focus file bears; no files, nothing bears on files', () => {
    const r = { id: 'x', initiative: 'o', ordinal: 1, ts: 't', rule: 'r' }
    expect(ruleBearsOnFiles({ ...r, guard: 'path:src/trips/**' }, ['src/trips/a.ts'])).toBe(true)
    expect(ruleBearsOnFiles({ ...r, mentions: ['src/trips/'] }, ['src/trips/a.ts'])).toBe(true)
    expect(ruleBearsOnFiles({ ...r, mentions: ['src/trips/a.ts'] }, ['src/trips/a.ts'])).toBe(true)
    expect(ruleBearsOnFiles({ ...r, mentions: ['src/trip'] }, ['src/trips/a.ts'])).toBe(false)
    expect(ruleBearsOnFiles({ ...r, guard: 'path:src/trips/**' }, [])).toBe(false)
  })

  it('repo memory keeps the bearing entries under their headings, and counts the rest', () => {
    const text = ['# Repo memory', '', '## Trips', '- Undo a trip delete from the log.', '- Unrelated lore.', '## Other', '- More lore.'].join('\n')
    const scoped = scopeRepoMemory(text, focus, [])
    expect(scoped.kept).toBe(1)
    expect(scoped.total).toBe(3)
    expect(scoped.text).toContain('## Trips\n- Undo a trip delete from the log.')
    expect(scoped.text).not.toContain('lore')
  })

  it('the scope line is one line, and absent when nothing is hidden', () => {
    expect(scopeLine('1.1', 3, 2, 9)).toBe('Not shown, scoped to 1.1: 3 rules from other records (`sofar find <words>`) and 2 of 9 repo-memory notes (.sofar/repo.md).')
    expect(scopeLine(null, 1, 0, 0)).toBe('Not shown, scoped to this work: 1 rule from other records (`sofar find <words>`).')
    expect(scopeLine('1.1', 0, 0, 4)).toBeNull()
  })
})

describe('the injection snapshot (2.2)', () => {
  it('round-trips per session and record; cli, another record and garbage read as none', () => {
    const f = fx()
    const sofar = join(f.root, '.sofar')
    const snap = snapshotOf({ ...emptyState(), slug: 'trips' })
    writeInjected(sofar, 'sess-1', snap)
    expect(readInjected(sofar, 'sess-1', 'trips')).toEqual(snap)
    expect(readInjected(sofar, 'sess-1', 'other')).toBeNull()
    expect(readInjected(sofar, 'sess-2', 'trips')).toBeNull()
    writeInjected(sofar, 'cli', snap)
    expect(existsSync(join(sofar, '.index', 'injected', 'cli.json'))).toBe(false)
  })
})

describe('compact and resume re-inject what changed (2.2, D2)', () => {
  it('startup is whole; compact after it carries the change, the next action and the constraints, and points at sofar status', () => {
    const f = fx()
    emit(f, 'decision_logged', { chose: 'IANA zones', over: 'UTC', because: 'b', rule: 'Decide today in the city zone.' })
    emit(f, 'session_ended', { summary: 's', next_action: 'Build trip delete' })
    const full = start(f, 'startup')
    expect(full).not.toContain('what changed since')

    const quiet = start(f, 'compact')
    expect(quiet).toContain("# Sofar status: trips — what changed since this session's last injection")
    expect(quiet).toContain("Changed since this session's last injection: nothing in the record.")
    expect(quiet).toContain('Next action: Build trip delete')
    expect(quiet).toContain('Decide today in the city zone.') // standing constraints restated verbatim
    expect(quiet).toContain('the full digest is `sofar status`')
    expect(quiet.length).toBeLessThan(full.length)

    emit(f, 'decision_logged', { chose: 'Soft delete trips', over: 'Hard delete trips', because: 'b' })
    const changed = start(f, 'compact')
    expect(changed).toMatch(/- new decision \[D2·[a-z0-9]{4}\] Soft delete trips/)
    // D9: the rejected approach that bears on the focus is restated, short form;
    // D1's (zones over UTC) bears on nothing here and stays in decisions.md.
    expect(changed).toMatch(/Rejected approaches that bear on this work — do NOT re-propose \(1 of 2\):\n- \[D2·[a-z0-9]{4}\] Hard delete trips\n/)
    expect(changed).not.toContain('UTC')

    // A different session's compact has no snapshot of its own: the whole digest.
    expect(start(f, 'compact', 'sess-2')).not.toContain('what changed since')
  })

  it('a re-injection shows no Git line, so it leaves the push state untold for the next prompt (ql-lines seeding)', () => {
    const f = fx()
    rmSync(join(f.root, '.git'), { recursive: true, force: true })
    const git = (...args: string[]): void => {
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: f.root })
    }
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'first')
    emit(f, 'session_ended', { summary: 's', next_action: 'Build trip delete' })
    const sofar = join(f.root, '.sofar')
    const full = start(f, 'startup')
    const pushed = [...readTold(sofar, 'sess-1')].some((k) => k.startsWith('push='))
    expect(full).toContain('Git: ')
    expect(pushed).toBe(true)
    const quiet = start(f, 'compact')
    expect(quiet).not.toContain('Git: ')
    expect([...readTold(sofar, 'sess-1')].some((k) => k.startsWith('push='))).toBe(false)
  })
})
