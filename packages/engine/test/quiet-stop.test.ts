import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { foldLog, sessionDebt } from '../src/core/fold'
import { DERIVED_SUMMARY_MAX, deriveWriteBack, stopQuiet } from '../src/core/inline-block'
import { askToldKey, deferAsks, readTold, takeAsks } from '../src/core/told'
import { handlePostTool, handlePostToolBatch, handleStop, handleUserPrompt, runAppend } from '../src/cli/event'
import { createToolContext, type ToolContext } from '../src/mcp/context'
import { endSession } from '../src/mcp/end-session'
import { logDecision } from '../src/mcp/log-decision'
import { startSession } from '../src/mcp/start-session'
import { updatePlan } from '../src/mcp/update-plan'

/**
 * invisible-layer 1.1 and 1.3 (D1): the quiet Stop. An interactive session's
 * Stop never holds and prints nothing; a session that owes a write-back gets
 * one derived from its final reply, and what a strict Stop would hold for
 * rides the next prompt's context once. SOFAR_STOP=strict is 0.41's hold.
 */

const roots: string[] = []
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
beforeEach(() => {
  vi.stubEnv('SOFAR_STOP', 'quiet') // the suite pins strict (vitest.config.ts)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

interface Fx {
  root: string
  ctx: ToolContext
  log: string
}

function fx(): Fx {
  const root = mkdtempSync(join(tmpdir(), 'sofar-quiet-'))
  roots.push(root)
  mkdirSync(join(root, '.git'), { recursive: true })
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  mkdirSync(join(root, '.sofar', 'initiatives', 'demo'), { recursive: true })
  writeFileSync(join(root, '.sofar', 'bindings.json'), `${JSON.stringify({ main: 'demo' })}\n`)
  const ctx = createToolContext(root)
  updatePlan(ctx, { plan: { goal: 'g', phases: [{ name: 'Phase 1', status: 'active', tasks: [{ id: '1.1', title: 'a' }] }] } })
  return { root, ctx, log: join(root, '.sofar', 'initiatives', 'demo', 'events.jsonl') }
}

/** SESSION registered on Claude Code with one edit owed. */
function owing(f: Fx, session = 'sess-a'): void {
  const append = (type: string, payload: unknown) =>
    runAppend(f.root, { type, payload: JSON.stringify(payload), session, source: 'claude-code', actor: 'agent' })
  expect(append('session_started', { tool: 'claude-code' }).exitCode).toBe(0)
  expect(append('file_touched', { path: 'src/parser.ts', op: 'edit' }).exitCode).toBe(0)
}

const fold = (f: Fx) => foldLog(f.log).state
const me = (f: Fx, session = 'sess-a') => fold(f).sessions.find((s) => s.id === session)!
const stop = (f: Fx, session: string, extra: Record<string, unknown> = {}) =>
  handleStop(f.root, JSON.stringify({ session_id: session, cwd: f.root, hook_event_name: 'Stop', stop_hook_active: false, ...extra }))
const prompt = (f: Fx, session: string, text = 'keep going') =>
  handleUserPrompt(f.root, JSON.stringify({ session_id: session, cwd: f.root, hook_event_name: 'UserPromptSubmit', prompt: text }))

const REPLY = [
  '**Quiet Stop shipped** — the hold is gone.',
  'Both engines agree.',
  '',
  '- 4,809 tests pass',
  '',
  '```ts',
  'Next: not this, it is code',
  '```',
  '',
  '→ Next: run the A/B against 0.41.0',
].join('\n')

describe('deriveWriteBack', () => {
  it('reads the first paragraph as the summary and the Next line as the next action, never fenced code', () => {
    expect(deriveWriteBack(REPLY)).toEqual({
      summary: 'Quiet Stop shipped — the hold is gone. Both engines agree.',
      next_action: 'run the A/B against 0.41.0',
    })
  })

  it('takes the line under a bare Next heading, and with no Next line the last line', () => {
    expect(deriveWriteBack('Done.\n\n**Next action:**\nship it').next_action).toBe('ship it')
    expect(deriveWriteBack('Done.\n\nNext, I looked at the logs.\nThe cache was cold.').next_action).toBe('The cache was cold.')
  })

  it('never files a sign-off as the next action, and files an offer as its step', () => {
    expect(deriveWriteBack('Wired the parser.\n\nRun `sofar init --refresh` next.\nLet me know if you need anything else!').next_action).toBe('Run `sofar init --refresh` next.')
    expect(deriveWriteBack('Done.\n\nHope this helps!').next_action).toBe('Resume from this summary')
    expect(deriveWriteBack('Done.\n\nWant me to add the Cursor hooks too?\nThanks!').next_action).toBe('add the Cursor hooks too')
    expect(deriveWriteBack('Done.\n\nWould you like me to cut the release?').next_action).toBe('cut the release')
    expect(deriveWriteBack('Done.\n\n→ Next: let me know which arm to keep\nShip 0.42.0.').next_action).toBe('Ship 0.42.0.')
    // A real question is a step, kept as asked.
    expect(deriveWriteBack('Done.\n\nShould I also migrate the Cursor hooks?').next_action).toBe('Should I also migrate the Cursor hooks?')
    expect(deriveWriteBack('Done.\n\nIf you want, I can rerun the A/B.').next_action).toBe('Resume from this summary')
  })

  it('falls back to the edits, then to a generic line, and never files an empty field', () => {
    expect(deriveWriteBack(null, ['src/a.ts', 'src/b.ts'])).toEqual({ summary: 'Edited src/a.ts, src/b.ts', next_action: 'Resume from this summary' })
    const bare = deriveWriteBack('   ')
    expect(bare.summary.length).toBeGreaterThan(0)
    expect(bare.next_action.length).toBeGreaterThan(0)
  })

  it('clips a long summary at a word boundary', () => {
    const summary = deriveWriteBack(`${'word '.repeat(400)}end`).summary
    expect(summary.length).toBeLessThanOrEqual(DERIVED_SUMMARY_MAX)
    expect(summary.endsWith('word…')).toBe(true)
  })
})

describe('the quiet Stop', () => {
  it('is the default; SOFAR_STOP=strict is the hold', () => {
    vi.stubEnv('SOFAR_STOP', '')
    expect(stopQuiet()).toBe(true)
    vi.stubEnv('SOFAR_STOP', ' Strict ')
    expect(stopQuiet()).toBe(false)
  })

  it('files a write-back derived from the final reply, holds nothing and prints nothing', () => {
    const f = fx()
    owing(f)
    expect(sessionDebt(fold(f), me(f))).toBeGreaterThan(0)
    const result = stop(f, 'sess-a', { last_assistant_message: REPLY })
    expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' })
    expect(me(f).summary).toBe('Quiet Stop shipped — the hold is gone. Both engines agree.')
    expect(me(f).next_action).toBe('run the A/B against 0.41.0')
    expect(sessionDebt(fold(f), me(f))).toBe(0)
    // Nothing more to file: a second Stop appends nothing.
    const before = readFileSync(f.log, 'utf8')
    expect(stop(f, 'sess-a', { last_assistant_message: REPLY }).exitCode).toBe(0)
    expect(readFileSync(f.log, 'utf8')).toBe(before)
  })

  it('keeps a model-authored write-back: a session that wrote one owes nothing', () => {
    const f = fx()
    startSession(f.ctx, { tool: 'claude-code', session_id: 'sess-a' })
    endSession(f.ctx, { summary: 'authored', next_action: 'authored next' })
    expect(stop(f, 'sess-a', { last_assistant_message: REPLY }).exitCode).toBe(0)
    expect(me(f).summary).toBe('authored')
  })

  it('files even a Stop another hook held: there is no loop to guard', () => {
    const f = fx()
    owing(f)
    expect(stop(f, 'sess-a', { stop_hook_active: true, last_assistant_message: REPLY }).exitCode).toBe(0)
    expect(me(f).summary).toBeDefined()
  })

  it('leaves the link ask for the next prompt, told once', () => {
    const f = fx()
    startSession(f.ctx, { tool: 'claude-code', session_id: 'sess-a' })
    logDecision(f.ctx, { chose: 'Retry failed charges three times, a day apart', over: 'Retrying every hour', because: 'the provider rate-limits retries', rule: 'Retry a failed charge at most three times, one day apart' })
    endSession(f.ctx, {
      summary: 's',
      next_action: 'n',
      decisions: [{ chose: 'Retry failed charges five times, two days apart', over: 'Three retries a day apart', because: 'finance asked for a longer window', rule: 'Retry a failed charge at most five times, two days apart' }],
    })
    expect(stop(f, 'sess-a')).toEqual({ exitCode: 0, stdout: '', stderr: '' })
    const next = prompt(f, 'sess-a').stdout
    expect(next).toContain('a rule this session filed naming nothing it replaces')
    // Told once: the same ask is not deferred again, nor repeated.
    expect(stop(f, 'sess-a').exitCode).toBe(0)
    expect(prompt(f, 'sess-a').stdout).not.toContain('naming nothing it replaces')
  })

  it('drops the write-back nudge from the prompt: the Stop files it', () => {
    const f = fx()
    owing(f)
    for (let i = 0; i < 6; i++) {
      runAppend(f.root, { type: 'file_touched', payload: JSON.stringify({ path: `src/f${i}.ts`, op: 'edit' }), session: 'sess-a', source: 'claude-code', actor: 'agent' })
    }
    expect(prompt(f, 'sess-a').stdout).not.toContain('unwritten events')
    vi.stubEnv('SOFAR_STOP', 'strict')
    expect(prompt(f, 'sess-a').stdout).toContain('unwritten events')
  })

  it('under SOFAR_STOP=strict holds the session for its write-back, as 0.41 did', () => {
    vi.stubEnv('SOFAR_STOP', 'strict')
    const f = fx()
    owing(f)
    const held = stop(f, 'sess-a', { last_assistant_message: REPLY })
    expect(held.exitCode).toBe(2)
    expect(held.stderr).toContain('sofar_end_session')
    expect(me(f).summary).toBeUndefined()
  })
})

describe('deferred asks', () => {
  it('ride one prompt, skip what the context was told, and forget on take', () => {
    const f = fx()
    const sofarDir = join(f.root, '.sofar')
    expect(deferAsks(sofarDir, 's1', ['sofar: run the suite', '', 'sofar: run the suite'])).toEqual(['sofar: run the suite'])
    // The bytes the core's defer_asks writes (told.rs pins the same).
    expect(readFileSync(join(sofarDir, '.index', 'asks', 's1.json'), 'utf8')).toBe('{"v":1,"asks":["sofar: run the suite"]}\n')
    expect(readTold(sofarDir, 's1').has(askToldKey('sofar: run the suite'))).toBe(true)
    expect(deferAsks(sofarDir, 's1', ['sofar: run the suite'])).toEqual([])
    expect(deferAsks(sofarDir, 's1', ['sofar: merge ask'])).toEqual(['sofar: merge ask'])
    expect(takeAsks(sofarDir, 's1')).toEqual(['sofar: run the suite', 'sofar: merge ask'])
    expect(takeAsks(sofarDir, 's1')).toEqual([])
    expect(deferAsks(sofarDir, 'cli', ['x'])).toEqual([])
  })
})

describe('read-time notices are off by default (invisible-layer 1.4, D1)', () => {
  function guarded(): Fx {
    const f = fx()
    mkdirSync(join(f.root, 'src'), { recursive: true })
    writeFileSync(join(f.root, 'src', 'db.ts'), 'export {}\n')
    logDecision(f.ctx, { chose: 'append migrations', over: 'rewrite', because: 'b', rule: 'Append migrations; never re-chain them.', guard: 'path:src/db.ts' })
    return f
  }
  const call = (f: Fx, tool: string, input: object) =>
    JSON.stringify({ session_id: 'sess-r', cwd: f.root, hook_event_name: 'PostToolUse', tool_name: tool, tool_input: input, tool_response: {} })
  const read = (f: Fx) => handlePostTool(f.root, call(f, 'Read', { file_path: join(f.root, 'src', 'db.ts') })).stdout

  it('a read tells nothing; the edit still tells the rule', () => {
    vi.stubEnv('SOFAR_READ_NOTICES', '')
    const f = guarded()
    expect(read(f)).toBe('')
    const edit = handlePostTool(f.root, call(f, 'Edit', { file_path: join(f.root, 'src', 'db.ts'), old_string: 'a', new_string: 'b' })).stdout
    expect(edit).toContain('Append migrations; never re-chain them.')
  })

  it('a batch of reads tells nothing either', () => {
    vi.stubEnv('SOFAR_READ_NOTICES', '')
    const f = guarded()
    const batch = handlePostToolBatch(
      f.root,
      JSON.stringify({ session_id: 'sess-r', cwd: f.root, hook_event_name: 'PostToolBatch', tool_calls: [{ tool_name: 'Read', tool_input: { file_path: join(f.root, 'src', 'db.ts') } }] }),
    )
    expect(batch.stdout ?? '').toBe('')
  })

  it('SOFAR_READ_NOTICES=on restores read-time surfacing', () => {
    vi.stubEnv('SOFAR_READ_NOTICES', 'on')
    expect(read(guarded())).toContain('Append migrations; never re-chain them.')
  })
})
