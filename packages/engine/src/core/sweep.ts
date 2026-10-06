import { execFileSync } from 'node:child_process'
import { parseGuard, guardMatches, type CompiledGuard } from '@sofar/schema'
import { DF_MAX, distinctiveTokens, holdsWord, shaped, tokenKeys, type Token } from './distinctive'
import type { DecisionState, InitiativeState } from './fold'
import { handleAt } from './handle'

/**
 * The supersession sweep (r4-fixes A6; 1.3 #2, N2). When a rule replaces
 * another, the record is current at once, but the code still says what the
 * old version said, and every read of such a file re-mentions it — the
 * strongest stale cue there is (round 3's L15 failed in its own planting
 * session on every arm). So, at the planting session's write result and its
 * Stop, one `git grep` over the rule's scope lists the lines that still carry
 * words only the replaced version used, and says when none of the new
 * version's own words appear anywhere it governs.
 *
 * Lines only, never a hold: a Stop block on an open migration needs a ruling
 * (R14), so the Stop line rides a block that already exists. It says CHECK,
 * never migrate — a legacy path the rule's scope excludes, or one the new
 * rule still allows, is a legitimate site (the cross-lane risk of r4-fixes 1.8), and its guard's
 * exclusions are honoured. Persisted: nothing but the `decision_migrated`
 * answer; the sites are re-derived on demand, so they never go stale.
 * `SOFAR_SWEEP=off` is its ablation arm. No model, no network.
 */

/** At most this many site lines are printed per supersession; the rest are a count. */
export const SWEEP_SITES_MAX = 5
/** At most this many tokens per side are looked for: the earliest written, which carry the rule. */
export const SWEEP_TOKENS_MAX = 12
/** At most this many supersessions are swept in one write result or Stop. */
export const SWEEP_DECISIONS_MAX = 3
const SITE_TEXT_MAX = 100
/** git grep output past this is a sweep that cannot be read, not a long list. */
const GREP_BUFFER_MAX = 16 * 1024 * 1024

export function sweepEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.SOFAR_SWEEP !== 'off'
}

/** One line `git grep -n` printed: a repo-relative path, its line number, the text. */
export interface GrepLine {
  path: string
  line: number
  text: string
}

/** Runs one whole-word, case-insensitive, fixed-string grep for `keys`; null when it cannot. */
export type Grep = (keys: readonly string[]) => GrepLine[] | null

/** The two version texts a sweep compares: the rule, then what was chosen. */
const versionText = (d: Pick<DecisionState, 'rule' | 'chose'>): string => `${d.rule ?? ''}\n${d.chose}`

/**
 * Δold and Δnew: the distinctive tokens of each version that the other one
 * never writes, as a word of any kind — earliest first, at most
 * SWEEP_TOKENS_MAX a side.
 */
export function deltaTokens(
  older: Pick<DecisionState, 'rule' | 'chose'>,
  newer: Pick<DecisionState, 'rule' | 'chose'>,
): { old: Token[]; new: Token[] } {
  const a = versionText(older)
  const b = versionText(newer)
  const inA = tokenKeys(a)
  const inB = tokenKeys(b)
  return {
    old: distinctiveTokens(a).filter((t) => !inB.has(t.key)).slice(0, SWEEP_TOKENS_MAX),
    new: distinctiveTokens(b).filter((t) => !inA.has(t.key)).slice(0, SWEEP_TOKENS_MAX),
  }
}

/**
 * The files a supersession governs: the path guards either version declared
 * (their exemptions included — a legacy path a guard leaves out is never a
 * site), else the whole tree. The record itself is never in scope.
 */
export function sweepScope(older: Pick<DecisionState, 'guard'>, newer: Pick<DecisionState, 'guard'>): (path: string) => boolean {
  const guards: CompiledGuard[] = []
  for (const spec of [newer.guard, older.guard]) {
    if (spec === undefined) continue
    const g = parseGuard(spec)
    if (g !== null && g.domain === 'path') guards.push(g)
  }
  return (path: string): boolean => {
    if (path === '.sofar' || path.startsWith('.sofar/')) return false
    return guards.length === 0 || guards.some((g) => guardMatches(g, path))
  }
}

export interface Sweep {
  /** Lines in scope still holding a word only the replaced version used, in grep order. */
  sites: GrepLine[]
  /** Distinct files among the sites. */
  files: number
  /** The new version's own words when none of them appears in scope; empty otherwise. */
  absent: Token[]
}

/**
 * Sweep one supersession. A plain word or bare number counts only while it is
 * rare in scope (in at most DF_MAX files): a common one is not a version's.
 * Null when there is nothing to look for or git cannot answer.
 */
export function sweep(older: DecisionState, newer: DecisionState, grep: Grep): Sweep | null {
  const delta = deltaTokens(older, newer)
  if (delta.old.length === 0 && delta.new.length === 0) return null
  const all = [...delta.old, ...delta.new]
  const found = grep(all.map((t) => t.key))
  if (found === null) return null
  const inScope = sweepScope(older, newer)
  const lines = found.filter((l) => inScope(l.path))
  // Which tokens each line holds, and in how many files each token appears.
  const files = new Map<string, Set<string>>()
  const holds = lines.map((l) => {
    const keys = all.filter((t) => holdsWord(l.text, t.key)).map((t) => t.key)
    for (const k of keys) {
      const set = files.get(k) ?? new Set<string>()
      set.add(l.path)
      files.set(k, set)
    }
    return keys
  })
  // Every token, shaped or not, must be rare in scope: an identifier used in
  // a dozen files is shared vocabulary, not a version's. A site needs a
  // shaped token — a plain word left in prose is a comment, not a value
  // (round 3's replay: plain-word sites tripled the noise and none of the
  // signal).
  const kept = (t: Token): boolean => (files.get(t.key)?.size ?? 0) <= DF_MAX
  const oldKeys = new Set(delta.old.filter((t) => kept(t) && shaped(t.cls)).map((t) => t.key))
  const newKept = delta.new.filter(kept)
  const sites = lines.filter((_, i) => holds[i]!.some((k) => oldKeys.has(k)))
  const absent = newKept.length > 0 && newKept.every((t) => (files.get(t.key)?.size ?? 0) === 0) ? newKept : []
  if (sites.length === 0 && absent.length === 0) return null
  return { sites, files: new Set(sites.map((s) => s.path)).size, absent }
}

/** The production grep: tracked and untracked files of the working tree, binaries skipped, the record excluded. */
export function gitGrep(rootDir: string): Grep {
  return (keys) => {
    if (keys.length === 0) return []
    let out: string
    try {
      out = execFileSync(
        'git',
        ['grep', '-n', '-I', '-i', '-w', '-F', '-z', '--untracked', '--no-color', ...keys.flatMap((k) => ['-e', k]), '--', '.', ':(exclude).sofar'],
        { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: GREP_BUFFER_MAX },
      )
    } catch (err) {
      // Exit 1 is "no line matched" — an answer, not a failure.
      const status = (err as { status?: unknown }).status
      return status === 1 ? [] : null
    }
    return parseGrep(out)
  }
}

/** `path\0line\0text` records, one per line, as `git grep -n -z` prints them. */
export function parseGrep(out: string): GrepLine[] {
  const lines: GrepLine[] = []
  for (const record of out.split('\n')) {
    const a = record.indexOf('\0')
    if (a < 0) continue
    const b = record.indexOf('\0', a + 1)
    if (b < 0) continue
    const line = Number(record.slice(a + 1, b))
    if (!Number.isInteger(line)) continue
    lines.push({ path: record.slice(0, a), line, text: record.slice(b + 1) })
  }
  return lines
}

const clipSite = (text: string): string => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > SITE_TEXT_MAX ? `${t.slice(0, SITE_TEXT_MAX - 1)}…` : t
}

/**
 * The lines one sweep speaks: the sites (at most SWEEP_SITES_MAX, then a
 * count), the absent version, and the one command that answers. Handles are
 * check-suffixed; the replaced rule's words are never quoted — only the code
 * that still carries them (re-mention brings an old value back, CICM).
 */
export function sweepLines(newHandle: string, oldHandle: string, s: Sweep): string[] {
  const lines: string[] = []
  if (s.sites.length > 0) {
    lines.push(
      `sofar: ${newHandle} replaced ${oldHandle}, and ${s.sites.length} line(s) in ${s.files} file(s) it governs still carry words only ${oldHandle} used — check each; keep a line only where ${newHandle} still allows it:`,
    )
    for (const site of s.sites.slice(0, SWEEP_SITES_MAX)) lines.push(`  ${site.path}:${site.line}: ${clipSite(site.text)}`)
    const more = s.sites.length - SWEEP_SITES_MAX
    if (more > 0) lines.push(`  …and ${more} more line(s).`)
  }
  if (s.absent.length > 0) {
    const words = s.absent
      .slice(0, 4)
      .map((t) => `\`${t.text}\``)
      .join(', ')
    lines.push(`sofar: none of ${newHandle}'s own words (${words}) appear in the files it governs — check that it is implemented.`)
  }
  lines.push(`sofar: once checked, \`sofar migrated ${newHandle}\` records it.`)
  return lines
}

/**
 * The supersession a decision made, when it took: the ordinal it retired.
 * Null for a decision that names nothing, or whose link the fold refused.
 */
export function retiredBy(state: InitiativeState, ordinal: number): number | null {
  const d = state.decisions[ordinal - 1]
  if (d?.supersedes === undefined) return null
  const k = Number(/^D([1-9][0-9]*)$/.exec(d.supersedes)?.[1] ?? 0)
  const target = state.decisions[k - 1]
  return target !== undefined && k < ordinal && target.superseded_by === ordinal ? k : null
}

/** Sweep the supersessions `ordinals` made and render them, in order, unanswered ones only. */
export function sweepSupersessions(state: InitiativeState, ordinals: readonly number[], grep: Grep): string[] {
  const lines: string[] = []
  let swept = 0
  for (const n of ordinals) {
    if (swept >= SWEEP_DECISIONS_MAX) break
    const newer = state.decisions[n - 1]
    const k = retiredBy(state, n)
    if (newer === undefined || k === null || newer.migrated === true) continue
    const s = sweep(state.decisions[k - 1]!, newer, grep)
    swept += 1
    if (s !== null) lines.push(...sweepLines(handleAt(state.decisions, n), handleAt(state.decisions, k), s))
  }
  return lines
}

/** The write result's sweep for decisions a write just linked, best-effort: a failure says nothing. */
export function writeSweep(rootDir: string, state: InitiativeState, ordinals: readonly number[]): string[] {
  if (!sweepEnabled() || ordinals.length === 0) return []
  try {
    return sweepSupersessions(state, ordinals, gitGrep(rootDir))
  } catch {
    return []
  }
}

/**
 * Stop's sweep (rides an existing block, never makes one): the supersessions
 * logged since this session began, newest first, that no `sofar migrated`
 * answered.
 */
export function stopSweepLines(rootDir: string, state: InitiativeState, sessionStarted: string): string[] {
  if (!sweepEnabled()) return []
  try {
    const ordinals: number[] = []
    for (let n = state.decisions.length; n >= 1; n--) {
      const d = state.decisions[n - 1]!
      if (d.ts < sessionStarted) continue
      if (d.migrated !== true && retiredBy(state, n) !== null) ordinals.push(n)
    }
    return ordinals.length === 0 ? [] : sweepSupersessions(state, ordinals, gitGrep(rootDir))
  } catch {
    return []
  }
}
