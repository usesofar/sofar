// The A/B behind invisible-layer 1.6 (D1): the same scripted Claude Code
// sessions through each arm's real hook shims, with settings.json as that
// arm's own `sofar init` wrote it, matchers and `async` honoured the way
// Claude Code honours them. Calls no model: a Stop hold is answered by the
// write-back a model would file (`sofar event append … session_ended`), or a
// re-run of the suite it asked for, then a second Stop with
// stop_hook_active.
//
// Run: npm run build && cargo build --release -p sofar-core, then
//   node scripts/invisible-layer-ab.mjs [A|B]
// Arm A is the installed release (AB_A_CLI, default `npm root -g`'s sofar.sh
// dist/cli.js; AB_A_CORE, default the activated core under XDG_DATA_HOME);
// arm B is this checkout (AB_B_CLI, AB_B_CORE). Run one arm per process: two
// arms back to back in one process time the second under the first's
// teardown. AB_SESSIONS (default 6) sessions of six turns each; AB_OUT names
// the directory results and logs are written to (default a temp dir).
//
// Measures, per arm: forced turns (Stop holds), model-authored write-backs,
// bytes put in front of the model per hook event, systemMessage pops,
// blocking and async hook spawns and blocking wall time per event, sessions
// left with a write-back, the CLAUDE.md protocol block's bytes, and the MCP
// tools Claude Code loads up front (`anthropic/alwaysLoad`) with their bytes.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const REPO = join(fileURLToPath(import.meta.url), '..', '..')
const XDG = process.env.XDG_DATA_HOME?.startsWith('/') ? process.env.XDG_DATA_HOME : join(homedir(), '.local', 'share')
const globalRoot = () => spawnSync('npm', ['root', '-g'], { encoding: 'utf8' }).stdout.trim()
const SCRATCH = process.env.AB_OUT ?? mkdtempSync(join(tmpdir(), 'sofar-ab-out-'))
const ARMS = {
  'A-installed': {
    cli: process.env.AB_A_CLI ?? join(globalRoot(), 'sofar.sh', 'dist', 'cli.js'),
    core: process.env.AB_A_CORE ?? join(XDG, 'sofar', 'core', 'current', 'sofar-core'),
  },
  'B-checkout': {
    cli: process.env.AB_B_CLI ?? join(REPO, 'packages', 'engine', 'dist', 'cli.js'),
    core: process.env.AB_B_CORE ?? join(REPO, 'target', 'release', 'sofar-core'),
  },
}
const SESSIONS = Number(process.env.AB_SESSIONS ?? 6)
const TURNS = ['work', 'question', 'work', 'work-untested', 'question', 'work']

function sh(cmd, args, opts) {
  const t0 = performance.now()
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts })
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', ms: performance.now() - t0 }
}

function setupArm(name, arm) {
  const base = mkdtempSync(join(tmpdir(), `sofar-ab-${name}-`))
  const home = join(base, 'home'), repo = join(base, 'repo'), bin = join(base, 'bin')
  for (const d of [home, repo, bin, join(repo, 'src'), join(repo, 'test')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(bin, 'sofar'), `#!/bin/sh\nexec node ${JSON.stringify(arm.cli)} "$@"\n`, { mode: 0o755 })
  const env = {
    PATH: `${bin}:${process.env.PATH}`, HOME: home, XDG_DATA_HOME: join(home, 'xdg'),
    SOFAR_CORE: arm.core, SOFAR_CLI: arm.cli, CLAUDE_PROJECT_DIR: repo,
    GIT_AUTHOR_NAME: 'ab', GIT_AUTHOR_EMAIL: 'ab@example.invalid', GIT_COMMITTER_NAME: 'ab', GIT_COMMITTER_EMAIL: 'ab@example.invalid',
    LANG: 'C.UTF-8', TERM: 'dumb', SOFAR_NO_UPDATE_CHECK: '1',
  }
  for (const k of ['SOFAR_STOP', 'SOFAR_READ_NOTICES', 'SOFAR_WRITEBACK']) if (process.env[k]) env[k] = process.env[k]
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'vitest run' } }, null, 2) + '\n')
  writeFileSync(join(repo, 'src/a.ts'), 'export const a = 1\n')
  writeFileSync(join(repo, 'src/b.ts'), 'export const b = 2\n')
  writeFileSync(join(repo, 'test/a.test.ts'), "import { a } from '../src/a'\n")
  const git = (...a) => sh('git', a, { cwd: repo, env })
  git('init', '-q', '-b', 'feature-x'); git('add', '-A'); git('commit', '-qm', 'init')
  const init = sh('node', [arm.cli, 'init', '--agents', 'claude-code', '--root', repo], { cwd: repo, env })
  if (init.code !== 0) throw new Error(`${name} init failed: ${init.err}${init.out}`)
  const nw = sh('node', [arm.cli, 'new', 'demo', '--goal', 'Demo goal for the A/B replay'], { cwd: repo, env })
  if (nw.code !== 0) throw new Error(`${name} new failed: ${nw.err}${nw.out}`)
  git('add', '-A'); git('commit', '-qm', 'sofar init')
  const settings = JSON.parse(readFileSync(join(repo, '.claude/settings.json'), 'utf8'))
  const claudeMd = readFileSync(join(repo, 'CLAUDE.md'), 'utf8')
  return { base, repo, env, settings, claudeMd }
}

function entriesFor(settings, event, toolName) {
  const groups = settings.hooks?.[event] ?? []
  const out = []
  for (const g of groups) {
    const m = g.matcher
    if (toolName !== undefined && m && m !== '*' && !new RegExp(`^(?:${m})$`).test(toolName)) continue
    for (const h of g.hooks ?? []) out.push(h)
  }
  return out
}

/** What a hook's answer puts in front of the model, and in front of the operator. */
function readAnswer(event, r) {
  let model = '', operator = '', blocks = false
  if (r.code === 2) {
    blocks = event === 'Stop' || event === 'PreToolUse' || event === 'UserPromptSubmit'
    model += r.err // exit 2: stderr is fed to the model
  }
  const txt = r.out.trim()
  if (r.code === 0 && txt) {
    let j = null
    try { j = JSON.parse(txt) } catch { /* plain stdout */ }
    if (j) {
      if (j.decision === 'block') { blocks = event === 'Stop' || blocks; model += j.reason ?? '' }
      model += j.hookSpecificOutput?.additionalContext ?? ''
      if (j.hookSpecificOutput?.permissionDecisionReason) model += j.hookSpecificOutput.permissionDecisionReason
      operator += j.systemMessage ?? ''
    } else if (event === 'SessionStart' || event === 'UserPromptSubmit') {
      model += txt // plain stdout is context for these two
    }
  }
  return { model, operator, blocks }
}

function runArm(name, arm) {
  const s = setupArm(name, arm)
  const m = { spawnsBlocking: 0, spawnsAsync: 0, blockingMs: 0, forcedTurns: 0, modelWritebacks: 0, injectedBytes: 0,
    injectedByEvent: {}, msByEvent: {}, operatorPops: 0, operatorBytes: 0, stops: 0 }
  const log = []
  const fire = (event, payload, toolName) => {
    const hooks = entriesFor(s.settings, event, toolName)
    let model = '', blocks = false
    for (const h of hooks) {
      const r = sh('sh', ['-c', h.command], { cwd: s.repo, env: s.env, input: JSON.stringify({ hook_event_name: event, cwd: s.repo, transcript_path: join(s.base, 'none.jsonl'), ...payload }) })
      if (h.async) { m.spawnsAsync++; continue }
      m.spawnsBlocking++; m.blockingMs += r.ms; (m.msByEvent[event] ??= []).push(r.ms)
      const a = readAnswer(event, r)
      if (a.model) { m.injectedBytes += Buffer.byteLength(a.model); m.injectedByEvent[event] = (m.injectedByEvent[event] ?? 0) + Buffer.byteLength(a.model) }
      if (a.operator) { m.operatorPops++; m.operatorBytes += Buffer.byteLength(a.operator) }
      if (a.model || a.operator) log.push({ event, tool: toolName, code: r.code, model: a.model.slice(0, 400), operator: a.operator.slice(0, 200) })
      model += a.model; blocks ||= a.blocks
    }
    return { model, blocks }
  }
  const tool = (sid, tool_name, tool_input, tool_response) => {
    fire('PreToolUse', { session_id: sid, tool_name, tool_input }, tool_name)
    fire('PostToolUse', { session_id: sid, tool_name, tool_input, tool_response }, tool_name)
  }
  for (let i = 0; i < SESSIONS; i++) {
    const sid = `ab${i}-0000-4000-8000-${String(i).padStart(12, '0')}`
    fire('SessionStart', { session_id: sid, source: 'startup' })
    TURNS.forEach((kind, t) => {
      fire('UserPromptSubmit', { session_id: sid, prompt: `Turn ${t}: please ${kind === 'question' ? 'explain how a is used' : 'change a and keep tests green'}` })
      const batch = (calls) => { for (const c of calls) tool(sid, ...c); fire('PostToolBatch', { session_id: sid, tool_calls: calls.map(([n, inp]) => ({ tool_name: n, tool_input: inp })) }) }
      batch([['Read', { file_path: join(s.repo, 'src/a.ts') }, { type: 'text' }], ['Grep', { pattern: 'a', path: join(s.repo, 'src') }, { filenames: ['src/a.ts', 'src/b.ts'] }]])
      batch([['Read', { file_path: join(s.repo, 'src/b.ts') }, { type: 'text' }]])
      if (kind.startsWith('work')) {
        appendFileSync(join(s.repo, 'src/a.ts'), `export const a${i}_${t} = ${t}\n`)
        batch([['Edit', { file_path: join(s.repo, 'src/a.ts'), old_string: 'x', new_string: 'y' }, { filePath: join(s.repo, 'src/a.ts') }]])
        if (kind === 'work') batch([['Bash', { command: 'npm test' }, { stdout: ' Test Files  1 passed (1)\n      Tests  3 passed (3)', stderr: '', interrupted: false }]])
      }
      const reply = kind === 'question'
        ? `a is exported from src/a.ts and read by test/a.test.ts.\n\nNext: nothing to change.`
        : `**Added a${i}_${t} to src/a.ts; tests pass.**\n\n- one export added\n\n→ Next: wire a${i}_${t} into b.`
      let stop = fire('Stop', { session_id: sid, stop_hook_active: false, last_assistant_message: reply })
      m.stops++
      let loops = 0
      while (stop.blocks && loops < 3) {
        m.forcedTurns++; loops++
        if (/sofar_end_session|write back|Write back/i.test(stop.model)) {
          // The model's continuation: one sofar_end_session call (an MCP round trip).
          m.modelWritebacks++
          const wb = sh('node', [arm.cli, 'event', 'append', '--type', 'session_ended', '--session', sid, '--source', 'claude-code', '--root', s.repo, '--payload', JSON.stringify({ summary: `Turn ${t} work`, next_action: 'continue' })], { cwd: s.repo, env: s.env })
          if (wb.code !== 0) log.push({ event: 'writeback-failed', err: wb.err.slice(0, 300) })
        } else if (/test|suite|vitest|npm/i.test(stop.model)) {
          batch([['Bash', { command: 'npm test' }, { stdout: ' Test Files  1 passed (1)\n      Tests  3 passed (3)', stderr: '', interrupted: false }]])
        }
        stop = fire('Stop', { session_id: sid, stop_hook_active: true, last_assistant_message: `Done.\n\nNext: wire a${i}_${t} into b.` })
        m.stops++
      }
    })
    fire('SessionEnd', { session_id: sid, reason: 'other' })
  }
  spawnSync('sleep', ['3']) // detached filers (quiet Stop) finish
  const ev = readFileSync(join(s.repo, '.sofar/initiatives/demo/events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const ended = new Set(ev.filter((e) => e.type === 'session_ended').map((e) => e.payload?.session_id ?? e.session))
  m.sessionsWithWriteback = `${[...Array(SESSIONS).keys()].filter((i) => ended.has(`ab${i}-0000-4000-8000-${String(i).padStart(12, '0')}`)).length}/${SESSIONS}`
  m.writebackEvents = ev.filter((e) => e.type === 'session_ended').length
  m.blockingMs = Math.round(m.blockingMs)
  m.msByEvent = Object.fromEntries(Object.entries(m.msByEvent).map(([k, v]) => { const s = [...v].sort((a, b) => a - b); return [k, { n: v.length, p50: Math.round(s[s.length >> 1]), total: Math.round(v.reduce((a, b) => a + b, 0)) }] }))
  const block = s.claudeMd.slice(s.claudeMd.indexOf('## Sofar protocol'))
  m.claudeMdBlockBytes = Buffer.byteLength(block)
  m.matchers = Object.fromEntries(Object.entries(s.settings.hooks).map(([k, v]) => [k, v.map((g) => `${g.matcher ?? '*'}${g.hooks.some((h) => h.async) ? ' (async)' : ''}`).join(', ')]))
  m.alwaysLoaded = alwaysLoaded(arm, s)
  writeFileSync(join(SCRATCH, `${name}.log.json`), JSON.stringify(log, null, 1))
  writeFileSync(join(SCRATCH, `${name}.sample-summary.json`), JSON.stringify(ev.filter((e) => e.type === 'session_ended').slice(0, 4).map((e) => e.payload), null, 1))
  return m
}

/** tools/list from the arm's MCP server as Claude Code would start it: which tools skip deferral, and their schema bytes. */
function alwaysLoaded(arm, s) {
  const reqs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ab', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n'
  const r = spawnSync('node', [arm.cli, 'mcp', '--root', s.repo], { input: reqs, encoding: 'utf8', cwd: s.repo, env: { ...s.env, CLAUDE_CODE_SESSION_ID: 'ab9-0000-4000-8000-000000000009' }, timeout: 15000 })
  const lines = (r.stdout ?? '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  const list = lines.find((l) => l.id === 2)?.result?.tools ?? []
  const loaded = list.filter((t) => t._meta?.['anthropic/alwaysLoad'])
  const init = lines.find((l) => l.id === 1)?.result?.instructions ?? ''
  return { tools: loaded.map((t) => t.name), schemaBytes: loaded.reduce((n, t) => n + Buffer.byteLength(JSON.stringify(t)), 0), instructionsBytes: Buffer.byteLength(init), listed: list.length }
}

mkdirSync(SCRATCH, { recursive: true })
const only = process.argv[2]
const results = {}
for (const [name, arm] of Object.entries(ARMS)) if (!only || name.startsWith(only)) results[name] = runArm(name, arm)
writeFileSync(join(SCRATCH, 'results.json'), JSON.stringify(results, null, 1))
console.log(JSON.stringify(results, null, 1))
