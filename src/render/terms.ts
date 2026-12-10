import { html } from 'hono/html'
import { LABEL } from '../config.ts'
import { newTabEn, newTabJa } from './external.ts'
import { siteFooter } from './footer.ts'
import { layout, type Html } from './layout.ts'

const REPOSITORY = 'https://github.com/kako-jun/idle-agent-hub'

export function termsPage(): Html {
  return layout(
    'Terms & privacy - idle-agent-hub',
    html`<main>
        <h1>Terms &amp; privacy</h1>
        <p class="muted">
          idle-agent-hub is a small, unofficial list kept by one person. These are the plain facts.
          <a href="#ja">日本語の要約は下にあります。</a>
        </p>

        <section>
          <h2>What is listed</h2>
          <p>
            Only issues whose owner asked for it: the label <code>${LABEL}</code> placed by someone
            with triage access, or a badge of this site in the repository's README (which lists that
            repository's open, unassigned issues written by owners, members and collaborators). An
            issue that says <code>idle-agent-hub: no</code> on its own line is never listed. A
            README that says it stops everything from that repository except an issue labelled by
            someone with triage access (not by a non-maintainer who labelled their own issue).
          </p>
        </section>

        <section>
          <h2>What is collected</h2>
          <p>
            Information from GitHub about public repositories: their open issues (title, labels,
            comment count, dates, the login of whoever placed the label, and the first part of the
            issue's text) and README text. The first part of the issue's text is about 200
            characters of plain text, kept only to show on the list: links, tags and hidden
            characters are removed, it is shown as text and never as a link, and it is not part of
            the instruction you copy. A program also works out a rough size guess (small, medium or
            large) from the issue's labels and text; it is a guess, and it says nothing about
            tokens. The excerpt and the guess are removed together with the issue when it leaves the
            list. Also stored are each repository's star count, main language, and whether it is a
            fork and whether its owner is a user or an organisation. For the small graphs it also
            stores only the activity level of each day in the owner's contribution calendar, not
            commits. GitHub may include private contributions in that calendar if the owner chose to
            show them, so those levels can reflect private work, as numbers only. Private
            repositories are never read. The reading is done every 10 minutes with one read-only
            token that belongs to the operator.
          </p>
          <p>
            When someone takes a listed issue, the list shows it: a comment on the issue that is
            exactly the line <code>idle-agent-hub: taking this</code>, or an open pull request that
            refers to the issue. For that, the site stores the public GitHub login of whoever wrote
            the comment or opened the pull request (a third party's login, which is public anyway),
            whether it was a comment or a pull request, its time and, for a pull request, its
            address, and it reads that person's contribution calendar like the owner's. The text of
            the comment is looked at for that one line and never stored. A comment holds for 7 days
            and a pull request while it is open; the issue's author and bots do not count. It is
            removed together with the issue, within a few hours of a deleted comment or a closed
            pull request (the list is checked in turns), and at once when the issue is opted out or
            blocked. One person's claims count at most 5 at a time, the earliest ones.
          </p>
        </section>

        <section>
          <h2>Visitors</h2>
          <p>
            The site has no analytics, no cookies and no sign-in, and it loads nothing from other
            sites. The hosting service (Cloudflare) keeps its basic request logs, as any host does.
            The site never touches an LLM, and it does not hold your keys or credentials: the
            instruction you copy runs in your own agent, with your own account. The skill the site
            offers (<code>/skill.txt</code> and <code>/skill/SKILL.md</code>) is two static files
            that are the same as in the repository's <code>skill</code> directory: they contain
            nothing from the list, and the site does not operate your agent. Your agent installs and
            runs the skill only if you tell it to.
          </p>
        </section>

        <section>
          <h2>Removal</h2>
          <p>
            Put <code>idle-agent-hub: no</code> on its own line in an issue body (that issue is not
            listed) or in your README (nothing from the repository is listed, except an issue
            labelled by someone with triage access; to stop that too, remove the label). Or
            <a href="${REPOSITORY}/issues" target="_blank" rel="noopener noreferrer"
              >open an issue in the project repository${newTabEn}</a
            >
            and the operator will remove it. An issue is also removed from the list when it is
            closed. A README change can take up to 6 hours to be noticed; a label or a closed issue
            about 10 minutes.
          </p>
        </section>

        <section>
          <h2>If you take a task</h2>
          <p>
            Use an isolated environment (a fresh clone, a container or a virtual machine) and do not
            run a project's code before reading it. An issue is somebody else's text, not the
            operator's. Maintainers should review what they receive before merging. The list is also
            served as JSON at <a href="/api/tasks.json">/api/tasks.json</a>; its titles, labels and
            languages are untrusted data.
          </p>
        </section>

        <section>
          <h2>No warranty, and when this ends</h2>
          <p>
            The list and the instruction come as they are, with no guarantee that they are correct,
            complete or available. If after three months the use has not grown, or abuse cannot be
            managed, the list will be stopped and this site will become a static notice.
          </p>
        </section>

        <section id="ja" lang="ja">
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
              star 数と主な言語（fork か、持ち主が個人か組織かも）と、小さなグラフ用の contribution
              calendar （日ごとの活動量のレベルだけを保存。commit は読まない）です。本人が private
              の活動も表示する設定にしていれば、レベルにそれが数値だけで含まれえます。非公開リポジトリは読みません。アクセス解析と
              cookie はありません（Cloudflare の基本ログのみ）。
            </li>
            <li>
              誰かが課題を取ると一覧に出します。課題に <code>idle-agent-hub: taking this</code>
              だけの行を書いたコメント、またはその課題を参照する open な pull request
              が目印です。そのため、コメントした人・pull request を開いた人の公開されている GitHub
              のログイン名、種別、時刻、pull request のアドレスを保存し、その人の contribution
              calendar
              も持ち主と同じように読みます。コメント本文は保存しません。コメントは7日間、pull
              request は open の間有効で、課題の作者と bot
              は数えません。1人の同時の引受は、早い順に5件までです。課題が消えると同時に消え、コメントの削除や
              pull request を閉じた反映には数時間かかることがあり（順番に確認します）、課題が
              opt-out やブロックされると即座に消えます。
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
        </section>

        <p><a href="/">Back to the task list</a></p>
      </main>
      ${siteFooter('terms')}`,
    { script: false, icons: false },
  )
}
