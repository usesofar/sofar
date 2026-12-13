import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from './atomic'
import type { InitiativeState } from './fold'
import { ensureIndexDir, indexDir } from './index-store'

/**
 * What a session's last SessionStart injection showed of its record
 * (quieter-layer 2.2): the decisions, tasks, phases and memories as they
 * stood. On `compact` and `resume` the digest re-injects only what changed
 * against this, plus what must be restated (the standing constraints and the
 * next action, quieter-layer D2), instead of the whole block again.
 *
 * Derived index, like the told set: disposable in the safe direction. A lost,
 * corrupt or foreign snapshot (another record, another version) means the
 * session gets the FULL digest, never a delta against the wrong base.
 */

const INJECTED_DIR = 'injected'
const INJECTED_VERSION = 1

export interface InjectionSnapshot {
  slug: string
  /** Envelope ids of every decision, in log order. */
  decisions: string[]
  /** [task id, status] in plan order. */
  tasks: Array<[string, string]>
  /** [phase name, status] in plan order. */
  phases: Array<[string, string]>
  /** How many memories the record held. */
  memories: number
}

function injectedFile(sofarDir: string, session: string): string {
  return join(indexDir(sofarDir), INJECTED_DIR, `${session.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
}

/** The snapshot of `state` an injection leaves behind. */
export function snapshotOf(state: InitiativeState): InjectionSnapshot {
  return {
    slug: state.slug,
    decisions: state.decisions.map((d) => d.id),
    tasks: state.phases.flatMap((p) => p.tasks.map((t): [string, string] => [t.id, t.status])),
    phases: state.phases.map((p): [string, string] => [p.name, p.status]),
    memories: state.memories.length,
  }
}

const pairs = (v: unknown): v is Array<[string, string]> =>
  Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && typeof p[1] === 'string')

/** The session's last snapshot for `slug`, or null (none, unreadable, another record's). */
export function readInjected(sofarDir: string, session: string, slug: string): InjectionSnapshot | null {
  if (session === 'cli') return null
  try {
    const raw = JSON.parse(readFileSync(injectedFile(sofarDir, session), 'utf8')) as Record<string, unknown>
    if (raw.v !== INJECTED_VERSION || raw.slug !== slug) return null
    const { decisions, tasks, phases, memories } = raw
    if (!Array.isArray(decisions) || !decisions.every((d) => typeof d === 'string')) return null
    if (!pairs(tasks) || !pairs(phases) || typeof memories !== 'number') return null
    return { slug, decisions: decisions as string[], tasks, phases, memories }
  } catch {
    return null
  }
}

/** Leave the snapshot of what this injection showed. Silent on failure: the cost is one full digest. */
export function writeInjected(sofarDir: string, session: string, snapshot: InjectionSnapshot): void {
  if (session === 'cli') return
  try {
    ensureIndexDir(sofarDir)
    mkdirSync(join(indexDir(sofarDir), INJECTED_DIR), { recursive: true })
    const { slug, decisions, tasks, phases, memories } = snapshot
    writeFileAtomic(injectedFile(sofarDir, session), `${JSON.stringify({ v: INJECTED_VERSION, slug, decisions, tasks, phases, memories })}\n`)
  } catch {
    // See the header: a snapshot that cannot be written costs one full digest.
  }
}
