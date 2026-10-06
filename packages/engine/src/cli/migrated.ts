import { handleAt, resolveHandle } from '../core/handle'
import { retiredBy } from '../core/sweep'
import { createToolContext, ToolError } from '../mcp/context'
import { errMessage, fail, ok, type CmdResult } from './shared'
import { renderConfirmation, renderFailure } from './new'
import { type Caps, stderrCaps, stdoutCaps } from './ui'

/**
 * `sofar migrated <D<n>>` (r4-fixes A6) — answer a supersession's sweep. The
 * write result and Stop list the lines in the new rule's scope that still
 * carry words only the replaced version used; the planting session checks
 * each (migrates it, or keeps it where the new rule allows) and says so here.
 * It appends decision_migrated with the decision's event id stamped — a merge
 * renumbers handles, never ids — and no surface sweeps that decision again.
 * Refused for a decision that replaced nothing, since there is no sweep to
 * answer; a second answer is a no-op.
 */
export function runMigrated(
  rootDir: string,
  handle: string,
  options: { initiative?: string; note?: string } = {},
  caps: Caps = stdoutCaps(),
  errCaps: Caps = stderrCaps(),
): CmdResult {
  const say = (message: string): CmdResult => fail(renderFailure(`sofar migrated: ${message}`, errCaps))
  if (!/^D[1-9][0-9]*(?:[·.][0-9a-z]{4})?$/i.test(handle.trim())) return say(`"${handle}" is not a decision handle — name one like D12`)
  const note = options.note?.trim()
  if (options.note !== undefined && (note === undefined || note.length === 0)) return say('--note must not be empty')

  const ctx = createToolContext(rootDir)
  try {
    const slug = ctx.resolveWriteInitiative(options.initiative)
    const state = ctx.foldState(slug)
    const which = resolveHandle(state.decisions, handle)
    if (which === null || !which.ok) return say(which === null ? `"${handle}" is not a decision handle — name one like D12` : which.error)
    const n = which.ordinal
    const H = (o: number): string => handleAt(state.decisions, o)
    const decision = state.decisions[n - 1]
    if (decision === undefined) return say(`${slug} has no ${H(n)}`)
    const k = retiredBy(state, n)
    if (k === null) return say(`${H(n)} replaced nothing — there is no sweep to answer`)
    if (decision.migrated === true) return ok(`${renderConfirmation([`${slug} ${H(n)} — its sweep was already answered`], caps)}\n`)
    ctx.appendAndProject(
      slug,
      'decision_migrated',
      { decision: `D${n}`, decision_id: decision.id, ...(note !== undefined ? { note } : {}) },
      { session: 'cli', source: 'cli', actor: 'agent' },
    )
    return ok(`${renderConfirmation([`${slug} ${H(n)} — sweep answered: the sites ${H(k)}'s words left were checked`], caps)}\n`)
  } catch (err) {
    if (err instanceof ToolError) return say(errMessage(err))
    throw err
  }
}
