export type Finding = {
  start: number
  end: number
  label: string
  confidence: 'high' | 'possible'
}

export type Rule = { label: string; re: RegExp; confidence?: 'possible'; isValid?: (value: string) => boolean; isPin?: boolean }

const SECRET_NAME = String.raw`(?:passw(?:or)?d|passphrase|passcode|(?<!by|com|tres)pass(?![a-z])|pwd|secret|(?<!public_?key_?)token(?!s|iz)|(?:api|access|private|encryption|signing|auth|master)[._-]?key)`
// Names like passwordLabel or secretName hold something about a secret, not the secret.
const NOT_ABOUT = String.raw`(?![\w-]{0,30}?(?:label|hint|name|type|field|input|placeholder|title|message|error|url|uri|endpoint|path|file|header|regex|pattern|length|policy|class|placement|format|mode|status|size|count|algorithm)\b)`
const QUOTED = String.raw`(?<v>"""[^"]{4,200}"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\x60[^\x60\n]*\x60|\\"[^"\\\n]*\\")`

/** Checks the issuer's prefix, the length, and the checksum every card number has. */
function isCard(value: string) {
  const digits = value.replace(/\D/g, '')
  if (!/^(?:4(?:\d{12}|\d{15}|\d{18})|(?:5[1-5]|2[2-7]|35|6011|64[4-9]|65)\d+|3[47]\d{13}|3(?:0[0-5]|[68]\d)\d{11}|62\d{14,17})$/.test(digits)) return false
  if (/^(?:5|2|35|60|64|65)/.test(digits) && digits.length !== 16) return false
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i])
    if (i % 2) n = n > 4 ? n * 2 - 9 : n * 2
    sum += n
  }
  return sum % 10 === 0
}

export function isPhone(value: string) {
  const digits = value.replace(/\D/g, '')
  // Numbers like 555-555-5555 and 0000 0000 are stand-ins, and dates and decimals aren't phones.
  return digits.length >= 7 && digits.length <= 15 && new Set(digits).size > 2 && !/^(?:\d{4}-\d\d-\d\d|\+\d\.\d+$)/.test(value)
}

/** A rule for something named like a secret, followed by its value. */
function setting(value: string, before = ''): Rule {
  const name = `${SECRET_NAME}${NOT_ABOUT}[\\w-]{0,30}`
  return { label: 'Secret setting', re: new RegExp(`${before}${name}(?:\\\\?["'])?\\]?${value}`, 'dgim'), confidence: 'possible' }
}

// The part to report is the group named `v`, or the whole match without one.
// Repeats before a keyword or separator are bounded so scans stay linear.
const RULES: Rule[] = [
  { label: 'Private key', re: /-----BEGIN ([A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?)-----[^]*?(?:-----END \1-----|$)/dg },
  { label: 'AWS access key', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/dg },
  { label: 'GitHub token', re: /\b(?:gh[pousr]_\w{36,}(?:\.[\w-]+)*|github_pat_\w{22,})/dg },
  { label: 'GitLab token', re: /\bglpat-[\w-]{20,}/dg },
  { label: 'Stripe key', re: /\b(?:(?:sk|rk)_(?:live|test)|whsec)_[A-Za-z0-9]{16,}/dg },
  { label: 'Slack token', re: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/dg },
  { label: 'Slack webhook', re: /https:\/\/hooks\.slack\.com\/services\/[\w/]+/dg },
  { label: 'Google API key', re: /\bAIza[\w-]{35}(?![\w-])/dg },
  { label: 'AI provider key', re: /\bsk-[\w-]{32,}/dg },
  { label: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b/dg },
  { label: 'Signed token (JWT)', re: /\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]*/dg },
  { label: 'Password in URL', re: /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@"'<>]*:(?<v>[^\s/"'<>]+)@/dgi },
  { label: 'Bearer token', re: /\bBearer[ \t]+(?<v>[\w.~+/=-]{16,})/dgi, confidence: 'possible' },
  {
    // .env style: the value runs to the end of the line.
    label: 'Secret setting',
    re: /^[ \t]*(?:(?:export|ENV|ARG|set)[ \t]+)?[A-Z0-9_]{0,60}?(?:PASSWORD|PASSWD|PASSPHRASE|(?<![A-Z])PASS(?![A-Z])|PWD|SECRET|TOKEN|(?:API|ACCESS|PRIVATE|ENCRYPTION|SIGNING|AUTH|MASTER)_?KEY)[A-Z0-9_]{0,60}=[ \t]*(?<v>"(?:\\.|[^"\\\n])*"|'[^'\n]*'|[^\s#].*?(?=[ \t]+#|[ \t]*\r?$))/dgm,
    confidence: 'possible',
  },
  // JSON, YAML and code: a quoted value, with whatever the language puts before it.
  setting(String.raw`(?:\[\w{0,20}\]|[ \t]+string|[ \t]*\{ ?get;[^}\n]{0,20}\}|:[ \t]*[^\s"=,;(){}][^"=\n,;(){}]{0,40})?[ \t]*(?::=|=>|={1,3}|!==?|\|\|=?|\?\?=?|:)[ \t]*(?:String::from\(|new String\(|[a-zA-Z@$]{0,3})${QUOTED}`),
  // The same, unquoted, if it looks random.
  setting(String.raw`[ \t]*[:=][ \t]*(?<v>(?=[^\s\d]{0,100}\d)[^\s"',;()]{8,}(?![^\s"',;]))`),
  {
    // Everyday writing. A digit or symbol is needed, as in "the password is required".
    label: 'Secret setting',
    re: /\b(?:password|passcode|passphrase|pin|pass)(?: (?:code|number))? (?:is|was|=)(?: now)?:? ["'“]?(?<v>(?=[^\s"'”]{0,40}[\d!@#$%^&*])[^\s"'”,;]{4,}?)(?=["'”]|[.,;!?]?(?:\s|$))/dgi,
    confidence: 'possible',
  },
  { label: 'Secret setting', re: /\bPIN(?: ?(?:code|number|no\.?))?[ \t]*(?::|=|is)[ \t]*(?<v>\d{4,8})\b/dgi, confidence: 'possible', isPin: true },
  { label: 'Secret setting', re: /\b(?:alarm|door|gate|entry|access|lock|safe|security) code\b[^.\n\d]{0,30}?(?:\bis|\bwas|:|=)[ \t]*(?<v>\d{4,8})\b/dgi, confidence: 'possible', isPin: true },
  // setPassword("..."), .password("...") and password.equals("...")
  setting(String.raw`\([ \t]*${QUOTED}`, String.raw`(?:\b(?:set|with)\w{0,20}?|\.)`),
  setting(String.raw`\.equals\w{0,20}\([ \t]*${QUOTED}`),
  // define('DB_PASSWORD', '...'), getenv("TOKEN", "...") and put("password", "...")
  setting(String.raw`[ \t]*,[ \t]*${QUOTED}`, String.raw`\b(?:define|put|set\w{0,20}|get\w{0,20}|env)\([ \t]*["'][\w.-]{0,40}?`),
  // #define PASSWORD "...", and SQL
  setting(String.raw`[ \t]+${QUOTED}`, String.raw`#define[ \t]+\w{0,40}?`),
  { label: 'Secret setting', re: new RegExp(String.raw`\b(?:IDENTIFIED[ \t]+BY|PASSWORD)[ \t]+${QUOTED}`, 'dg'), confidence: 'possible' },
  setting(String.raw`[ \t]+(?<v>[^\s=]+)`, String.raw`^(?:ENV|ARG)[ \t]+\w{0,40}?`),
  // XML: <password>...</password>, <add key="ApiKey" value="..."/> and <string name="api_key">...</string>
  setting(String.raw`(?:[ \t][^<>\n]{0,100})?>(?<v>[^<>\n]+)</`, String.raw`<[\w:.-]{0,40}?`),
  setting(String.raw`[ \t]+value=${QUOTED}`, String.raw`\b(?:key|name)=["'][\w.:-]{0,40}?`),
  setting(String.raw`[^<>\n]{0,50}>(?<v>[^<>\n]+)</`, String.raw`\bname=["'][\w.:-]{0,40}?`),
  {
    // Inside a longer string, such as "Server=db;Password=...;"
    label: 'Secret setting',
    re: /["'][^"'\n,()]{0,200}?\b(?:password|passwd|pwd)=(?<v>[^\s;&"']+)/dgi,
    confidence: 'possible',
  },
  {
    label: 'Card number',
    re: /(?<![\w./-])(?:\d{13,19}|\d{4}([ -])\d{4}\1\d{4}\1\d{4}|\d{4}([ -])\d{6}\2\d{4,5})(?![\w-]|\.\d)/dg,
    isValid: isCard,
  },
  {
    label: 'Phone number',
    re: new RegExp(
      String.raw`(?<![\w.+/\])-]|\d{3} )(?:` +
        [
          String.raw`\+[1-9]\d{0,2}(?:[ .-]?\(\d{1,4}\))?(?:[ .-]?\d{2,12}){1,5}`, // +63 917 123 4567
          String.raw`\([2-9]\d{2}\)[ .-]?\d{3}[ .-]\d{4}`, // (415) 555-2671
          String.raw`[2-9]\d{2}([ .-])\d{3}\1\d{4}`, // 415-555-2671
          String.raw`\(0\d{1,4}\)[ -]?\d{3,4}[ -]?\d{4}`, // (02) 8123 4567
          String.raw`0\d{1,4}([ -])\d{3,4}\2\d{3,4}`, // 0917 123 4567
          String.raw`09\d{9}`, // 09171234567
        ].join('|') +
        String.raw`)(?![\w@-]|\.\d| \d{3})`,
      'dg',
    ),
    confidence: 'possible',
    isValid: isPhone,
  },
  {
    // Any plain number, if it's labeled as a phone.
    label: 'Phone number',
    re: /(?:phone|mobile|whatsapp|(?<![a-z])(?:tel|cell|fax))(?:[ _-]?(?:number|num|no))?["']?[ \t]*[:=][ \t]*["']?(?<v>\+?\(?\d[\d ().-]{5,18}\d)(?!\w)/dgi,
    confidence: 'possible',
    isValid: isPhone,
  },
  { label: 'Email address', re: /[\w.+-]{1,64}@(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}\b/dgi },
]

const PLACEHOLDER =
  /^(?:\$\{.*|\$\(.*|\{\{.*|%[A-Z_]+%|<[^>]*>|process\.env.*|import\.meta.*|os\.environ.*|your[_ -].*|change[_-]?me|x{4,}|\*{3,}|\.{3,}|example|null|none|undefined|true|false|todo|placeholder|\d{1,5}|0x[\da-f]{1,8}|\[REDACTED\])$/i
const ENV_REFERENCE = /^\$[A-Z_][A-Z0-9_]*$/
const NOT_AN_EMAIL = /^git@|@(?:.+\.)?example\.(?:com|org|net)$|\.(?:png|jpe?g|gif|svg|webp|avif)$/i

// Reading a picture often turns `_` into a space, or garbles part of a key.
const PICTURE_RULE: Rule = {
  label: 'Key or token',
  re: /\b(?:[sr]k[_ -]{0,3}(?:live|test)|gh[pousr]|github_pat|glpat|xox[abeoprs]|whsec|sk-ant|sk-proj|AKIA|ASIA|AIza)[_ -]{0,3}(?=\S*\d)\S{8,}/dg,
  confidence: 'possible',
}

// One misread digit breaks a card's checksum, so in pictures its shape is enough.
const PICTURE_CARD: Rule = {
  label: 'Card number',
  re: /(?<![\w./-])[2-6AS][\dAOSBIl]{3}(?:[ -]?[\dAOSBIl]{4}){2}[ -]?[\dAOSBIl]{3,5}(?![\w-])/dg,
  confidence: 'possible',
  isValid: (value) => value.replace(/\D/g, '').length >= 11,
}

export const scanPicture = (text: string, extra: Rule[] = []) => scan(text, [...RULES, PICTURE_RULE, PICTURE_CARD, ...extra])

const PRIVATE_WORD = 'Private word'

/** A rule for the person's own words, given one per line. Matches whole words in any case. */
export function privateWords(list: string): Rule[] {
  const words = list
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 1)
    .sort((a, b) => b.length - a.length)
    // "Project Falcon" also matches project_falcon and ProjectFalcon.
    .map((line) => line.split(/\s+/).map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join(String.raw`[\s_.-]{0,3}`))
  if (!words.length) return []
  return [{ label: PRIVATE_WORD, re: new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${words.join('|')})(?![\p{L}\p{N}])`, 'dgiu') }]
}

// Settings files leave values unquoted, so there the whole line is the value.
const SETTINGS_FILE = /\.(?:ya?ml|properties|ini|cfg|conf|toml|env)$|^\.env/i
const SETTINGS_RULE: Rule = {
  label: 'Secret setting',
  re: new RegExp(
    String.raw`^[ \t-]*[\w.-]{0,60}?${SECRET_NAME}${NOT_ABOUT}[\w.-]{0,30}[ \t]*[:=][ \t]*(?<v>"[^"\n]*"|'[^'\n]*'|[^\s#"'|>&*!\[{].*?(?=[ \t]+#|[ \t]*\r?$))`,
    'dgim',
  ),
  confidence: 'possible',
}

export const rulesFor = (fileName: string) => (SETTINGS_FILE.test(fileName) ? [...RULES, SETTINGS_RULE] : RULES)

/** Values that only refer to a secret, or talk about one. */
export function isHarmless(value: string) {
  return (
    value.replace(/\$?\{[^{}]*\}|%\(\w*\)s|%s/g, '').length < 4 || // only {variables}
    PLACEHOLDER.test(value) ||
    value.startsWith(':') || // Token::Create in C++
    ENV_REFERENCE.test(value) ||
    /^[a-z_$][\w$]*(?:(?:\.[a-z_$][\w$]*)+|(?:\.[\w$]+)*[[(].*)[,;]?$/i.test(value) || // config.apiKey, tokens[0], getToken()
    /^(?:[\w-]*[_-])?(?:password|passwd|secret|token|api[_-]?key)$/i.test(value) ||
    (/\s/.test(value) && /\b(?:password|passphrase|secret|token|key)\b/i.test(value))
  )
}

export function scan(text: string, rules = RULES): Finding[] {
  const found: Finding[] = []
  for (const { label, re, confidence = 'high', isValid, isPin } of rules) {
    for (const m of text.matchAll(re)) {
      let [start, end] = m.indices!.groups?.v ?? m.indices![0]!
      const quotes = /^("""|\\"|["'\x60])[^]*\1$/.exec(m.groups?.v ?? '')
      if (quotes && end - start >= quotes[1].length * 2) {
        start += quotes[1].length
        end -= quotes[1].length
      }
      const value = text.slice(start, end)
      // Parsers are full of `token == "word"`. A real token isn't one plain word.
      if (label === 'Secret setting' && /token/i.test(m[0]) && /^[?%]?[a-z_]{1,24}$/i.test(value)) continue
      if ((value.length < 4 && label !== PRIVATE_WORD) || (m.groups?.v && !isPin && isHarmless(value))) continue
      if (isValid && !isValid(value)) continue
      if (label === 'Email address' && NOT_AN_EMAIL.test(value)) continue
      found.push({ start, end, label, confidence })
    }
  }

  const merged = merge(found)
  return merge([...merged, ...repeats(text, merged)])
}

/** Other copies of a secret that have no label of their own, such as in a log line. */
function repeats(text: string, findings: Finding[]): Finding[] {
  // Look up by prefix, then length, so the cost doesn't grow with the number of
  // secrets even when they all start alike, as JWTs do.
  const values = new Set<string>()
  const lengths = new Map<string, Set<number>>()
  for (const f of findings) {
    const value = text.slice(f.start, f.end)
    // Short or plain-word values ("postgres") would match ordinary text.
    if (/^(?:Email|Phone|Card|Private)/.test(f.label) || value.length < 6 || /^[a-z]{1,11}$/i.test(value)) continue
    const prefix = value.slice(0, 6)
    values.add(value)
    lengths.set(prefix, (lengths.get(prefix) ?? new Set()).add(value.length))
  }
  const found: Finding[] = []
  if (values.size === 0) return found
  for (const { index: start } of text.matchAll(/(?<!\w)\S/g)) {
    for (const length of lengths.get(text.slice(start, start + 6)) ?? []) {
      const end = start + length
      if (values.has(text.slice(start, end)) && !/\w/.test(text.charAt(end))) {
        found.push({ start, end, label: 'Repeated secret', confidence: 'possible' })
      }
    }
  }
  return found
}

/** Merges overlaps into their union, so no part of either match is left behind. */
function merge(found: Finding[]): Finding[] {
  const merged: Finding[] = []
  for (const f of found.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1)
    if (!last || f.start >= last.end) {
      merged.push(f)
    } else if (f.label !== 'Email address' || last.label === PRIVATE_WORD) {
      // An email overlapping a secret is really `password@host`.
      last.end = Math.max(last.end, f.end)
      if (last.confidence === 'possible' && f.confidence === 'high') {
        last.label = f.label
        last.confidence = 'high'
      }
    }
  }
  return merged
}

/** Returns null for files that aren't text. */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  if (bytes.includes(0) || String.fromCharCode(...bytes.subarray(0, 5)) === '%PDF-') return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}
