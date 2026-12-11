// What a repository says about contributions made with AI (docs/design.md 6.10, #5).
//
// The principle: never list someone who does not want it. Missing a repository is fine; listing one
// by mistake is not. So the judgement is conservative and has three values:
//   allowed    a sentence explicitly welcomes or permits contributions made with AI, and nothing in
//              any file refuses, contrasts, quotes or doubts it;
//   prohibited something refuses AI contributions, or a sentence about AI has a negation that cannot
//              be explained away (such a repository is not listed at all);
//   unstated   AI is not mentioned, or only in a way that is no welcome (a request to disclose, a
//              contrast, a quoted or very long sentence).
// This is keyword matching on one sentence at a time, for English and Japanese. It reads text; it
// does not understand it. The limits are in docs/design.md 6.10.

export type PolicyState = 'allowed' | 'prohibited' | 'unstated'

export type PolicyFile = { path: string; text: string }

export type PolicyVerdict = {
  state: PolicyState
  /** The sentence that decided it (cleaned, at most QUOTE_LENGTH characters); null for unstated. */
  quote: string | null
  /** The file it was found in: one of POLICY_PATHS. */
  path: string | null
  /** 1-based line of that sentence in the file. */
  line: number | null
}

/** Characters of a stored quote, before the ellipsis. */
export const QUOTE_LENGTH = 200
// Only this much of a file, and of one sentence, is looked at.
const MAX_CHARS = 150_000
const MAX_SENTENCES = 6000
const MAX_SENTENCE = 600
// A sentence this long is not read as a welcome: too much room for a "but" the patterns miss.
const LONG_SENTENCE = 320

/**
 * Where policies are looked for, most specific first (the first welcome found is the one quoted).
 * Case matters to GitHub, so only the usual spellings are listed.
 */
export const POLICY_PATHS = [
  'AI_POLICY.md',
  'AI-POLICY.md',
  'AI_POLICY',
  'AI-POLICY',
  '.github/AI_POLICY.md',
  '.github/AI-POLICY.md',
  'docs/AI_POLICY.md',
  'docs/AI-POLICY.md',
  'CONTRIBUTING.md',
  'CONTRIBUTING',
  'CONTRIBUTING.rst',
  'CONTRIBUTING.txt',
  '.github/CONTRIBUTING.md',
  'docs/CONTRIBUTING.md',
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'README',
  'readme.md',
  'Readme.md',
  'README.markdown',
  'README.rst',
  'README.txt',
  '.github/README.md',
  'docs/README.md',
] as const

const AGENT_FILES = new Set<string>(['AGENTS.md', 'CLAUDE.md'])

// ---- Words. Matching is done on NFKC-normalised text, so full-width letters are plain ones.

// Short names are matched with their capitals ("ai" alone is also a word in other languages).
const AI_SHORT = /(?<![A-Za-z])(?:A\.?I|LLMs?|GPT-?\d?)(?![a-z])/u
const AI_TERM = new RegExp(
  [
    '人工知能',
    '大規模言語モデル',
    '(?:artificial|machine)[- ]intelligence',
    'large[- ]language[- ]models?',
    'language models?',
    'chat-?gpt',
    'copilot',
    'claude',
    'generative',
    'gen-?ai',
    'machine[- ]generated',
    'agentic',
    'coding (?:agents?|assistants?)',
    'autonomous agents?',
    '生成\\s?系',
    'エージェント',
  ].join('|'),
  'iu',
)
const CONTRIBUTION_AI = /ai[- ]?(?:generated|assisted|written|authored|created|produced|made)/i

const NEGATION_EN = new RegExp(
  [
    "\\b(?:do|does|did|will|would|should|must|shall|can|could|may|are|is|was|were|have|has)(?: not|n't)\\b",
    "\\b(?:cannot|can't|won't|don't|dont|never|no|not|none|neither|nor|without|refrain|avoid|stop|zero)\\b",
  ].join('|'),
  'i',
)
const NEGATION_JA = /ない|ません|なし|不可(?!欠|能)|禁止|お断り|おことわり|拒否/
// Ban words: a refusal by themselves, in a sentence about AI.
const FIRM_EN = new RegExp(
  [
    '\\b(?:ban|bans|banned|banning|forbid|forbids|forbidden|prohibit|prohibits|prohibited|disallow|disallows|disallowed)\\b',
    "(?:\\bnot|n't) (?:be )?(?:accept|allow|permit|welcome|tolerate|consider|review|merge)\\w*",
    '\\bunwelcome\\b',
    '\\bzero[- ]tolerance\\b',
    '\\bwill be (?:closed|rejected|removed|deleted|ignored)\\b',
    '\\bhuman[- ](?:only|written|authored|made)\\b',
    '\\b(?:written|authored|made|created|produced) (?:entirely |solely |only )?by (?:a )?humans?\\b',
    '\\b(?:no|zero|without|non|anti)[- ](?:\\w+[- ]){0,2}(?:ai|llms?|gpt|copilot)\\b',
  ].join('|'),
  'i',
)
// Softer words: a refusal only when a person or the project does it, and about contributions.
const FIRM_SOFT_EN =
  /\b(?:we|will|may|might|can|would|to|be|are|is|get|gets|being|and|or)\s+(?:\w+\s+){0,1}(?:reject|refus|declin)\w*/i
const FIRM_JA =
  /禁止|お断り|おことわり|お断わり|受け付けません|受け付けない|受け付けておりません|受け入れません|受け入れない|受理しません|受理しない|拒否|却下|認めません|認めない|認められません|許可しません|許可しない|許可されません|使用しないで|使わないで|利用しないで|ご遠慮|お控え|控えて|クローズ(?:します|される)|不可(?!欠|能|避)|だめ|ダメ|\bNG\b/

// Phrases that contain a negation but say the opposite: they are taken out before the sentence is read
// for refusals, and count as a welcome only if nothing else in the sentence refuses.
const OK_PHRASE = ' ALLOWOK '
const EXCEPTIONS = [
  /\b(?:do(?:es)?(?:n't| not)|will not|won't|would not|wouldn't) (?:mind|object|reject|refuse|ban|forbid|prohibit|disallow|discourage|turn away|care)\b/gi,
  /\b(?:no|zero) (?:objections?|problems?|restrictions?|issues?) (?:to|against|with|on|about)\b/gi,
  /\b(?:not|never) an? (?:problem|issue)\b/gi,
  /\bnothing against\b/gi,
  /\b(?:are|is) not (?:banned|forbidden|prohibited|disallowed|rejected|refused)\b/gi,
  /\b(?:are|is) (?:not|never) (?:a )?(?:ban|prohibition)ed\b/gi,
  /問題ありません|問題ない|問題なし|構いません|かまいません|差し支えありません|拒否しません|禁止していません|禁止しません|禁止ではありません|禁止はしません|お断りしません|断りません|制限しません|制限はありません|気にしません|問題とはしません/g,
]

// Words that look like a negation and are not: removed before anything is read.
const NEUTRAL = /かもしれません|かもしれない|ではないでしょうか/g

const WELCOME_EN =
  /\b(?:welcome[sd]?|encourage[sd]?|embrace[sd]?|allowed|permitted|accepted|(?:feel )?free to|happy to|glad to|fine|ok(?:ay)?|appreciated|invited|open to|ALLOWOK)\b/i
const WELCOME_JA =
  /歓迎|大歓迎|OKです|許可し(?:ます|ています)|許可されています|ご自由に|積極的に(?:使|活用)|受け付けて(?:います|おります)|受け付けます|受け入れ(?:ます|ています)|ALLOWOK/
// A welcome only counts when the sentence is about contributing, not about the project in general.
const CONTRIBUTION_EN =
  /contribut|submi|pull requests?|\bPRs?\b|patch|commits?|\bcode\b|\bissues?\b|\bchanges?\b|\bwork\b|\bhelp\b/i
const CONTRIBUTION_JA =
  /コントリビュ|貢献|プルリク|\bPRs?\b|パッチ|コミット|コード|イシュー|Issue|提出|投稿|送信|変更/i
// What a refusal is about when it has no ban word of its own: using, producing or sending something.
const ACT_EN =
  /contribut|submi|pull requests?|\bPRs?\b|patch|commits?|\bcode\b|\bissues?\b|\bchanges?\b|generated|assisted|written|authored|created|produced|\buse[sd]?\b|\busing\b|polic/i
const ACT_JA =
  /コントリビュ|貢献|プルリク|\bPRs?\b|パッチ|コミット|コード|イシュー|Issue|提出|投稿|送信|利用|使用|使って|使わ|生成|作成|書い|書か|ポリシー|方針/i
const AGENT_CONTRIBUTION =
  /contribut|pull requests?|\bPRs?\b|submission|patch|コントリビュ|貢献|プルリク/i
// Contrast, limits and talk of the future: a welcome with any of them is not a plain welcome.
const CONTRAST_EN =
  /\b(?:but|however|although|though|except|unless|only|yet|whereas|while|maybe|perhaps|might|would|someday|eventually|soon|considering|planning|thinking about|in the future|not yet)\b/i
const CONTRAST_JA =
  /ただし|しかし|けれど|けど|ものの|のみ|だけ|以外|限り|が、|将来|いずれ|検討|予定|かもしれ/
// Someone else's policy, or a quotation: not this project's own words.
const CONTEXT =
  /\b(?:other|some|many|several|certain|most|few) (?:\w+ )?(?:projects?|repos?|repositories|maintainers|communities|organi[sz]ations|open[- ]source)\b|\bunlike\b|\baccording to\b|\bpolicy (?:of|from)\b|\b(?:inspired|adapted|borrowed|copied|derived|based) (?:by|from|on)\b|他の(?:プロジェクト|リポジトリ)|一部の(?:プロジェクト|リポジトリ)|多くの(?:プロジェクト|リポジトリ)|を参考|を引用|より引用|からの引用|に倣/i

// ---- Reading a file.

type Unit = {
  text: string
  line: number
  /** In a code block or an HTML comment: read for refusals only, never for a welcome. */
  hidden: boolean
  /** A block quote. */
  quoted: boolean
  /** A heading that is about AI above this sentence (its words are read with it). */
  heading: string | null
}

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu
const FENCE = /^\s{0,3}(?:```|~~~)/
const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|cf|a\.i)\./gi

/** Lines of the text with what surrounds them, then the sentences of each line. */
function* units(text: string): Generator<Unit> {
  const lines = text.slice(0, MAX_CHARS).replace(/\r\n?/g, '\n').split('\n')
  let fenced = false
  let comment = false
  let heading: string | null = null
  let count = 0
  for (const [index, source] of lines.entries()) {
    let line = source
      .normalize('NFKC')
      .replace(/[\t\v\f]/g, ' ')
      .replace(INVISIBLE, '')
    if (FENCE.test(line)) {
      fenced = !fenced
      continue
    }
    let hidden = fenced
    // HTML comments: their words are kept (a refusal may hide there) but marked hidden.
    const opens = line.includes('<!--')
    const closes = line.includes('-->')
    if (comment || opens) {
      hidden = true
      line = line.replace(/<!--|-->/g, ' ')
    }
    if (opens && !closes) comment = true
    else if (closes) comment = false
    const isHeading = /^\s{0,3}#{1,6}\s/.test(line)
    const quoted = /^\s*>/.test(line)
    line = clean(line)
    if (line === '') continue
    if (isHeading) heading = mentionsAi(line) === Infinity ? null : line
    for (const sentence of sentences(line)) {
      if (++count > MAX_SENTENCES) return
      yield { text: sentence, line: index + 1, hidden, quoted, heading: isHeading ? null : heading }
    }
  }
}

/** Text without Markdown and HTML leftovers, addresses and runs of spaces. */
function clean(line: string): string {
  return line
    .replace(/^\s*>+\s?/, '')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/!\[[^\]\n]*\]\(\S*?\)/g, ' ')
    .replace(/\[([^\]\n]*)\]\([^)\s]*\)/g, '$1')
    .replace(/<\/?[a-z!][^<>]*>/gi, ' ')
    .replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S*/gi, ' ')
    .replace(/\*\*|__|~~|`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function sentences(line: string): string[] {
  const guarded = line.replace(ABBREVIATION, (match) => match.replaceAll('.', '\u0001'))
  return guarded
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])|(?<=[。！？])|;/)
    .map((part) => part.replaceAll('\u0001', '.').trim())
    .filter((part) => part !== '')
}

// ---- Reading a sentence.

type Reading = 'refusal' | 'welcome' | 'none'

/** Is the AI term inside quotation marks? Straight and curly double quotes, and 「」 and 『』. */
function insideQuotes(sentence: string, at: number): boolean {
  const before = sentence.slice(0, at)
  const count = (character: string) => before.split(character).length - 1
  return (
    count('"') % 2 === 1 ||
    count('“') > count('”') ||
    count('「') > count('」') ||
    count('『') > count('』')
  )
}

/** Where the first AI term is; Infinity when there is none. */
function mentionsAi(text: string): number {
  return Math.min(
    ...[AI_SHORT, AI_TERM, CONTRIBUTION_AI].map((pattern) => {
      const found = pattern.exec(text)
      return found ? found.index : Number.POSITIVE_INFINITY
    }),
  )
}

/** What one sentence does to the verdict. `agent`: the file is addressed to agents. */
function read(unit: Unit, agent: boolean): { reading: Reading; doubtful: boolean } {
  const none = { reading: 'none' as const, doubtful: false }
  const sentence = unit.text.slice(0, MAX_SENTENCE)
  // A heading about AI gives its words to the sentences below it.
  const context =
    unit.heading !== null && mentionsAi(sentence) === Infinity
      ? `${unit.heading}: ${sentence}`
      : sentence
  const at = mentionsAi(context)
  if (at === Infinity) return none

  const stripped = EXCEPTIONS.reduce(
    (text, pattern) => text.replace(pattern, OK_PHRASE),
    context.replace(NEUTRAL, ' '),
  )
  const japanese = /[\u3040-\u30ff\u3400-\u9fff]/.test(context)
  const negated = (japanese ? NEGATION_JA : NEGATION_EN).test(stripped)
  const acts = (japanese ? ACT_JA : ACT_EN).test(stripped)
  const firm = japanese
    ? FIRM_JA.test(stripped)
    : FIRM_EN.test(stripped) || (FIRM_SOFT_EN.test(stripped) && CONTRIBUTION_EN.test(stripped))

  // A refusal: a ban word, or a negation about something that is done with AI. An agent file is
  // addressed to agents, so it refuses only in a sentence that is about contributions.
  if (firm || (negated && acts)) {
    return agent && !AGENT_CONTRIBUTION.test(context)
      ? none
      : { reading: 'refusal', doubtful: false }
  }

  // A welcome: explicit, about contributing, with nothing hidden, quoted, contrasted or too long.
  const welcome = (japanese ? WELCOME_JA : WELCOME_EN).test(stripped)
  const about = (japanese ? CONTRIBUTION_JA : CONTRIBUTION_EN).test(stripped)
  if (!welcome || !about) return none
  if (/^welcome to\b/i.test(unit.text) || /^ようこそ/.test(unit.text)) return none
  const contrast = (japanese ? CONTRAST_JA : CONTRAST_EN).test(stripped)
  const other = CONTEXT.test(context) || unit.quoted || insideQuotes(context, at)
  const doubtful =
    unit.hidden || unit.quoted || contrast || other || negated || unit.text.length > LONG_SENTENCE
  return { reading: 'welcome', doubtful }
}

function quoteOf(unit: Unit): string {
  const text = unit.text
  const characters = Array.from(text)
  return characters.length <= QUOTE_LENGTH
    ? text
    : `${characters.slice(0, QUOTE_LENGTH).join('').trimEnd()}…`
}

/**
 * The verdict for the policy files of one repository (those that exist). Any refusal in any file
 * makes it prohibited; otherwise a clean welcome makes it allowed; otherwise it is unstated.
 */
export function judgePolicy(files: readonly PolicyFile[]): PolicyVerdict {
  const order = new Map<string, number>(POLICY_PATHS.map((path, index) => [path, index]))
  const sorted = [...files].sort((a, b) => (order.get(a.path) ?? 99) - (order.get(b.path) ?? 99))
  let welcome: PolicyVerdict | null = null
  for (const file of sorted) {
    if (!order.has(file.path)) continue
    const agent = AGENT_FILES.has(file.path)
    for (const unit of units(file.text)) {
      const { reading, doubtful } = read(unit, agent)
      if (reading === 'refusal') {
        return { state: 'prohibited', quote: quoteOf(unit), path: file.path, line: unit.line }
      }
      if (reading === 'welcome' && !doubtful && welcome === null) {
        welcome = { state: 'allowed', quote: quoteOf(unit), path: file.path, line: unit.line }
      }
    }
  }
  return welcome ?? { state: 'unstated', quote: null, path: null, line: null }
}

/** The address of the file (and line) a verdict was taken from; null if the path is not one we read. */
export function policyUrl(
  owner: string,
  name: string,
  path: string | null,
  line: number | null,
): string | null {
  if (path === null || !(POLICY_PATHS as readonly string[]).includes(path)) return null
  const anchor = line !== null && Number.isSafeInteger(line) && line > 0 ? `#L${line}` : ''
  return `https://github.com/${owner}/${name}/blob/HEAD/${path}${anchor}`
}
