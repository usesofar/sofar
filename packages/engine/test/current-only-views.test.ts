import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { foldLog } from '../src/core/fold'
import { suffixedHandle } from '../src/core/handle'
import { replacedWithinScope, tombstones } from '../src/core/retire'
import { runFind } from '../src/cli/find'
import { runRead } from '../src/cli/read'
import { runShow } from '../src/cli/show'
import { PLAIN_CAPS as plain } from '../src/cli/statusline'
import { createToolContext, type ToolContext } from '../src/mcp/context'
import { getState } from '../src/mcp/get-state'
import { logDecision } from '../src/mcp/log-decision'
import { updatePlan } from '../src/mcp/update-plan'
import { updateTask } from '../src/mcp/update-task'
import { decisionEntry } from '../src/projections/templates/shards'

/**
 * r4-fixes A5 — current-only agent views (r4-research 1.3 #4). `sofar show`,
 * `sofar read` of a shard, the full get_state and `sofar find` print a retired
 * decision as one line naming its replacement, never its words; decisions.md
 * and the shards stay the human record; `--history` prints the entry whole; a
 * decision replaced within a narrower `path:` scope and a re-log keep their
 * words; SOFAR_RETIRE=off prints everything as before.
 */

const roots: string[] = []
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), 'sofar-a5-home-'))
  roots.push(home)
  vi.stubEnv('HOME', home)
  for (const k of ['XDG_STATE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) vi.stubEnv(k, join(home, k.toLowerCase()))
  return () => vi.unstubAllEnvs()
})

interface Fx {
  root: string
  ctx: ToolContext
  log: string
  dir: string
}

/**
 * D1 retry three times — replaced by D2 (five times), itself replaced by D7
 * (four times). D3 is scoped by `until` to task 1.1, which resolves. D4 holds
 * src/** to cents; D5 narrows it to everything but src/legacy/**, so D4 still
 * governs the legacy tree. D6 is a plain decision in force.
 */
function fx(): Fx {
  const root = mkdtempSync(join(tmpdir(), 'sofar-a5-'))
  roots.push(root)
  mkdirSync(join(root, '.git'), { recursive: true })
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  mkdirSync(join(root, '.sofar', 'initiatives', 'demo'), { recursive: true })
  writeFileSync(join(root, '.sofar', 'bindings.json'), `${JSON.stringify({ main: 'demo' })}\n`)
  const ctx = createToolContext(root)
  updatePlan(ctx, { plan: { goal: 'g', phases: [{ name: 'Phase 1', status: 'active', tasks: [{ id: '1.1', title: 'migrate the ledger' }] }] } })
  logDecision(ctx, { chose: 'retry three times', over: 'retry forever', because: 'cost', rule: 'Retry a failed charge at most three times, one day apart.', supersedes: 'none' })
  logDecision(ctx, { chose: 'retry five times', over: 'three times', because: 'the operator asked', rule: 'Retry a failed charge at most five times, one day apart.', supersedes: 'D1' })
  logDecision(ctx, { chose: 'freeze writes to the ledger table', over: 'live writes', because: 'migration', until: '1.1' })
  logDecision(ctx, { chose: 'integer cents', over: 'floats', because: 'rounding', rule: 'Store money as integer cents.', guard: 'path:src/**', supersedes: 'none' })
  logDecision(ctx, { chose: 'decimal strings', over: 'integer cents', because: 'currencies', rule: 'Store money as decimal strings, except in the legacy tree.', guard: 'path:src/**,!src/legacy/**', supersedes: 'D4' })
  logDecision(ctx, { chose: 'sqlite', over: 'postgres', because: 'local' })
  logDecision(ctx, { chose: 'retry four times', over: 'five times', because: 'the provider caps it', rule: 'Retry a failed charge at most four times, one day apart.', supersedes: 'D2' })
  updateTask(ctx, { task_id: '1.1', status: 'done', note: 'migrated' })
  const dir = join(root, '.sofar', 'initiatives', 'demo')
  return { root, ctx, log: join(dir, 'events.jsonl'), dir }
}

const H = (f: Fx, n: number): string => suffixedHandle(n, foldLog(f.log).state.decisions[n - 1]!.id)

describe('tombstones', () => {
  it('name the replacement, the live head, or the task; a narrower scope keeps its words', () => {
    const f = fx()
    const state = foldLog(f.log).state
    expect(replacedWithinScope(state, 4)).toBe(true)
    const stones = tombstones(state)
    expect([...stones.keys()]).toEqual([1, 2, 3])
    expect(stones.get(1)).toBe(`${H(f, 1)} — retired by ${H(f, 2)}; in force now: ${H(f, 7)} (history: sofar show ${H(f, 1)} --history)`)
    expect(stones.get(2)).toBe(`${H(f, 2)} — retired by ${H(f, 7)} (history: sofar show ${H(f, 2)} --history)`)
    expect(stones.get(3)).toBe(`${H(f, 3)} — retired: 1.1 resolved (history: sofar show ${H(f, 3)} --history)`)
    expect(tombstones(state, { env: { SOFAR_RETIRE: 'off' } }).size).toBe(0)
  })
})

describe('sofar show', () => {
  it('prints a retired decision as its tombstone, and whole with --history', () => {
    const f = fx()
    const state = foldLog(f.log).state
    const shown = runShow(f.root, ['D1', 'D7', 'D4'])
    expect(shown.exitCode).toBe(0)
    expect(shown.stdout).toBe(`${tombstones(state).get(1)}\n\n${decisionEntry(state, 7)}\n\n${decisionEntry(state, 4)}\n`)
    expect(shown.stdout).not.toContain('three times')
    expect(runShow(f.root, ['D1'], { history: true }).stdout).toBe(`${decisionEntry(state, 1)}\n`)
    expect(runShow(f.root, ['D1'], { initiative: 'demo' }).stdout).toContain(`--history --initiative demo)`)
    vi.stubEnv('SOFAR_RETIRE', 'off')
    expect(runShow(f.root, ['D1']).stdout).toBe(`${decisionEntry(state, 1)}\n`)
  })
})

describe('sofar read', () => {
  it('a retired decision shard reads as its tombstone; --full and a live shard as written', () => {
    const f = fx()
    const shard = (n: number): string => join(f.dir, 'decisions', `D${n}.md`)
    const state = foldLog(f.log).state
    expect(runRead(f.root, [shard(1)]).stdout).toBe(`${tombstones(state).get(1)}\n`)
    expect(runRead(f.root, [shard(1)], { full: true }).stdout).toBe(readFileSync(shard(1), 'utf8'))
    expect(runRead(f.root, [shard(4)]).stdout).toBe(readFileSync(shard(4), 'utf8'))
    // decisions.md, the human index, is unchanged and already names no retired words.
    const index = runRead(f.root, [join(f.dir, 'decisions.md')]).stdout
    expect(index).toBe(readFileSync(join(f.dir, 'decisions.md'), 'utf8'))
    expect(index).not.toContain('three times')
    // The shard on disk still holds the words: the human record.
    expect(readFileSync(shard(1), 'utf8')).toContain('three times')
  })
})

describe('sofar_get_state view "full"', () => {
  it('reduces a retired decision to its id, date, replacement and tombstone', () => {
    const f = fx()
    const state = foldLog(f.log).state
    const full = getState(f.ctx, { view: 'full' }) as { decisions: Array<Record<string, unknown>> }
    expect(full.decisions[0]).toEqual({ id: state.decisions[0]!.id, ts: state.decisions[0]!.ts, superseded_by: 2, retired: tombstones(state).get(1) })
    expect(full.decisions[2]).toEqual({ id: state.decisions[2]!.id, ts: state.decisions[2]!.ts, until: '1.1', retired: tombstones(state).get(3) })
    expect(full.decisions[3]).toEqual(state.decisions[3])
    expect(full.decisions[6]).toEqual(state.decisions[6])
    expect(JSON.stringify(full)).not.toContain('three times')
    vi.stubEnv('SOFAR_RETIRE', 'off')
    expect(getState(f.ctx, { view: 'full' })).toEqual(f.ctx.foldState('demo'))
  })
})

describe('sofar find', () => {
  it('a retired decision row carries its tombstone, never its words', () => {
    const f = fx()
    const out = runFind(f.root, 'retry failed charge', {}, plain)
    expect(out.exitCode).toBe(0)
    expect(out.stdout).toContain(`retired by ${H(f, 2)}; in force now: ${H(f, 7)} (history: sofar show ${H(f, 1)} --history --initiative demo)`)
    expect(out.stdout).not.toContain('three times')
    expect(out.stdout).toContain('four times')
    vi.stubEnv('SOFAR_RETIRE', 'off')
    expect(runFind(f.root, 'retry failed charge', {}, plain).stdout).toContain('three times')
  })
})
