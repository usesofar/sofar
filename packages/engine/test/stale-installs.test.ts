import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runDoctor } from '../src/cli/doctor'
import { findGlobalInstalls, fixFor, staleInstallFindings } from '../src/cli/stale-installs'

// quieter-layer 2.5: fake machine trees, so nothing here reads the
// developer's own PATH or version managers.
const posix = process.platform !== 'win32'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'sofar-stale-installs-')))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))
let seq = 0

/** A global sofar.sh under an npm prefix, with its bin links; returns the cli.js. */
function install(prefix: string, version: string): string {
  const pkg = join(prefix, 'lib', 'node_modules', 'sofar.sh')
  mkdirSync(join(pkg, 'dist'), { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'sofar.sh', version }))
  writeFileSync(join(pkg, 'dist', 'cli.js'), '')
  mkdirSync(join(prefix, 'bin'), { recursive: true })
  symlinkSync(join(pkg, 'dist', 'cli.js'), join(prefix, 'bin', 'sofar'))
  return join(pkg, 'dist', 'cli.js')
}

function machine() {
  const root = join(scratch, `m-${seq++}`)
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  return { root, home }
}

describe.skipIf(!posix)('doctor: older global sofar.sh elsewhere (quieter-layer 2.5)', () => {
  it('the bug: fnm default v24 holds 0.41.0, the shell runs v26 0.42.0, ~/.local/bin links to the default', () => {
    const { home } = machine()
    const fnm = join(home, '.local', 'share', 'fnm')
    const v24 = join(fnm, 'node-versions', 'v24.21.0', 'installation')
    const v26 = join(fnm, 'node-versions', 'v26.13.0', 'installation')
    install(v24, '0.41.0')
    const self = install(v26, '0.42.0')
    mkdirSync(join(fnm, 'aliases'), { recursive: true })
    symlinkSync(join(fnm, 'node-versions', 'v24.21.0', 'installation'), join(fnm, 'aliases', 'default'))
    mkdirSync(join(home, '.local', 'bin'), { recursive: true })
    symlinkSync(join(fnm, 'aliases', 'default', 'bin', 'sofar'), join(home, '.local', 'bin', 'sofar'))

    const findings = staleInstallFindings({
      env: { PATH: `${join(v26, 'bin')}:/usr/bin` },
      home,
      platform: 'darwin', systemPrefixes: [],
      selfPath: self,
      currentVersion: '0.42.0',
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.level).toBe('warn')
    expect(findings[0]!.text).toBe(
      'older sofar 0.41.0 at ~/.local/share/fnm/node-versions/v24.21.0/installation/lib/node_modules/sofar.sh (running 0.42.0) — hooks reach it via ~/.local/bin',
    )
    expect(findings[0]!.hint).toBe(`run \`npm i -g --prefix "${v24}" sofar.sh@0.42.0\``)
  })

  it('every manager layout is found; same or newer versions and the running install never warn', () => {
    const { root, home } = machine()
    const self = install(join(home, '.nvm', 'versions', 'node', 'v22.0.0'), '0.42.0')
    install(join(home, '.nvm', 'versions', 'node', 'v20.0.0'), '0.40.0')
    install(join(home, '.asdf', 'installs', 'nodejs', '20.1.0'), '0.39.0')
    install(join(home, '.local', 'share', 'mise', 'installs', 'node', '24.0.0'), '0.42.0')
    install(join(home, '.volta', 'tools', 'image', 'packages', 'sofar.sh'), '0.38.0')
    install(join(root, 'custom-fnm', 'node-versions', 'v18', 'installation'), '0.43.0')
    const onPath = join(root, 'elsewhere')
    install(onPath, '0.37.0')

    const env = { PATH: `${join(onPath, 'bin')}:${join(home, '.nvm', 'versions', 'node', 'v22.0.0', 'bin')}`, FNM_DIR: join(root, 'custom-fnm') }
    const all = findGlobalInstalls({ env, home, platform: 'darwin', systemPrefixes: [], selfPath: self })
    expect(all.map((i) => i.version).sort()).toEqual(['0.37.0', '0.38.0', '0.39.0', '0.40.0', '0.42.0', '0.43.0'])
    expect(all.find((i) => i.version === '0.37.0')!.reachedBy).toEqual(['the first `sofar` on PATH'])

    const warns = staleInstallFindings({ env, home, platform: 'darwin', systemPrefixes: [], selfPath: self, currentVersion: '0.42.0' })
    expect(warns.map((f) => f.level)).toEqual(['warn', 'warn', 'warn', 'warn'])
    expect(warns.map((f) => /older sofar (\S+)/.exec(f.text)![1]).sort()).toEqual(['0.37.0', '0.38.0', '0.39.0', '0.40.0'])
    expect(warns.find((f) => f.text.includes('0.38.0'))!.hint).toBe('run `volta install sofar.sh@0.42.0`')
  })

  it('one ok line when nothing is older; a prerelease build fixes to @latest', () => {
    const { home } = machine()
    const self = install(join(home, '.nvm', 'versions', 'node', 'v22.0.0'), '0.42.0')
    expect(staleInstallFindings({ env: {}, home, platform: 'darwin', systemPrefixes: [], selfPath: self, currentVersion: '0.42.0' })).toEqual([
      { level: 'ok', text: 'other sofar installs: none found' },
    ])
    install(join(home, '.nvm', 'versions', 'node', 'v20.0.0'), '0.42.0')
    expect(staleInstallFindings({ env: {}, home, platform: 'darwin', systemPrefixes: [], selfPath: self, currentVersion: '0.42.0' })).toEqual([
      { level: 'ok', text: 'other sofar installs: 1 found, none older than 0.42.0' },
    ])
    expect(fixFor({ dir: '/p/lib/node_modules/sofar.sh', version: '0.41.0', prefix: '/p', reachedBy: [] }, '0.43.0-dev+trunk')).toBe(
      'npm i -g --prefix "/p" sofar.sh@latest',
    )
  })

  it('skipped from a source checkout, and a broken tree never throws', () => {
    const { root, home } = machine()
    expect(staleInstallFindings({ env: {}, home, systemPrefixes: [], selfPath: '/src/sofar/packages/engine/dist/cli.js', currentVersion: '0.42.0' })).toEqual([
      { level: 'ok', text: 'other sofar installs: not checked from a source checkout' },
    ])
    const bad = join(home, '.nvm', 'versions', 'node', 'v1', 'lib', 'node_modules', 'sofar.sh')
    mkdirSync(bad, { recursive: true })
    writeFileSync(join(bad, 'package.json'), '{not json')
    mkdirSync(join(root, 'bin'), { recursive: true })
    symlinkSync(join(root, 'nowhere'), join(root, 'bin', 'sofar'))
    expect(findGlobalInstalls({ env: { PATH: join(root, 'bin') }, home, platform: 'darwin', systemPrefixes: [] })).toEqual([])
  })

  it('doctor prints the WARN under Wiring integrity, with --explain other-installs', () => {
    const { root, home } = machine()
    const repo = join(root, 'repo')
    mkdirSync(join(repo, '.sofar', 'initiatives'), { recursive: true })
    const self = install(join(home, '.nvm', 'versions', 'node', 'v22.0.0'), '9.9.9')
    install(join(home, '.nvm', 'versions', 'node', 'v20.0.0'), '0.1.0')
    const out = runDoctor(repo, { installs: { env: {}, home, platform: 'darwin', systemPrefixes: [], selfPath: self } }).stdout
    expect(out).toContain('older sofar 0.1.0 at ~/.nvm/versions/node/v20.0.0/lib/node_modules/sofar.sh')
    const json = JSON.parse(runDoctor(repo, { json: true, installs: { env: {}, home, platform: 'darwin', systemPrefixes: [], selfPath: self } }).stdout)
    expect(JSON.stringify(json)).toContain('"other-installs"')
  })
})
