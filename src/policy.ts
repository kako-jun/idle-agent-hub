// What a repository says about contributions made with AI (docs/design.md 6.10, #5).
//
// The principle: never list someone who does not want it. Missing a repository is fine; listing one
// by mistake is not. So the judgement is conservative and has three values:
//   allowed    a sentence explicitly welcomes or permits contributions made with AI, and nothing in
//              any file refuses, contrasts, quotes, asks or doubts it;
//   prohibited something refuses AI contributions, or a sentence about AI has a negation that cannot
//              be explained away (such a repository is not listed at all);
//   unstated   AI is not mentioned, or only in a way that is no welcome (a request to disclose, a
//              question, a contrast, a condition, a quoted or very long sentence).
// This is keyword matching on one sentence at a time, for English and Japanese (a refusal is also
// looked for in Chinese, Korean, German, French and Spanish). It reads text; it does not understand
// it. Every regular expression runs on a bounded string and has bounded repetition, so the time is
// linear in the size of the input. The limits are in docs/design.md 6.10.

export type PolicyState = 'allowed' | 'prohibited' | 'unstated'

export type PolicyFile = { path: string; text: string }

export type PolicyVerdict = {
  state: PolicyState
  /** The sentence that decided it (cleaned, at most QUOTE_LENGTH characters); null for unstated. */
  quote: string | null
  /** The file it was found in: one of POLICY_PATHS. */
  path: string | null
  /** 1-based line where the paragraph of that sentence starts. */
  line: number | null
  /**
   * A limit cut the text short (a line, paragraph, sentence, file or the total) and no refusal was found
   * in what was read: the verdict cannot be trusted, and the caller must treat the read as failed.
   */
  truncated: boolean
}

/** Characters of a stored quote. A welcome is never longer, so its quote is never cut. */
export const QUOTE_LENGTH = 200
// Bounds: one source line, one paragraph, one file, all files together, sentences, one sentence read.
const MAX_LINE = 2000
const MAX_BLOCK = 4000
const MAX_CHARS = 150_000
const MAX_TOTAL = 300_000
const MAX_SENTENCES = 8000
const MAX_SENTENCE = 600
const MAX_HEADING = 200

/**
 * Where policies are looked for, most specific first (the first welcome found is the one quoted).
 * Case matters to GitHub, so the usual spellings are listed. 37 paths: the sizes are asked for first and
 * only the files that exist are fetched, so the cost is in the number of lookups, not of bytes.
 */
export const POLICY_PATHS = [
  'AI_POLICY.md',
  'AI-POLICY.md',
  'AI_POLICY',
  'AI-POLICY',
  '.github/AI_POLICY.md',
  '.github/AI-POLICY.md',
  '.github/AI_POLICY',
  '.github/AI-POLICY',
  'docs/AI_POLICY.md',
  'docs/AI-POLICY.md',
  'CONTRIBUTING.md',
  'CONTRIBUTING',
  'CONTRIBUTING.rst',
  'CONTRIBUTING.txt',
  'contributing.md',
  'Contributing.md',
  '.github/CONTRIBUTING.md',
  '.github/CONTRIBUTING',
  '.github/contributing.md',
  'docs/CONTRIBUTING.md',
  'docs/CONTRIBUTING',
  'docs/contributing.md',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.github/copilot-instructions.md',
  '.cursorrules',
  'README.md',
  'README',
  'readme.md',
  'Readme.md',
  'README.MD',
  'README.markdown',
  'README.rst',
  'README.txt',
  '.github/README.md',
  'docs/README.md',
] as const

// Files written for agents: full of "must not", so a refusal there has to be about contributions.
const AGENT_FILES = new Set<string>([
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.github/copilot-instructions.md',
  '.cursorrules',
])

// ---- Words. Matching is done on NFKC-normalised text, so full-width letters are plain ones.

// Short names are matched with their capitals ("ai" alone is also a word in other languages).
const AI_SHORT_SRC = '(?<![A-Za-z])(?:A\\.?I|LLMs?|GPT-?\\d?)(?![a-z])'
const AI_WORDS_SRC = [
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
  'autonomous (?:agents?|bots?)',
  '\\bbots?\\b',
  '\\bautomated\\b',
  '\\bagents?\\b',
  '生成\\s?系',
  'エージェント',
].join('|')
// Other languages: the word for AI (capitals kept for the short ones) with a ban word of its own tongue.
const AI_OTHER_SRC = [
  '(?<![A-Za-z])(?:KI|IA)(?![a-z])',
  '인공지능|생성형|人工智能|人工智慧|生成式',
  'k[üu]nstliche intelligenz|intelligence artificielle|inteligencia artificial',
].join('|')
const AI_SHORT = new RegExp(AI_SHORT_SRC, 'u')
// Said about humans instead of AI: also a mention ("must be written by a human being").
const HUMAN_SRC =
  '\\bhuman[- ](?:only|written|authored|made)\\b|\\bby (?:a )?(?:humans?|human beings?)\\b|100 ?% human'
const AI_TERM = new RegExp(`${AI_WORDS_SRC}|${AI_OTHER_SRC}|${HUMAN_SRC}`, 'iu')
const CONTRIBUTION_AI =
  /ai[- ]?(?:generated|assisted|written|authored|created|produced|made)|ai[- ]free/i

// What a welcome has to be about: AI right next to something that is made, sent or used for a
// contribution. "AI researchers are welcome" is not one. Heading words are never lent to a welcome.
const AI_ANY = `(?:${AI_SHORT_SRC}|${AI_WORDS_SRC})`
const NOUNS_EN =
  'generated|assisted|written|authored|created|produced|made|powered|driven|contributions?|PRs?|pull requests?|agents?|tools?|code|patches|commits?|submissions?|coding|assistants?|help|output'
const WELCOME_ABOUT_EN = new RegExp(
  `${AI_ANY}[ -]+(?:\\w+[ -]+){0,1}(?:${NOUNS_EN})|(?:made|generated|written|created|produced|done|prepared|authored|contributions?|PRs?|pull requests?|code|patches)\\s+(?:\\w+\\s+){0,2}(?:with|by|using|via|through)\\s+(?:the help of |help from |an? |the )?${AI_ANY}(?![ -]+(?:researchers?|enthusiasts?|fans?|people|users?|developers?|engineers?|community|experts?|folks))`,
  'iu',
)
const WELCOME_ABOUT_JA =
  /(?:AI|LLM|ChatGPT|Copilot|Claude|エージェント|人工知能)[^。！？]{0,12}?(?:生成|使|利用|活用|支援|補助|エージェント|ツール|コード|貢献|PR|プルリク|で書|で作|によ|が書|が作|の力|製)/u

const NEGATION_EN = new RegExp(
  [
    "\\b(?:do|does|did|will|would|should|must|shall|can|could|may|are|is|was|were|have|has)(?: not|n't)\\b",
    "\\b(?:cannot|can't|won't|don't|dont|doesnt|didnt|cant|wont|isnt|arent|never|no|not|none|neither|nor|without|refrain|avoid|stop|zero)\\b",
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
    '\\bclosed? on sight\\b',
    '\\bzero[- ]tolerance\\b',
    '\\bwill be (?:closed|rejected|removed|deleted|ignored|blocked)\\b',
    '\\bhuman[- ](?:only|written|authored|made)\\b',
    '\\b100 ?% human\\b',
    '\\bai[- ]free\\b',
    '\\bai ?: ?(?:no|none|never|not allowed|forbidden|banned)\\b',
    '\\b(?:written|authored|made|created|produced) (?:entirely |solely |only )?by (?:a )?(?:humans?|human beings?)\\b',
    '\\b(?:no|zero|without|non|anti)[- ](?:\\w+[- ]){0,2}(?:ai|llms?|gpt|copilot|bots?|automated|autonomous|agents?)\\b',
  ].join('|'),
  'i',
)
// Softer words: only in a sentence about contributions (or under a heading about them), because
// "the model rejects bad input" is not a policy. Without a subject they still refuse.
const FIRM_SOFT_EN = new RegExp(
  [
    '\\b(?:reject\\w*|declin\\w*|refus\\w*|out of scope|instant(?:ly)? clos\\w*|clos(?:e|ed|ing) (?:on sight|immediately|instantly))\\b',
    // "closed" and "blocked" refuse only as what happens to a contribution ("will be closed", "PRs: blocked"),
    // not as an adjective ("closed issues", "labelled blocked").
    '(?:\\bwill be|\\bare|\\bis|\\bget|\\bgets|\\bbe|[=:])\\s*(?:immediately |instantly |summarily |simply )?(?:closed|blocked)\\b(?!\\s+(?:issues?|prs?|pull|labels?|tickets?|bugs?))',
    '\\b(?:prs?|requests?|contributions?|submissions?|patches|code)\\s+(?:will be |are |get )?(?:closed|blocked)\\b',
    // "Closed: AI PRs." / "Blocked and closed: AI PRs." at the start of a sentence.
    '^(?:closed|blocked)(?:(?: and |, | & )(?:closed|blocked|rejected))*\\s*[:\\-\u2013\u2014]',
    // "We close AI PRs." / "We close PRs that were produced by AI."
    `\\bclos(?:e|es)\\s+(?:[\\w-]+\\s+){0,6}?${AI_ANY}`,
  ].join('|'),
  'i',
)
const FIRM_JA =
  /禁止|お断り|おことわり|お断わり|受け付けません|受け付けない|受け付けておりません|受け入れません|受け入れない|受理しません|受理しない|拒否|却下|認めません|認めない|認められません|許可しません|許可しない|許可されません|使用しないで|使わないで|利用しないで|遠慮|お控え|控えて|クローズ|閉じ(?:ます|る|られ)|やめて|止めて|やめろ|不可(?!欠|能|避)|だめ|ダメ|\bNG\b|不接受|不允[许許]|拒绝|拒絕|不[欢歡]迎/
const FIRM_OTHER = new RegExp(
  [
    '받지\\s*않|금지|거부|허용하지|수락하지',
    'akzeptieren\\s+keine|nicht\\s+akzeptiert|verboten|nicht\\s+erlaubt|lehnen\\s+\\w+\\s+ab|keine\\s+\\w+\\s*(?:beitr|pull)',
    "n'acceptons\\s+pas|n'accepte\\s+pas|interdit|refusons|refus[ée]e?s?\\b|pas\\s+accept",
    'no\\s+aceptamos|prohibimos|不被接受|不被允[许許]|不被准許|no\\s+se\\s+aceptan|prohibid[oa]|no\\s+permitimos|rechazamos',
  ].join('|'),
  'i',
)

// Phrases that contain a negation but say the opposite: they are taken out before the sentence is read
// for refusals, and count as a welcome only if nothing else in the sentence refuses.
const OK_PHRASE = ' ALLOWOK '
const EXCEPTIONS = [
  /\b(?:do(?:es)?(?:n't| not)|will not|won't|would not|wouldn't) (?:mind|object|reject|refuse|ban|forbid|prohibit|disallow|discourage|turn away|care)\b/gi,
  /\b(?:no|zero) (?:objections?|problems?|restrictions?|issues?) (?:to|against|with|on|about|if|when)\b/gi,
  /\bno problems?\b/gi,
  /\b(?:not|never) an? (?:problem|issue)\b/gi,
  /\bnothing against\b/gi,
  /\b(?:are|is) not (?:banned|forbidden|prohibited|disallowed|rejected|refused)\b/gi,
  /\b(?:are|is) (?:not|never) (?:a )?(?:ban|prohibition)ed\b/gi,
  /問題ありません|問題ない|問題なし|構いません|かまいません|差し支えありません|拒否しません|禁止していません|禁止しません|禁止ではありません|禁止はしません|お断りしません|断りません|制限しません|制限はありません|気にしません|問題とはしません/g,
]

// Words that look like a negation and are not: removed before anything is read.
const NEUTRAL =
  /かもしれません|かもしれない|ではないでしょうか|\b(?:issues?|tickets?) (?:labell?ed|tagged|marked)(?: as| with)? \S+/gi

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
  /contribut|submi|pull requests?|\bPRs?\b|patch|commits?|\bcode\b|\bissues?\b|\bchanges?\b|generated|assisted|written|authored|created|produced|\buse[sd]?\b|\busing\b|\bopen\b|polic/i
const ACT_JA =
  /コントリビュ|貢献|プルリク|\bPRs?\b|パッチ|コミット|コード|イシュー|Issue|提出|投稿|送信|利用|使用|使って|使わ|使う|生成|作成|書い|書か|ポリシー|方針/i
const AGENT_CONTRIBUTION =
  /contribut|pull requests?|\bPRs?\b|submission|patch|コントリビュ|貢献|プルリク/i
// Contrast, conditions, limits and talk of the future: a welcome with any of them is not a plain welcome.
const CONTRAST_EN =
  /\b(?:but|however|although|though|except|unless|only|yet|whereas|while|maybe|perhaps|might|would|someday|eventually|soon|considering|planning|thinking about|in the future|not yet|if|after|for|provided|as long as|to the extent|in principle|in general|mostly|welcome (?:in|on|at)|welcome to(?! (?:send|submit|open|contribute|use|make|create|file|propose|help|try|post)))\b/i
const CONTRAST_JA =
  /ただし|しかし|けれど|けど|ものの|のみ|だけ|以外|限り|が、|将来|いずれ|検討|予定|かもしれ|場合|なら|条件/
// The next sentence takes the welcome back or limits it.
const CONTINUATION =
  /^(?:however|only|but|unless|except|that said|note that|though|although|please note|provided|if|when|as long as|ただし|ただ|一方|しかし|なお|但し|ですが|とはいえ)/i
// Someone else's policy, or a quotation: not this project's own words.
const CONTEXT =
  /\b(?:other|some|many|several|certain|most|few) (?:\w+ )?(?:projects?|repos?|repositories|maintainers|communities|organi[sz]ations|open[- ]source)\b|\bunlike\b|\baccording to\b|\bpolicy (?:of|from)\b|\b(?:inspired|adapted|borrowed|copied|derived|based) (?:by|from|on)\b|他の(?:プロジェクト|リポジトリ)|一部の(?:プロジェクト|リポジトリ)|多くの(?:プロジェクト|リポジトリ)|を参考|を引用|より引用|からの引用|に倣/i

// A question is no welcome, and a short "no" after one about AI is a refusal.
const QUESTION_EN =
  /\?\s*$|^(?:q\s*[:.)]|(?:are|is|can|could|do|does|did|will|would|should|shall|may|might|have|has|how|what|why|when|where|which|who)(?![\w'])(?!\s+not\b))/i
const QUESTION_JA = /[？?]\s*$|(?:です|ます|ません|ある|いる)か[。]?$|でしょうか/
const ANSWER_NO_EN =
  /^(?:no|nope|nah|not|never|sorry|unfortunately|maybe|perhaps|later|currently no|for now no|we (?:do not|don't|can't|cannot))(?![a-z])/i
const ANSWER_NO_JA = /^(?:いいえ|いえ|だめ|ダメ|不可|現時点では|今のところ|残念ながら|将来)/

// ---- Reading a file: paragraphs, then sentences.

type Unit = {
  text: string
  /** The line where its paragraph starts. */
  line: number
  /** Which paragraph (a welcome is taken back by a "however" in the next sentence of the same one). */
  block: number
  /** In a code block or an HTML comment: read for refusals only, never for a welcome. */
  hidden: boolean
  /** A block quote. */
  quoted: boolean
  /** An unchecked task-list item: "- [ ] AI PRs welcome" is not a statement. */
  unchecked: boolean
  /** A heading about AI above this sentence (its words are lent to refusals only). */
  heading: string | null
}

type Block = Omit<Unit, 'text' | 'block'> & { text: string; ai?: boolean }

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Default_Ignorable_Code_Point}]/gu
const FENCE = /^\s{0,3}(?:```|~~~)/
const HEADING = /^\s{0,3}#{1,6}\s/
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+/
const TABLE_ROW = /^\s*\|/
const RULE = /^\s*(?:[-*_=~]\s*){3,}$/
const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|cf|a\.i)\./gi
const CJK = /[぀-ヿ㐀-鿿]/

/** Text without Markdown and HTML leftovers and addresses. Every repetition is bounded. */
function clean(line: string): string {
  return line
    .replace(/!\[[^\]\n]{0,200}\]\([^)\s]{0,300}\)/g, ' ')
    .replace(/\[([^\]\n]{0,200})\]\([^)\s]{0,300}\)/g, '$1')
    .replace(/<\/?[a-z!][^<>]{0,300}>/gi, ' ')
    .replace(/\b(?:[a-z][a-z0-9+.-]{0,20}:\/\/|www\.)\S{0,300}/gi, ' ')
    .replace(/\*\*|__|~~|`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The paragraphs of a file: broken at blank lines, headings, list items, table rows, fences, quotes. */
function* blocks(text: string, total: { chars: number; truncated: boolean }): Generator<Block> {
  if (total.chars >= MAX_TOTAL) {
    total.truncated = true
    return
  }
  const body = text.slice(0, MAX_CHARS)
  if (text.length > MAX_CHARS) total.truncated = true
  let fenced = false
  let comment = false
  let heading: string | null = null
  let current: Block | null = null
  let first = 0
  const flush = function* () {
    if (current && current.text !== '') yield current
    current = null
  }
  let start = 0
  for (let number = 1; start <= body.length; number++) {
    let end = body.indexOf('\n', start)
    if (end < 0) end = body.length
    let raw = body.slice(start, end)
    start = end + 1
    if (raw.length > MAX_LINE) {
      if (!total.truncated && cutMatters(raw, raw.slice(MAX_LINE), heading !== null))
        total.truncated = true
      raw = raw.slice(0, MAX_LINE)
    }
    total.chars += raw.length
    if (total.chars > MAX_TOTAL) {
      total.truncated = true
      break
    }
    let line = raw
      .replace(/\r$/, '')
      .normalize('NFKC')
      .replace(/[‘’ʼ´]/g, "'")
      .replace(/[\t\v\f]/g, ' ')
      .replace(INVISIBLE, '')
    if (FENCE.test(line)) {
      yield* flush()
      fenced = !fenced
      continue
    }
    // HTML comments: their words are kept (a refusal may hide there) but marked hidden.
    const opens = line.includes('<!--')
    const closes = line.includes('-->')
    const hidden = fenced || comment || opens
    if (comment || opens) line = line.replace(/<!--|-->/g, ' ')
    if (opens && !closes) comment = true
    else if (closes) comment = false

    const quoted = /^\s*>/.test(line)
    if (quoted) line = line.replace(/^\s*(?:>\s?)+/, '')
    if (line.trim() === '' || RULE.test(line)) {
      yield* flush()
      continue
    }
    let kind: 'heading' | 'item' | 'row' | 'text' = 'text'
    let unchecked = false
    if (HEADING.test(line)) {
      kind = 'heading'
      line = line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/\s#+\s*$/, '')
    } else if (TABLE_ROW.test(line)) {
      if (/^[\s|:-]+$/.test(line)) {
        yield* flush()
        continue
      }
      kind = 'row'
      line = line
        .replace(/^\s*\|/, '')
        .replace(/\|\s*$/, '')
        .replace(/\|/g, ' | ')
    } else if (LIST_ITEM.test(line)) {
      kind = 'item'
      line = line.replace(LIST_ITEM, '')
      unchecked = /^\[ \]/.test(line)
      line = line.replace(/^\[[ xX]\]\s*/, '')
    }
    const piece = clean(line)
    if (piece === '') continue
    const same =
      current !== null &&
      kind === 'text' &&
      (current as Block).hidden === hidden &&
      (current as Block).quoted === quoted
    if (same) {
      const block = current as unknown as Block
      if (block.text.length + piece.length > MAX_BLOCK) {
        // The AI check of the kept text is done once per paragraph, not once per dropped line.
        if (!total.truncated) {
          block.ai ??= mentionsAi(block.text) !== Infinity
          // Lines are separate words, so a word is never split between the kept text and a dropped line.
          const whole = block.ai ? block.text : piece
          if (cutMatters(whole, piece, heading !== null)) total.truncated = true
        }
      } else {
        // Japanese is written without spaces between lines.
        const glue = CJK.test(block.text.slice(-1)) && CJK.test(piece.charAt(0)) ? '' : ' '
        block.text += glue + piece
      }
      continue
    }
    yield* flush()
    first = number
    if (kind === 'heading') {
      if (piece.length > MAX_HEADING && cutMatters(piece, piece.slice(MAX_HEADING), false))
        total.truncated = true
      heading = mentionsAi(piece) === Infinity ? null : piece.slice(0, MAX_HEADING)
    }
    current = {
      text: piece,
      line: first,
      hidden,
      quoted,
      unchecked,
      heading: kind === 'heading' ? null : heading,
    }
    // A heading, a table row and a list item are one paragraph each unless text follows an item.
    if (kind === 'heading' || kind === 'row') yield* flush()
  }
  yield* flush()
}

function sentences(block: string): string[] {
  const guarded = block.replace(ABBREVIATION, (match) => match.replaceAll('.', '\u0001'))
  return guarded
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])|(?<=[。！？])/)
    .map((part) => part.replaceAll('\u0001', '.').trim())
    .filter((part) => part !== '')
}

// ---- Reading a sentence.

type Reading = 'refusal' | 'welcome' | 'none'
type Read = { reading: Reading; doubtful: boolean; question: boolean }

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

/**
 * Does cutting `dropped` off `whole` need a "cannot judge"? Yes whenever the whole text mentions AI (or a
 * heading about AI is lent to it), because the dropped part may hold the refusal, or the rest of a word
 * the cut split ("A" | "I"). No when the whole has no AI word, or when what was dropped is one opaque
 * word (a long address, base64): that cannot hold a sentence.
 */
function cutMatters(whole: string, dropped: string, lent: boolean): boolean {
  const rest = dropped.trim()
  const about = lent || mentionsAi(whole.normalize('NFKC')) !== Infinity
  if (rest.length >= 32 && !/\s/.test(rest) && !CJK.test(rest)) {
    // One opaque word: an address or base64 cannot hold a sentence, but "-are-not-accepted-..." can.
    // Look at it as the uncut text would have been looked at, joined to the end of the kept part.
    const tail = `${whole.slice(0, whole.length - dropped.length).slice(-100)}${dropped}`
      .normalize('NFKC')
      .slice(0, 4000)
    return (
      about &&
      (FIRM_EN.test(tail) ||
        FIRM_SOFT_EN.test(tail) ||
        FIRM_JA.test(tail) ||
        FIRM_OTHER.test(tail) ||
        NEGATION_EN.test(tail) ||
        /[\u2717\u2718\u274c]/u.test(tail))
    )
  }
  return about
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

/**
 * What one sentence does to the verdict. `agent`: the file is addressed to agents. `asked`: the
 * sentence before was a question about AI.
 */
function read(unit: Unit, agent: boolean, asked: boolean): Read {
  const sentence = unit.text.slice(0, MAX_SENTENCE)
  const japanese = CJK.test(sentence)
  const question = (japanese ? QUESTION_JA : QUESTION_EN).test(sentence)
  const none: Read = { reading: 'none', doubtful: false, question: false }
  const refusal: Read = { reading: 'refusal', doubtful: false, question: false }

  // "Are AI contributions welcome? No, sorry." The answer needs no AI word of its own.
  if (asked) {
    const answer = sentence.replace(/^(?:a|answer)\s*[:.)]\s*/i, '')
    const no = japanese ? ANSWER_NO_JA : ANSWER_NO_EN
    if (no.test(answer) && answer.split(/\s+/).length <= 14) return refusal
  }

  const own = mentionsAi(sentence)
  // A heading about AI lends its words to a refusal, never to a welcome.
  const context =
    unit.heading !== null && own === Infinity ? `${unit.heading}: ${sentence}` : sentence
  if (mentionsAi(context) === Infinity) return none
  const aiQuestion = question && own !== Infinity

  const stripped = EXCEPTIONS.reduce(
    (text, pattern) => text.replace(pattern, OK_PHRASE),
    context.replace(NEUTRAL, ' '),
  )
  const negated = (japanese ? NEGATION_JA : NEGATION_EN).test(stripped)
  const acts = (japanese ? ACT_JA : ACT_EN).test(stripped)
  const firm = FIRM_OTHER.test(stripped)
    ? true
    : japanese
      ? FIRM_JA.test(stripped)
      : FIRM_EN.test(stripped) || (FIRM_SOFT_EN.test(stripped) && CONTRIBUTION_EN.test(stripped))

  // A refusal: a ban word, or a negation about something that is done with AI. An agent file is
  // addressed to agents, so it refuses only in a sentence that is about contributions.
  if (firm || (negated && acts)) {
    return agent && !AGENT_CONTRIBUTION.test(context) ? none : refusal
  }
  const stays: Read = { ...none, question: aiQuestion }

  // A welcome: explicit, about contributing, with nothing hidden, asked, unchecked, contrasted or long.
  if (own === Infinity || question || unit.unchecked) return stays
  const welcome = (japanese ? WELCOME_JA : WELCOME_EN).test(stripped)
  const about = (japanese ? CONTRIBUTION_JA : CONTRIBUTION_EN).test(stripped)
  const aboutAi = (japanese ? WELCOME_ABOUT_JA : WELCOME_ABOUT_EN).test(stripped)
  if (!welcome || !about || !aboutAi) return stays
  if (/^welcome to\b/i.test(sentence) || /^ようこそ/.test(sentence)) return stays
  const contrast = (japanese ? CONTRAST_JA : CONTRAST_EN).test(stripped)
  const other = CONTEXT.test(sentence) || unit.quoted || insideQuotes(sentence, own)
  const doubtful =
    unit.hidden ||
    unit.quoted ||
    contrast ||
    other ||
    negated ||
    /[?？…]\s*$|\.\.\.\s*$/.test(sentence) ||
    unit.text.length > QUOTE_LENGTH
  return { reading: 'welcome', doubtful, question: false }
}

function quoteOf(unit: Unit): string {
  const characters = Array.from(unit.text)
  return characters.length <= QUOTE_LENGTH
    ? unit.text
    : `${characters.slice(0, QUOTE_LENGTH).join('').trimEnd()}…`
}

/**
 * The verdict for the policy files of one repository (those that exist). Any refusal in any file
 * makes it prohibited; otherwise a clean welcome (that nothing takes back, in files read whole)
 * makes it allowed; otherwise it is unstated.
 */
export function judgePolicy(files: readonly PolicyFile[]): PolicyVerdict {
  const order = new Map<string, number>(POLICY_PATHS.map((path, index) => [path, index]))
  const sorted = [...files].sort((a, b) => (order.get(a.path) ?? 99) - (order.get(b.path) ?? 99))
  const total = { chars: 0, truncated: false }
  let welcome: PolicyVerdict | null = null
  let blockNumber = 0
  for (const file of sorted) {
    if (!order.has(file.path)) continue
    const agent = AGENT_FILES.has(file.path)
    let asked = false
    let pending: { verdict: PolicyVerdict; block: number } | null = null
    for (const block of blocks(file.text, total)) {
      blockNumber += 1
      let count = 0
      const list = sentences(block.text)
      for (const text of list) {
        if (++count > MAX_SENTENCES) {
          if (mentionsAi(block.text) !== Infinity || block.heading !== null) total.truncated = true
          break
        }
        if (
          text.length > MAX_SENTENCE &&
          cutMatters(text, text.slice(MAX_SENTENCE), block.heading !== null)
        )
          total.truncated = true
        const unit: Unit = { ...block, text, block: blockNumber }
        // The welcome stands unless the next sentence of its paragraph takes it back.
        if (pending) {
          if (pending.block === blockNumber && CONTINUATION.test(text)) pending = null
          else {
            welcome ??= pending.verdict
            pending = null
          }
        }
        const result = read(unit, agent, asked)
        asked = result.question
        if (result.reading === 'refusal') {
          return {
            state: 'prohibited',
            quote: quoteOf(unit),
            path: file.path,
            line: unit.line,
            truncated: false,
          }
        }
        if (result.reading === 'welcome' && !result.doubtful && welcome === null) {
          pending = {
            verdict: {
              state: 'allowed',
              quote: quoteOf(unit),
              path: file.path,
              line: unit.line,
              truncated: false,
            },
            block: blockNumber,
          }
        }
      }
    }
    welcome ??= pending?.verdict ?? null
  }
  // A text that was cut short may hold a refusal in its unread part: no welcome is claimed.
  if (welcome && !total.truncated) return welcome
  return { state: 'unstated', quote: null, path: null, line: null, truncated: total.truncated }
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
