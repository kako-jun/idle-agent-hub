import { html } from 'hono/html'
import { dict, type Lang } from '../i18n/index.ts'
import { pagePaths } from '../i18n/lang.ts'
import { rich, type Part } from '../i18n/rich.ts'
import { LABEL } from '../config.ts'
import { newTab, newTabJa } from './external.ts'
import { siteFooter } from './footer.ts'
import { layout, type Html } from './layout.ts'

const REPOSITORY = 'https://github.com/kako-jun/idle-agent-hub'

/** The Japanese summary at the end of the English page. The Japanese page has the whole text instead
 * (src/i18n/ja.ts), so this stays in English-page form and is not part of the dictionary. */
const JAPANESE_SUMMARY = html`<section id="ja" lang="ja">
  <h2>日本語の要約</h2>
  <ul>
    <li>
      載るのは、持ち主が自分でバッジ（README）かラベル（権限のある人が付けたもの）を付けた
      課題だけです。課題本文に
      <code>idle-agent-hub: no</code> の行があればその課題は載らず、README にあれば、triage
      権限を持つ人がラベルを付けた課題（自分の課題に自分でラベルを付けた非メンテナは除く）を除いてリポジトリ全体が載りません（それも外すならラベルを外す）。
    </li>
    <li>
      集めるのは公開リポジトリの課題（題名・ラベル・コメント数・日付・ラベルを付けた人のログイン名・本文の先頭約200文字の抜粋。抜粋は一覧に表示するためだけの平文で、リンクや指示文には入らず、課題が一覧から消えると同時に消えます。本文の長さなどから機械的に推測した規模（small/medium/large、トークン数ではなくあくまで目安）も付けます）・README・リポジトリの
      star 数と主な言語（fork か、持ち主が個人か組織かも）と、小さなグラフ用の contribution calendar
      （日ごとの活動量のレベルだけを保存。commit は読まない）です。本人が private
      の活動も表示する設定にしていれば、レベルにそれが数値だけで含まれえます。非公開リポジトリは読みません。アクセス解析とサインインはありません。cookie
      は、言語を選んだときに保存する
      <code>lang</code> の1つだけです（Cloudflare の基本ログのみ）。
    </li>
    <li>
      誰かが課題を取ると一覧に出します。課題に <code>idle-agent-hub: taking this</code>
      だけの行を書いたコメント、またはその課題を参照する open な pull request
      が目印です。そのため、コメントした人・pull request を開いた人の公開されている GitHub
      のログイン名、種別、時刻、pull request のアドレスを保存し、その人の contribution calendar
      も持ち主と同じように読みます。コメント本文は保存しません。コメントは7日間、pull request は
      open の間有効で、課題の作者と bot
      は数えません。1人の同時の引受は、早い順に5件までです。課題が消えると同時に消え、コメントの削除や
      pull request を閉じた反映には数時間かかることがあり（順番に確認します）、課題が opt-out
      やブロックされると即座に消えます。
    </li>
    <li>
      このサイトは LLM
      に触れず、利用者の鍵や認証情報を預かりません。指示文はあなた自身のエージェントで動きます。
    </li>
    <li>
      削除は、課題か README の <code>idle-agent-hub: no</code> の1行、または
      <a href="${REPOSITORY}/issues" target="_blank" rel="noopener noreferrer"
        >プロジェクトの Issue${newTabJa}</a
      >
      で。
    </li>
    <li>
      課題を取る側は、隔離した環境で作業し、プロジェクトのコードは読んでから実行してください。
    </li>
    <li>
      保証はありません。3か月で利用が育たない、または濫用を管理しきれなくなったら、一覧を止めて静的なお知らせにします。
    </li>
  </ul>
</section>`

export function termsPage(origin: string, lang: Lang = 'en'): Html {
  const t = dict(lang)
  const tab = newTab(lang)
  const code = (text: string) => html`<code>${text}</code>`
  const parts: Record<string, Part> = {
    label: code(LABEL),
    optout: code('idle-agent-hub: no'),
    taking: code('idle-agent-hub: taking this'),
    cookie: code('lang'),
    skillTxt: code('/skill.txt'),
    skillMd: code('/skill/SKILL.md'),
    skillDir: code('skill'),
    issues: html`<a href="${REPOSITORY}/issues" target="_blank" rel="noopener noreferrer"
      >${t.terms.removalLink}${tab}</a
    >`,
    api: html`<a href="/api/tasks.json">/api/tasks.json</a>`,
  }
  const paths = pagePaths('/terms')
  return layout(
    {
      lang,
      title: t.head.termsTitle,
      description: t.head.termsDescription,
      origin,
      paths,
    },
    html`<main>
        <h1>${t.terms.heading}</h1>
        <p class="muted">
          ${t.terms.lead}
          ${t.terms.summaryLink ? html`<a href="#ja">${t.terms.summaryLink}</a>` : ''}
        </p>
        ${t.terms.translationNote ? html`<p class="muted">${t.terms.translationNote}</p>` : ''}
        ${t.terms.sections.map(
          (section) =>
            html`<section>
              <h2>${section.heading}</h2>
              ${section.paras.map((para) => html`<p>${rich(para, parts)}</p>`)}
            </section>`,
        )}
        ${lang === 'en' ? JAPANESE_SUMMARY : ''}

        <p><a href="${pagePaths('/')[lang]}">${t.terms.back}</a></p>
      </main>
      ${siteFooter(lang, paths, 'terms')}`,
    { script: false, icons: false },
  )
}
