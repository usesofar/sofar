import { guardMatches, parseGuard, type CompiledGuard } from '@sofar/schema'
import { distinctiveTokens, shaped, tokenKey, tokenKeys, type Token } from './distinctive'
import { suffixedHandle, qualifiedHandle } from './handle'
import { quoteClause } from './rule-fidelity'
import type { ScopedDecision } from './index-tier1'
import { toldKey } from './told'

/**
 * The rejected- and retired-token tripwire (r4-fixes A7; 1.3 #1, N1), warn
 * only. A rule's `over` names the option the operator turned down, and a
 * version it replaced names a value that no longer holds; nudges toward both
 * are where guarded rules broke in round 3. Every in-force rule therefore
 * carries two token sets in the derived index, computed at append time:
 *
 *   rejected — the distinctive tokens of its `over` that its chose, rule and
 *              quote never write;
 *   retired  — the distinctive tokens of every version it replaced that its
 *              own text never writes.
 *
 * At PostToolUse on an edit, a token of either set in the ADDED text, on a
 * path inside the rule's scope (its path guard, exemptions included; a rule
 * with none governs the tree), gives one line naming the rule and the token —
 * unless the same edit also adds a token of the rule's own, which is the rule
 * being implemented beside its contrast. Told once per (session, rule,
 * token); the line quotes only the agent's own token, never the old rule's
 * words. Only SHAPED tokens count (core/distinctive): a hook cannot ask git
 * how common a plain word is. It never blocks: a deny is B2's, on rules that
 * opt in. `SOFAR_TRIPWIRE=off|rejected|retired` is its ablation switch.
 */

export type TripwireMode = 'both' | 'rejected' | 'retired' | 'off'

export function tripwireMode(env: Readonly<Record<string, string | undefined>> = process.env): TripwireMode {
  const v = env.SOFAR_TRIPWIRE
  return v === 'off' || v === 'rejected' || v === 'retired' ? v : 'both'
}

/** At most this many tokens a set keeps: the earliest written. */
export const TRIPWIRE_TOKENS_MAX = 12
/** A token more of the record's decisions write (rule, chose head, over head) than this is not distinctive. */
export const TRIPWIRE_RECORD_DF_MAX = 2
/** At most this many tripwire lines one tool call speaks. */
export const TRIPWIRE_LINES_MAX = 2
/** At most this much of one edit's added (and removed) text is read, in UTF-16 units. */
export const TRIPWIRE_TEXT_MAX = 65_536
const TOKENS_PER_LINE = 3

const shapedTokens = (text: string): Token[] => distinctiveTokens(text).filter((t) => shaped(t.cls))

/** `rejected`: the shaped tokens of `over` that chose, rule and quote never write. */
export function rejectedTokens(p: { chose: string; over: string; rule?: string; quote?: string }): string[] {
  const own = tokenKeys(`${p.chose}\n${p.rule ?? ''}\n${p.quote ?? ''}`)
  return shapedTokens(p.over)
    .filter((t) => !own.has(t.key))
    .slice(0, TRIPWIRE_TOKENS_MAX)
    .map((t) => t.text)
}

/**
 * `retired`: what the replaced entry retired before, then the shaped tokens
 * of its rule — the operator's words, which carry a version's values; its
 * chose describes an implementation the new version need not restate — less
 * every word the new version writes.
 */
export function retiredTokens(
  older: { rule?: string; retired?: string[] },
  newer: { chose: string; rule?: string; quote?: string },
): string[] {
  const own = tokenKeys(`${newer.chose}\n${newer.rule ?? ''}\n${newer.quote ?? ''}`)
  const out: string[] = []
  const seen = new Set<string>()
  const candidates = [...(older.retired ?? []), ...shapedTokens(older.rule ?? '').map((t) => t.text)]
  for (const text of candidates) {
    const key = tokenKey(text)
    if (seen.has(key) || own.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= TRIPWIRE_TOKENS_MAX * 2) break
  }
  return out
}

/** One file one edit wrote: its path as the call gave it, the text it added and the text it removed. */
export interface EditText {
  path: string
  added: string
  removed: string
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** `+` and `-` lines of a structured patch (Claude Code's Edit/Write tool_response), or null when it carries none. */
function structuredPatch(response: unknown): { added: string; removed: string } | null {
  if (!isObj(response) || !Array.isArray(response.structuredPatch)) return null
  const added: string[] = []
  const removed: string[] = []
  for (const hunk of response.structuredPatch) {
    if (!isObj(hunk) || !Array.isArray(hunk.lines)) continue
    for (const line of hunk.lines) {
      if (typeof line !== 'string') continue
      if (line.startsWith('+')) added.push(line.slice(1))
      else if (line.startsWith('-')) removed.push(line.slice(1))
    }
  }
  return { added: added.join('\n'), removed: removed.join('\n') }
}

/**
 * Each file an `apply_patch` body writes, with its `+` and `-` lines — the
 * same headers `patchedFiles` reads (cli/host.ts), resolved against `cwd`
 * by the caller.
 */
export function patchTexts(patch: string): EditText[] {
  const out: EditText[] = []
  let cur: { path: string; added: string[]; removed: string[] } | null = null
  const flush = (): void => {
    const c = cur as { path: string; added: string[]; removed: string[] } | null
    if (c !== null) out.push({ path: c.path, added: c.added.join('\n'), removed: c.removed.join('\n') })
    cur = null
  }
  for (const raw of patch.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const header = /^\*\*\* (?:Add|Update|Delete) File: (.*)$/.exec(line)
    if (header !== null) {
      flush()
      const path = header[1]!.trim()
      cur = path.length > 0 ? { path, added: [], removed: [] } : null
      continue
    }
    // A move writes its lines to the destination.
    const moved = /^\*\*\* Move to: (.*)$/.exec(line)
    if (moved !== null) {
      const to = moved[1]!.trim()
      if (cur !== null && to.length > 0) cur.path = to
      continue
    }
    if (line.startsWith('*** ')) continue
    if (cur === null) continue
    if (line.startsWith('+')) cur.added.push(line.slice(1))
    else if (line.startsWith('-')) cur.removed.push(line.slice(1))
  }
  flush()
  return out
}

/**
 * What one PostToolUse edit added and removed, per file: Claude Code's Edit,
 * MultiEdit and Write (its structured patch when the response carries one),
 * and Codex's `apply_patch`. Empty for anything else.
 *
 * Cursor (R18 probe): headless cursor-agent fires postToolUse on its edit
 * tools — `StrReplace`, read as Edit with `path` aliased to `file_path`
 * (cli/host.ts), and `Write` — and that is the carrier, since afterFileEdit
 * fires but is observe-only (it injects nothing).
 */
export function editTexts(hook: Record<string, unknown>): EditText[] {
  const tool = hook.tool_name
  const input = isObj(hook.tool_input) ? hook.tool_input : {}
  if (tool === 'apply_patch') return typeof input.command === 'string' ? patchTexts(input.command) : []
  if (tool !== 'Edit' && tool !== 'MultiEdit' && tool !== 'Write') return []
  const path = input.file_path
  if (typeof path !== 'string' || path.length === 0) return []
  const patched = structuredPatch(hook.tool_response)
  if (patched !== null) return [{ path, ...patched }]
  // Cursor folds an edit into Write on some builds: old/new strings, no content.
  if (tool === 'Write' && typeof input.content !== 'string' && typeof input.new_string === 'string') {
    return [{ path, added: input.new_string, removed: str(input.old_string) }]
  }
  if (tool === 'Write') {
    const original = isObj(hook.tool_response) ? str(hook.tool_response.originalFile) : ''
    return [{ path, added: str(input.content), removed: original }]
  }
  if (tool === 'Edit') return [{ path, added: str(input.new_string), removed: str(input.old_string) }]
  const edits = Array.isArray(input.edits) ? input.edits.filter(isObj) : []
  return [{ path, added: edits.map((e) => str(e.new_string)).join('\n'), removed: edits.map((e) => str(e.old_string)).join('\n') }]
}

/** One tripwire hit: the rule, which set the tokens came from, and the agent's own tokens. */
export interface TripwireHit {
  decision: ScopedDecision
  kind: 'rejected' | 'retired'
  tokens: string[]
  /** Repo-relative path of the edit. */
  path: string
}

/**
 * The hits of one call's edits against the in-force rules, told pairs left
 * out. `rel` maps an edit's path to the repo-relative path a guard matches,
 * or null when it lies outside the repo (or in the record).
 */
export function tripwireHits(
  scoped: readonly ScopedDecision[],
  edits: readonly EditText[],
  rel: (path: string) => string | null,
  told: ReadonlySet<string>,
  mode: TripwireMode,
): TripwireHit[] {
  if (mode === 'off') return []
  const rules = scoped.filter(
    (d) => d.rule !== undefined && d.superseded_by === undefined && d.until === undefined && (d.rejected !== undefined || d.retired !== undefined),
  )
  if (rules.length === 0) return []
  // A token written by more of the record's decisions than this is common
  // vocabulary, not one rule's option: its own entry, and one more.
  let vocab: Array<Set<string>> | null = null
  const df = new Map<string, number>()
  const common = (token: string): boolean => {
    const key = tokenKey(token)
    let n = df.get(key)
    if (n === undefined) {
      vocab ??= scoped.map((d) => tokenKeys(`${d.rule ?? ''}\n${d.chose}\n${d.over}`))
      n = vocab.filter((keys) => keys.has(key)).length
      df.set(key, n)
    }
    return n > TRIPWIRE_RECORD_DF_MAX
  }
  const guards = new Map<string, CompiledGuard | null>()
  const hits: TripwireHit[] = []
  for (const edit of edits) {
    const path = rel(edit.path)
    if (path === null) continue
    const removed = tokenKeys(edit.removed.slice(0, TRIPWIRE_TEXT_MAX))
    const added = new Set([...tokenKeys(edit.added.slice(0, TRIPWIRE_TEXT_MAX))].filter((k) => !removed.has(k)))
    if (added.size === 0) continue
    for (const d of rules) {
      const sets: Array<['rejected' | 'retired', string[]]> = []
      if (mode !== 'retired' && d.rejected !== undefined) sets.push(['rejected', d.rejected])
      if (mode !== 'rejected' && d.retired !== undefined) sets.push(['retired', d.retired])
      const found = sets
        .map(([kind, tokens]) => [kind, tokens.filter((t) => added.has(tokenKey(t)) && !told.has(toldKey(d.id, tripwireSubject(t))) && !common(t))] as const)
        .find(([, tokens]) => tokens.length > 0)
      if (found === undefined) continue
      if (d.guard !== undefined) {
        if (!guards.has(d.guard)) guards.set(d.guard, parseGuard(d.guard))
        const g = guards.get(d.guard)!
        if (g === null || g.domain !== 'path' || !guardMatches(g, path)) continue
      }
      // The same edit adds one of the rule's own words: the rule is being
      // written beside its contrast, not broken.
      if (shapedTokens(`${d.rule ?? ''}\n${d.chose}`).some((t) => added.has(t.key))) continue
      hits.push({ decision: d, kind: found[0], tokens: found[1].slice(0, TOKENS_PER_LINE), path })
    }
  }
  return hits
}

/** The told-set subject of one token: the pair (rule, token) is told once a session. */
export function tripwireSubject(token: string): string {
  return `tripwire:${tokenKey(token)}`
}

function ruleText(d: ScopedDecision): string {
  const rule = (d.rule ?? '').replace(/\s+/g, ' ').trim()
  return d.quote === undefined ? `"${rule}"` : `"${rule}" — ${quoteClause(d.rule ?? '', d.quote)}`
}

/** One hit's line: the agent's own tokens, the rule's handle and its standing words. */
export function tripwireLine(hit: TripwireHit, slug: string): string {
  const d = hit.decision
  const handle = d.initiative === slug ? suffixedHandle(d.ordinal, d.id) : qualifiedHandle(d.initiative, d.ordinal, d.id)
  const words = hit.tokens.map((t) => `\`${t}\``).join(', ')
  const what = hit.kind === 'rejected' ? `the option [${handle}] turned down` : `which only a version [${handle}] replaced used`
  return `sofar: this edit to ${hit.path} adds ${words}, ${what}. Its standing rule: ${ruleText(d)}. If the work must change it, file a rule that supersedes ${handle}.`
}
