import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, delimiter as hostDelimiter, dirname, join, sep } from 'node:path'
import { homedir } from 'node:os'
import { isNewer } from './update-check'

/**
 * Other global sofar.sh installs on this machine (quieter-layer 2.5). Two
 * Node installs each holding a global sofar.sh is ordinary under fnm, nvm,
 * volta, asdf, mise or Homebrew, and a hook resolves `sofar` through
 * whichever one its PATH or a ~/.local/bin link reaches — not the one the
 * operator upgraded. An older copy there runs the old engine on every hook,
 * silently. This finds them by reading package.json files at the layouts
 * npm and those managers use: no network, no npm, no child process, and a
 * bounded number of directory reads, so doctor stays quick.
 */

const PACKAGE = 'sofar.sh'
/** Bins whose links are followed: the CLI and the native core shim. */
const BINS = ['sofar', 'sofar.sh', 'sofar-core', 'sofar.cmd']
/** Version dirs read per manager — the bound that keeps the scan cheap. */
export const MAX_VERSIONS_PER_MANAGER = 32
/**
 * Homebrew's prefixes per platform — /usr/local is also npm's classic global
 * prefix. Linuxbrew's is Linux-only: /home is an autofs mount on macOS, where
 * one lookup under it costs ~20 ms.
 */
function systemPrefixes(platform: string): string[] {
  if (platform === 'darwin') return ['/opt/homebrew', '/usr/local']
  if (platform === 'linux') return ['/home/linuxbrew/.linuxbrew', '/usr/local']
  return []
}
/** PATH entries looked at. */
export const MAX_PATH_ENTRIES = 64

export interface InstallProbe {
  env?: Record<string, string | undefined>
  home?: string
  platform?: string
  /** The running cli.js; its own install is never reported. */
  selfPath?: string
  currentVersion?: string
  /** Homebrew and system npm prefixes — tests only, so a fake tree never reads the real /opt/homebrew. */
  systemPrefixes?: readonly string[]
}

export interface GlobalInstall {
  /** The package directory (…/node_modules/sofar.sh), realpath. */
  dir: string
  version: string
  /** The npm prefix it lives under — what the fix installs into. */
  prefix: string
  /** Which tool manages that prefix, when the layout says so. */
  manager?: 'volta'
  /** How a hook reaches it: the first `sofar` on PATH, a ~/.local/bin link. */
  reachedBy: string[]
}

function real(path: string): string | null {
  try {
    return realpathSync.native(path)
  } catch {
    return null
  }
}

/** The enclosing …/node_modules/sofar.sh of a path inside one, else null. */
function packageDirOf(path: string): string | null {
  const parts = path.split(sep)
  for (let i = parts.length - 1; i > 0; i -= 1) {
    if (parts[i] === PACKAGE && parts[i - 1] === 'node_modules') return parts.slice(0, i + 1).join(sep)
  }
  return null
}

/** The npm prefix of a package dir: `<prefix>/lib/node_modules/…` (posix) or `<prefix>/node_modules/…` (Windows). */
function prefixOf(dir: string): string {
  const nm = dirname(dir)
  const above = dirname(nm)
  return basename(above) === 'lib' ? dirname(above) : above
}

function readVersion(dir: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown }
    return pkg.name === PACKAGE && typeof pkg.version === 'string' ? pkg.version : null
  } catch {
    return null
  }
}

/** Up to `cap` child dirs of `dir`, newest name last — never throws. */
function children(dir: string, cap = MAX_VERSIONS_PER_MANAGER): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => !n.startsWith('.'))
      .sort()
      .slice(-cap)
      .map((n) => join(dir, n))
  } catch {
    return []
  }
}

/** Both global layouts under one npm prefix. */
function underPrefix(prefix: string): string[] {
  return [join(prefix, 'lib', 'node_modules', PACKAGE), join(prefix, 'node_modules', PACKAGE)]
}

/** Every npm prefix the common Node version managers and Homebrew keep. */
function managerPrefixes(env: Record<string, string | undefined>, home: string, system: readonly string[]): string[] {
  const out: string[] = []
  const at = (v: string | undefined, fallback: string): string => (v !== undefined && v !== '' ? v : fallback)
  // fnm: <FNM_DIR>/node-versions/<v>/installation (Linux XDG default, macOS
  // Application Support, and the legacy ~/.fnm).
  for (const root of new Set([
    at(env.FNM_DIR, join(at(env.XDG_DATA_HOME, join(home, '.local', 'share')), 'fnm')),
    join(home, '.local', 'share', 'fnm'),
    join(home, 'Library', 'Application Support', 'fnm'),
    join(home, '.fnm'),
  ])) {
    for (const v of children(join(root, 'node-versions'))) out.push(join(v, 'installation'))
  }
  // nvm: <NVM_DIR>/versions/node/<v>
  out.push(...children(join(at(env.NVM_DIR, join(home, '.nvm')), 'versions', 'node')))
  // volta: a global package gets its own prefix; node images hold npm's own.
  const volta = at(env.VOLTA_HOME, join(home, '.volta'))
  out.push(join(volta, 'tools', 'image', 'packages', PACKAGE))
  out.push(...children(join(volta, 'tools', 'image', 'node')))
  // asdf and mise: installs/<plugin>/<v>
  const asdf = at(env.ASDF_DATA_DIR, join(home, '.asdf'))
  out.push(...children(join(asdf, 'installs', 'nodejs')))
  const mise = at(env.MISE_DATA_DIR, join(at(env.XDG_DATA_HOME, join(home, '.local', 'share')), 'mise'))
  out.push(...children(join(mise, 'installs', 'node')), ...children(join(mise, 'installs', 'nodejs')))
  // Homebrew's prefixes (and the classic /usr/local npm prefix), plus a
  // hand-set ~/.npm-global.
  out.push(...system, join(home, '.npm-global'))
  return out
}

/**
 * Every global sofar.sh reachable on this machine other than the running
 * one, deduplicated by realpath. Bounded: PATH entries, version dirs per
 * manager and candidates are all capped.
 */
export function findGlobalInstalls(probe: InstallProbe = {}): GlobalInstall[] {
  const env = probe.env ?? process.env
  const home = probe.home ?? env.HOME ?? homedir()
  const delimiter = probe.platform === undefined ? hostDelimiter : probe.platform === 'win32' ? ';' : ':'
  const self = probe.selfPath === undefined ? null : packageDirOf(real(probe.selfPath) ?? probe.selfPath)

  const found = new Map<string, GlobalInstall>()
  const consider = (candidate: string, via?: string): void => {
    const path = real(candidate)
    if (path === null) return
    const dir = packageDirOf(path) ?? (basename(path) === PACKAGE ? path : null)
    if (dir === null || dir === self) return
    const known = found.get(dir)
    if (known !== undefined) {
      if (via !== undefined && !known.reachedBy.includes(via)) known.reachedBy.push(via)
      return
    }
    const version = readVersion(dir)
    if (version === null) return
    const prefix = prefixOf(dir)
    found.set(dir, {
      dir,
      version,
      prefix,
      ...(prefix.split(sep).includes('.volta') ? { manager: 'volta' as const } : {}),
      reachedBy: via === undefined ? [] : [via],
    })
  }

  // ~/.local/bin links: what a hook's `sofar` resolves to when PATH has it.
  const localBin = join(home, '.local', 'bin')
  for (const bin of BINS) {
    const link = join(localBin, bin)
    if (existsSync(link)) consider(link, '~/.local/bin')
  }

  // PATH, in order: the first `sofar` found is the one a bare `sofar` runs.
  let first = true
  for (const entry of (env.PATH ?? '').split(delimiter).filter((p) => p !== '').slice(0, MAX_PATH_ENTRIES)) {
    for (const bin of BINS) {
      const link = join(entry, bin)
      if (!existsSync(link)) continue
      if (bin === 'sofar' || bin === 'sofar.cmd') {
        consider(link, first ? 'the first `sofar` on PATH' : undefined)
        first = false
      } else {
        consider(link)
      }
    }
    // A prefix's bin dir on PATH: its package, even with the bin link gone.
    for (const dir of underPrefix(basename(entry) === 'bin' ? dirname(entry) : entry)) consider(dir)
  }

  for (const prefix of managerPrefixes(env, home, probe.systemPrefixes ?? systemPrefixes(probe.platform ?? process.platform))) for (const dir of underPrefix(prefix)) consider(dir)
  return [...found.values()]
}

function tilde(path: string, home: string): string {
  return home !== '' && (path === home || path.startsWith(home + sep)) ? `~${path.slice(home.length)}` : path
}

/** The one-line fix for an older install: bring that prefix up to the running version. */
export function fixFor(install: GlobalInstall, currentVersion: string): string {
  const spec = /^\d+\.\d+\.\d+$/.test(currentVersion) ? currentVersion : 'latest'
  if (install.manager === 'volta') return `volta install ${PACKAGE}@${spec}`
  return `npm i -g --prefix "${install.prefix}" ${PACKAGE}@${spec}`
}

export interface StaleInstallFinding {
  level: 'ok' | 'warn'
  text: string
  hint?: string
}

/**
 * One WARN per global sofar.sh older than the running one, naming its path,
 * how hooks reach it and the fix; else one ok line. Skipped from a source
 * checkout: a dev build is newer than every release, so each would warn.
 */
export function staleInstallFindings(probe: InstallProbe & { currentVersion: string }): StaleInstallFinding[] {
  if (probe.selfPath !== undefined && !probe.selfPath.split(sep).includes('node_modules')) {
    return [{ level: 'ok', text: 'other sofar installs: not checked from a source checkout' }]
  }
  const installs = findGlobalInstalls(probe)
  const home = probe.home ?? (probe.env ?? process.env).HOME ?? homedir()
  const older = installs.filter((i) => isNewer(probe.currentVersion, i.version))
  if (older.length === 0) {
    return [
      {
        level: 'ok',
        text:
          installs.length === 0
            ? 'other sofar installs: none found'
            : `other sofar installs: ${installs.length} found, none older than ${probe.currentVersion}`,
      },
    ]
  }
  return older.map((i) => ({
    level: 'warn' as const,
    text: `older sofar ${i.version} at ${tilde(i.dir, home)} (running ${probe.currentVersion})${
      i.reachedBy.length > 0 ? ` — hooks reach it via ${i.reachedBy.join(', ')}` : ''
    }`,
    hint: `run \`${fixFor(i, probe.currentVersion)}\``,
  }))
}
