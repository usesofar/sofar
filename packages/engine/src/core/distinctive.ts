/**
 * Distinctive tokens (r4-fixes A6/A7; 1.3 #1, #2): the words of a decision
 * that could only belong to one version of it, and so are worth looking for
 * in code — `pricesIncludeTax`, `past_due`, `at-risk`, `FIFO`, `168h`,
 * `2027-03-31`, a backticked `balance`.
 *
 * Deterministic and ASCII-only by construction, so the native core
 * (`distinctive.rs`) reproduces it byte for byte: a token is a run of
 * `[A-Za-z0-9_]`, where a `.` or `-` joins two such characters; every other
 * character, non-ASCII included, separates. Comparison is by the ASCII
 * lowercase key. No lexicon tuning and no model.
 *
 * A token's class decides how it may be used. The SHAPED classes (an
 * identifier's shape, a number with a unit, an acronym, a backticked word)
 * are distinctive wherever they appear: the edit-time tripwire (A7) uses only
 * these, since a hook cannot ask git how common a word is. Plain words and
 * bare numbers are distinctive only when rare in the files a rule governs
 * (`DF_MAX`), which the sweep (A6) measures from its own `git grep`.
 */

export type TokenClass = 'camel' | 'snake' | 'kebab' | 'dotted' | 'mixed' | 'acronym' | 'ticked' | 'number' | 'word'

export interface Token {
  /** As first written. */
  text: string
  /** The ASCII-lowercased comparison key. */
  key: string
  cls: TokenClass
}

/** A plain word or bare number found in more tracked files than this is common, not distinctive (1.3 #2). */
export const DF_MAX = 3

/**
 * Words too common in rules and code to name a version — English function
 * words and everyday verbs and adjectives, then the vocabulary of decisions
 * themselves. Plain words of five or more letters reach this list (a
 * backticked word, an acronym, of three or more).
 */
const STOPWORDS = new Set(
  (
    'about above according across actually added adding after again against agreed along already also although always ' +
    'among another answer anything anyway anywhere apart apply applied applies applying around asked asking aside ' +
    'available avoid avoids based basis because become becomes before began begin being below besides better ' +
    'between beyond bring brings built cannot carry carries cases cause caused causes certain change changed changes ' +
    'check checked checks clear clearly close closed comes coming consider count counted counts could create created ' +
    'creates currently decide decided decides directly doing done during each early easier easily either else ' +
    'elsewhere enough entire entirely equal especially even every everyone everything everywhere exact exactly ' +
    'example except exist existing exists expect explain explicit explicitly extra fails false fewer final finally ' +
    'first fixed follow followed following follows force forced found further given gives giving going great greater ' +
    'group happen happened happens having hence however ignore ignored including indeed inside instead itself ' +
    'keeping keeps known large later latest least leave leaves left less letting likely limit little longer looks ' +
    'lower made mainly makes making many matter matters maybe means meant might moment more most mostly moved moves ' +
    'much must name named names nearly needed needs neither never newer newly next nobody none nothing notice noted ' +
    'number often older once only onto order other others otherwise ought outside over overall owned own parts ' +
    'passed passes perhaps place placed plain point possible prefer present previous previously probably proper ' +
    'quite rather reach reached read reads ready really reason reasons recent rely remain remains remove removed ' +
    'request required requires result results return returns right same says second seems seen sense separate ' +
    'several shall short should shown shows side simple simply since single small some someone something sometimes ' +
    'soon start started starts state stated states still stop stops such suppose sure taken takes taking tells ' +
    'than thank that their theirs them themselves then there therefore these they thing things think third this ' +
    'those though three through throughout thus today together total towards tried tries truly turn turned twice ' +
    'under unless unlike until upon used useful uses using usual usually value values various very wait waits want ' +
    'wanted wants whatever when whenever where whereas wherever whether which while whole whom whose wider within ' +
    'without works world would write writes written wrong years yourself ' +
    'chose chosen choose decision decisions option options operator agent agents session sessions record records ' +
    'version versions supersede supersedes superseded replace replaces replaced default defaults allow allowed allows ' +
    'field fields always rule rules numbers'
  ).split(' '),
)

/**
 * Acronyms of protocols, formats and types that every codebase writes: they
 * name no version of anything.
 */
const COMMON_ACRONYMS = new Set(
  (
    'api get post put patch delete head options http https url uri json yaml toml xml html css csv pdf sql ' +
    'utc gmt uuid guid ascii utf cli env todo note fixme null true false text integer blob int str'
  ).split(' '),
)

/** Short English words written in capitals for emphasis. */
const EMPHASIS = new Set('all and any are but can did does for had has her his how its may nor not now off one our out she the too two use was who why yes yet you also each else even just like most must much only once same some such than that them then they this very what when will with'.split(' '))

const isWordCode = (c: number): boolean =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95

const lower = (s: string): string => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32))

/** Every raw token of `text`, in order, with whether it began inside a backtick span. */
export function rawTokens(text: string): Array<{ text: string; ticked: boolean }> {
  const out: Array<{ text: string; ticked: boolean }> = []
  let ticked = false
  let start = -1
  let startTicked = false
  const n = text.length
  for (let i = 0; i <= n; i++) {
    const c = i < n ? text.charCodeAt(i) : -1
    if (c !== -1 && isWordCode(c)) {
      if (start < 0) {
        start = i
        startTicked = ticked
      }
      continue
    }
    // A joiner between two word characters stays inside the token.
    if (start >= 0 && (c === 46 || c === 45) && i + 1 < n && isWordCode(text.charCodeAt(i + 1))) continue
    if (start >= 0) {
      out.push({ text: text.slice(start, i), ticked: startTicked })
      start = -1
    }
    if (c === 96) ticked = !ticked
    else if (c === 10) ticked = false
  }
  return out
}

/** The class of one raw token, or null when it is too short or too common to classify. */
export function classify(token: string, ticked: boolean): TokenClass | null {
  if (/^[0-9][0-9.-]*$/.test(token)) {
    // A bare number names a version only with two significant digits: `30`, `12.50`, `2027-03-31`.
    return token.replace(/[.-]/g, '').replace(/^0+/, '').length >= 2 ? 'number' : null
  }
  if (token.includes('_')) return /[A-Za-z]/.test(token) && token.replace(/_/g, '').length >= 2 ? 'snake' : null
  if (token.includes('.')) {
    const parts = token.split('.')
    return token.length >= 4 && parts.every((p) => p.length >= 2) && /[A-Za-z]/.test(token) ? 'dotted' : null
  }
  if (token.includes('-')) return /[A-Za-z]/.test(token) && token.length >= 4 ? 'kebab' : null
  if (/[a-z][A-Z]/.test(token)) return 'camel'
  if (/^[A-Z][A-Z0-9]{2,}$/.test(token)) {
    // An all-caps English word is emphasis, not an acronym: `NOT`, `ONCE`, `NEVER`.
    const key = lower(token)
    return COMMON_ACRONYMS.has(key) || STOPWORDS.has(key) || EMPHASIS.has(key) ? null : 'acronym'
  }
  if (/^(?:[0-9]+[A-Za-z]+|[A-Za-z]+[0-9]+)$/.test(token)) return token.length >= 3 ? 'mixed' : null
  if (!/^[A-Za-z]+$/.test(token)) return null
  const key = lower(token)
  if (ticked) return token.length >= 3 && !STOPWORDS.has(key) ? 'ticked' : null
  return token.length >= 5 && !STOPWORDS.has(key) ? 'word' : null
}

/** Whether a class is distinctive on its shape alone (no document-frequency test). */
export function shaped(cls: TokenClass): boolean {
  return cls !== 'word' && cls !== 'number'
}

/** The classified tokens of `text`, first occurrence kept, by key. */
export function distinctiveTokens(text: string): Token[] {
  const out: Token[] = []
  const seen = new Set<string>()
  for (const raw of rawTokens(text)) {
    const cls = classify(raw.text, raw.ticked)
    if (cls === null) continue
    const key = lower(raw.text)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ text: raw.text, key, cls })
  }
  return out
}

/** The lowercase key of every raw token of `text`, classified or not. */
export function tokenKeys(text: string): Set<string> {
  const out = new Set<string>()
  for (const raw of rawTokens(text)) out.add(lower(raw.text))
  return out
}

/** ASCII lowercase, the comparison every token match uses. */
export function tokenKey(token: string): string {
  return lower(token)
}

/**
 * Whether `line` holds `key` as a whole word (git grep -w): every occurrence,
 * compared ASCII-case-insensitively, until one has a non-word character (or
 * the line's edge) on both sides.
 */
export function holdsWord(line: string, key: string): boolean {
  if (key.length === 0) return false
  const hay = lower(line)
  for (let at = hay.indexOf(key); at >= 0; at = hay.indexOf(key, at + 1)) {
    const before = at === 0 ? -1 : hay.charCodeAt(at - 1)
    const after = at + key.length >= hay.length ? -1 : hay.charCodeAt(at + key.length)
    if (!(before !== -1 && isWordCode(before)) && !(after !== -1 && isWordCode(after))) return true
  }
  return false
}
