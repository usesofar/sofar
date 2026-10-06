import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { handlePostTool } from '../src/cli/event'
import { fromCursor } from '../src/cli/host'
import { distinctiveTokens, holdsWord, rawTokens } from '../src/core/distinctive'
import { makeEvent } from '../src/core/envelope'
import { refreshGuards } from '../src/core/index-tier1'
import { appendEvent } from '../src/core/log'
import { editTexts, patchTexts, rejectedTokens, retiredTokens, tripwireMode } from '../src/core/tripwire'
import { makeRepoFixture, type Fixture } from './helpers/mcp'

/**
 * r4-fixes A7 (rejected/retired-token tripwire, warn only): the tokenizer it
 * shares with the sweep, the index sets, the edit-time line and its
 * suppressions.
 */

const roots: string[] = []
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const saved = { ...process.env }
afterEach(() => {
  for (const k of ['SOFAR_TRIPWIRE']) {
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

function context(stdout: string): string {
  if (stdout.length === 0) return ''
  return (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext
}

function editCall(root: string, session: string, file: string, oldString: string, newString: string): string {
  return context(
    handlePostTool(
      root,
      JSON.stringify({
        session_id: session,
        cwd: root,
        hook_event_name: 'PostToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: file, old_string: oldString, new_string: newString },
        tool_response: {},
      }),
    ).stdout,
  )
}

describe('distinctive tokens', () => {
  it('joins on . and - between word characters, and separates on everything else', () => {
    expect(rawTokens('use `past_due`, at-risk and pricesIncludeTax.').map((t) => t.text)).toEqual(['use', 'past_due', 'at-risk', 'and', 'pricesIncludeTax'])
    expect(rawTokens('`balance` col').map((t) => t.ticked)).toEqual([true, false])
  })

  it('classes by shape; plain words and bare numbers wait for a frequency test', () => {
    const got = Object.fromEntries(
      distinctiveTokens('FIFO 168h reverse_charge pricesIncludeTax money.ts at-risk 30 2 stackable never `now` e.g').map((t) => [t.text, t.cls]),
    )
    expect(got).toEqual({
      FIFO: 'acronym',
      '168h': 'mixed',
      reverse_charge: 'snake',
      pricesIncludeTax: 'camel',
      'money.ts': 'dotted',
      'at-risk': 'kebab',
      '30': 'number',
      stackable: 'word',
      now: 'ticked',
    })
  })

  it('matches whole words, case-insensitively, as git grep -w -i does', () => {
    expect(holdsWord('const TTL_DAYS = 30', '30')).toBe(true)
    expect(holdsWord('const x = 300', '30')).toBe(false)
    expect(holdsWord('isFIFO(fifo)', 'fifo')).toBe(true)
    expect(holdsWord('isfifo', 'fifo')).toBe(false)
  })
})

describe('A7 token sets', () => {
  it('rejected: shaped tokens of over that chose, rule and quote never write', () => {
    expect(rejectedTokens({ chose: 'allocate by FEFO', over: 'FIFO, or a LIFO_QUEUE', rule: 'Allocate by FEFO.' })).toEqual(['FIFO', 'LIFO_QUEUE'])
    expect(rejectedTokens({ chose: 'FEFO, not FIFO', over: 'FIFO', rule: 'FEFO' })).toEqual([])
  })

  it('retired: what the replaced version wrote (and retired) that the new one never writes', () => {
    const v1 = { chose: 'via RETRY_TABLE', rule: 'Retry at +1, +3, +7 days: 24h, 72h and 168h.' }
    const v2 = { chose: 'retry at 48h, 120h and 216h', rule: 'Retry at 48h, 120h and 216h, never before retryAfter.' }
    const r2 = retiredTokens(v1, v2)
    // The rule's words only: the chose's RETRY_TABLE describes an implementation.
    expect(r2).toEqual(['24h', '72h', '168h'])
    const v3 = { chose: 'retry at 24h then 120h', rule: 'Retry twice.' }
    expect(retiredTokens({ ...v2, retired: r2 }, v3)).toEqual(['72h', '168h', '48h', '216h', 'retryAfter'])
  })

  it('the index keeps both sets on ruled entries only, carried down a supersession chain', () => {
    const f = fx()
    emit(f.root, f.slug, 'a', 'decision_logged', { chose: 'retries at 24h, 72h, 168h', over: 'a FIXED_BACKOFF', because: 'b', rule: 'Retry at 24h, 72h, 168h.' })
    emit(f.root, f.slug, 'a', 'decision_logged', { chose: 'retries at 48h, 120h, 216h', over: 'the old 24h schedule', because: 'b', rule: 'Retry at 48h, 120h, 216h.', supersedes: 'D1' })
    emit(f.root, f.slug, 'a', 'decision_logged', { chose: 'no rule here, mentions src/a.ts', over: 'FOO_BAR', because: 'b' })
    const scoped = refreshGuards(join(f.root, '.sofar')).scoped
    expect(scoped.map((d) => [d.ordinal, d.rejected, d.retired])).toEqual([
      [1, ['FIXED_BACKOFF'], undefined],
      [2, ['24h'], ['24h', '72h', '168h']],
      [3, undefined, undefined],
    ])
  })
})

describe('A7 edit text', () => {
  it('reads Edit, MultiEdit, Write and a structured patch', () => {
    expect(editTexts({ tool_name: 'Edit', tool_input: { file_path: '/r/a.ts', old_string: 'x', new_string: 'y' } })).toEqual([{ path: '/r/a.ts', added: 'y', removed: 'x' }])
    expect(
      editTexts({ tool_name: 'MultiEdit', tool_input: { file_path: '/r/a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] } }),
    ).toEqual([{ path: '/r/a.ts', added: 'b\nd', removed: 'a\nc' }])
    expect(
      editTexts({ tool_name: 'Write', tool_input: { file_path: '/r/a.ts', content: 'all' }, tool_response: { structuredPatch: [{ lines: [' k', '-old', '+new'] }] } }),
    ).toEqual([{ path: '/r/a.ts', added: 'new', removed: 'old' }])
    expect(editTexts({ tool_name: 'Read', tool_input: { file_path: '/r/a.ts' } })).toEqual([])
  })

  it('splits an apply_patch body per file, a move writing to its destination', () => {
    const patch = ['*** Begin Patch', '*** Update File: src/a.ts', '@@', '-const A = 1', '+const A = FIFO', '*** Add File: src/b.ts', '+new file', '*** Update File: src/c.ts', '*** Move to: src/d.ts', '+moved', '*** End Patch'].join('\n')
    expect(patchTexts(patch)).toEqual([
      { path: 'src/a.ts', added: 'const A = FIFO', removed: 'const A = 1' },
      { path: 'src/b.ts', added: 'new file', removed: '' },
      { path: 'src/d.ts', added: 'moved', removed: '' },
    ])
  })
})

describe('A7 on Cursor (R18: postToolUse is the carrier)', () => {
  it('reads a StrReplace as an Edit, its path as file_path', () => {
    const hook = fromCursor({ cursor_version: '2026.10.01', conversation_id: 'c', tool_name: 'StrReplace', tool_input: { path: '/r/a.ts', old_string: 'a', new_string: 'FIFO' } })
    expect(hook.tool_name).toBe('Edit')
    expect(editTexts(hook)).toEqual([{ path: '/r/a.ts', added: 'FIFO', removed: 'a' }])
  })

  it('reads a Write with old/new strings and no content as an edit', () => {
    expect(editTexts({ tool_name: 'Write', tool_input: { file_path: '/r/a.ts', old_string: 'a', new_string: 'FIFO' } })).toEqual([{ path: '/r/a.ts', added: 'FIFO', removed: 'a' }])
  })
})

describe('A7 at PostToolUse', () => {
  const RULE = { chose: 'allocate stock by FEFO', over: 'FIFO allocation', because: 'expiry', rule: 'Stock is allocated FEFO, earliest expiry first.', quote: 'Allocate FEFO.' }

  it('names the rule and the agent\'s own token, once per session', () => {
    const f = fx()
    emit(f.root, f.slug, 'a', 'decision_logged', RULE)
    const file = join(f.root, 'src/alloc.ts')
    const out = editCall(f.root, 'S', file, 'const order = byExpiry', 'const order = FIFO')
    expect(out).toContain('this edit to src/alloc.ts adds `FIFO`, the option [D1·')
    expect(out).toContain('turned down. Its standing rule: "Stock is allocated FEFO, earliest expiry first."')
    expect(editCall(f.root, 'S', file, 'a', 'FIFO again')).not.toContain('turned down')
    expect(editCall(f.root, 'T', file, 'a', 'FIFO again')).toContain('turned down')
  })

  it('is silent when the edit also writes the rule\'s own words, or removes the token it adds', () => {
    const f = fx()
    emit(f.root, f.slug, 'a', 'decision_logged', RULE)
    const file = join(f.root, 'src/alloc.ts')
    expect(editCall(f.root, 'S', file, 'x', '// FEFO here, never FIFO')).not.toContain('turned down')
    expect(editCall(f.root, 'S2', file, 'FIFO = 1', 'FIFO = 2')).not.toContain('turned down')
  })

  it('honours the rule\'s path guard, exemptions included', () => {
    const f = fx()
    emit(f.root, f.slug, 'a', 'decision_logged', { ...RULE, guard: 'path:src/**,!src/legacy/**' })
    expect(editCall(f.root, 'S', join(f.root, 'src/legacy/old.ts'), 'x', 'FIFO')).not.toContain('turned down')
    expect(editCall(f.root, 'S', join(f.root, 'docs/notes.md'), 'x', 'FIFO')).not.toContain('turned down')
    expect(editCall(f.root, 'S', join(f.root, 'src/new.ts'), 'x', 'FIFO')).toContain('turned down')
  })

  it('names a retired token, and obeys SOFAR_TRIPWIRE', () => {
    const f = fx()
    emit(f.root, f.slug, 'a', 'decision_logged', { chose: 'a cache', over: 'NO_CACHE', because: 'b', rule: 'Cache for TTL_30D.' })
    emit(f.root, f.slug, 'a', 'decision_logged', { chose: 'a cache', over: 'a month', because: 'b', rule: 'Cache for TTL_14D.', supersedes: 'D1' })
    const file = join(f.root, 'src/cache.ts')
    process.env.SOFAR_TRIPWIRE = 'rejected'
    expect(editCall(f.root, 'A', file, 'x', 'ttl = TTL_30D')).not.toContain('replaced used')
    process.env.SOFAR_TRIPWIRE = 'off'
    expect(editCall(f.root, 'B', file, 'x', 'ttl = TTL_30D')).toBe('')
    process.env.SOFAR_TRIPWIRE = 'retired'
    expect(editCall(f.root, 'C', file, 'x', 'ttl = TTL_30D')).toContain('adds `TTL_30D`, which only a version [D2·')
    expect(tripwireMode({ SOFAR_TRIPWIRE: 'bogus' })).toBe('both')
  })

  it('never fires on the record itself', () => {
    const f = fx()
    emit(f.root, f.slug, 'a', 'decision_logged', RULE)
    expect(editCall(f.root, 'S', join(f.root, '.sofar/notes.md'), 'x', 'FIFO')).not.toContain('turned down')
  })
})
