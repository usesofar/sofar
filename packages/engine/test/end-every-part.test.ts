import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { makeEvent, type EventEnvelope } from '../src/core/envelope'
import { appendEvent } from '../src/core/log'
import { runDoctor } from '../src/cli/doctor'
import { createToolContext } from '../src/mcp/context'
import { endSession } from '../src/mcp/write-back'
import { fileDerivedWriteback } from '../src/mcp/inline-writeback'
import { makeRepoFixture, type Fixture } from './helpers/mcp'

/**
 * end-every-part 1.2 — one write-back ends the session in every record it is
 * still open in. The bug: a session registered in three records wrote back in
 * its home only, the other two stayed open, and doctor graded the finished
 * session a live split (FAIL).
 */

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const SESSION = 'sess-multi'

function fx(): Fixture {
  const f = makeRepoFixture({ slug: 'alpha' })
  roots.push(f.root)
  return f
}

const logOf = (root: string, slug: string): string => join(root, '.sofar', 'initiatives', slug, 'events.jsonl')

function append(root: string, slug: string, session: string, type: string, payload: Record<string, unknown>, ts: string): void {
  mkdirSync(join(root, '.sofar', 'initiatives', slug), { recursive: true })
  const event = makeEvent({ initiative: slug, session, source: 'claude-code', actor: 'agent', type, payload })
  appendEvent(logOf(root, slug), { ...event, ts })
}

const register = (root: string, slug: string, ts: string): void => append(root, slug, SESSION, 'session_started', { tool: 'claude-code' }, ts)

function events(root: string, slug: string): EventEnvelope[] {
  const path = logOf(root, slug)
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as EventEnvelope)
}

/** beta and gamma registered first, alpha last — alpha is the home. */
function threeRecords(f: Fixture): void {
  register(f.root, 'beta', '2026-12-01T10:00:00.000Z')
  append(f.root, 'beta', 'other', 'session_started', { tool: 'claude-code' }, '2026-12-01T10:00:01.000Z')
  append(f.root, 'beta', 'other', 'session_ended', { session_id: 'other', summary: 'beta work', next_action: 'beta next' }, '2026-12-01T10:00:02.000Z')
  register(f.root, 'gamma', '2026-12-01T10:00:03.000Z')
  register(f.root, 'alpha', '2026-12-01T10:00:04.000Z')
}

const ARGS = { session_id: SESSION, summary: 'orchestrated three records', next_action: 'merge the lanes' }

describe('write-back ends the session in every record it is open in (end-every-part 1.1)', () => {
  it('closes the other records, files the write-back in the home only, and doctor reports no live split', () => {
    const f = fx()
    threeRecords(f)
    const ctx = createToolContext(f.root)

    const result = endSession(ctx, ARGS)
    expect(result.closed_elsewhere).toEqual(['beta', 'gamma'])

    const home = events(f.root, 'alpha').filter((e) => e.type === 'session_ended')
    expect(home.map((e) => e.payload)).toEqual([ARGS])
    for (const slug of ['beta', 'gamma']) {
      const closes = events(f.root, slug).filter((e) => e.type === 'session_closed')
      expect(closes).toHaveLength(1)
      expect(closes[0]!.session).toBe(SESSION)
      expect(closes[0]!.payload).toEqual({ reason: 'wrote back in alpha' })
      expect(events(f.root, slug).some((e) => e.type === 'session_ended' && e.session === SESSION)).toBe(false)
    }
    // The other record's next action is its own, not bookkeeping.
    expect(ctx.foldState('beta').current.next_action).toBe('beta next')

    const doctor = runDoctor(f.root, { history: true })
    expect(doctor.stdout).not.toContain(`FAIL  session ${SESSION}`)
    expect(doctor.stdout).toContain(`session ${SESSION} spans 3 initiatives (torn, history)`)
  })

  it('leaves a record where the session already ended, and one it never registered in, untouched', () => {
    const f = fx()
    threeRecords(f)
    append(f.root, 'gamma', SESSION, 'session_ended', { session_id: SESSION, summary: 'gamma done', next_action: 'gamma next' }, '2026-12-01T10:00:03.500Z')
    append(f.root, 'delta', 'stranger', 'session_started', { tool: 'claude-code' }, '2026-12-01T10:00:00.000Z')
    const gammaBefore = readFileSync(logOf(f.root, 'gamma'), 'utf8')
    const deltaBefore = readFileSync(logOf(f.root, 'delta'), 'utf8')

    const result = endSession(createToolContext(f.root), ARGS)
    expect(result.closed_elsewhere).toEqual(['beta'])
    expect(readFileSync(logOf(f.root, 'gamma'), 'utf8')).toBe(gammaBefore)
    expect(readFileSync(logOf(f.root, 'delta'), 'utf8')).toBe(deltaBefore)
  })

  it("leaves the home's write-back content exactly what a single-record session files", () => {
    const strip = (es: EventEnvelope[]): unknown[] => es.map((e) => ({ type: e.type, session: e.session, payload: e.payload }))
    const multi = fx()
    threeRecords(multi)
    endSession(createToolContext(multi.root), ARGS)
    const single = fx()
    register(single.root, 'alpha', '2026-12-01T10:00:04.000Z')
    const solo = endSession(createToolContext(single.root), ARGS)

    expect(solo.closed_elsewhere).toBeUndefined()
    expect(strip(events(multi.root, 'alpha'))).toEqual(strip(events(single.root, 'alpha')))
  })

  it('the Stop-derived write-back closes the other records too', () => {
    const f = fx()
    threeRecords(f)
    const ctx = createToolContext(f.root)

    fileDerivedWriteback(ctx, 'alpha', SESSION, 'Merged the three lanes.\n\nNext: release')
    expect(events(f.root, 'alpha').filter((e) => e.type === 'session_ended')).toHaveLength(1)
    for (const slug of ['beta', 'gamma']) {
      expect(events(f.root, slug).filter((e) => e.type === 'session_closed' && e.session === SESSION)).toHaveLength(1)
    }
    expect(runDoctor(f.root, { history: true }).stdout).not.toContain(`FAIL  session ${SESSION}`)

    // A second write-back finds nothing left open and appends nothing elsewhere.
    const result = endSession(ctx, ARGS)
    expect(result.closed_elsewhere).toBeUndefined()
    for (const slug of ['beta', 'gamma']) {
      expect(events(f.root, slug).filter((e) => e.type === 'session_closed')).toHaveLength(1)
    }
  })
})
