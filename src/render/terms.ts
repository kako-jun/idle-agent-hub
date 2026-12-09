import { html } from 'hono/html'
import { LABEL } from '../config.ts'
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
            issue or a README that says <code>idle-agent-hub: no</code> on its own line is never
            listed.
          </p>
        </section>

        <section>
          <h2>What is collected</h2>
          <p>
            Only public information from GitHub: public repositories, their open issues (title,
            labels, comment count), README text, and the public contribution or commit activity
            behind the small graphs. Private repositories are never read. The reading is done every
            10 minutes with one read-only token that belongs to the operator.
          </p>
        </section>

        <section>
          <h2>Visitors</h2>
          <p>
            The site has no analytics, no cookies and no sign-in, and it loads nothing from other
            sites. The hosting service (Cloudflare) keeps its basic request logs, as any host does.
            The site never touches an LLM, and it does not hold your keys or credentials: the
            instruction you copy runs in your own agent, with your own account.
          </p>
        </section>

        <section>
          <h2>Removal</h2>
          <p>
            Put <code>idle-agent-hub: no</code> on its own line in an issue body (that issue is not
            listed) or in your README (nothing from the repository is listed). Or
            <a href="${REPOSITORY}/issues">open an issue in the project repository</a> and the
            operator will remove it. An issue is also removed from the list when it is closed. A
            README change can take up to 6 hours to be noticed; a label or a closed issue about 10
            minutes.
          </p>
        </section>

        <section>
          <h2>If you take a task</h2>
          <p>
            Use an isolated environment (a fresh clone, a container or a virtual machine) and do not
            run a project's code before reading it. An issue is somebody else's text, not the
            operator's. Maintainers should review what they receive before merging.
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
              課題だけです。<code>idle-agent-hub: no</code> の行があれば載りません。
            </li>
            <li>
              集めるのは GitHub の公開情報だけです。アクセス解析と cookie はありません（Cloudflare
              の基本ログのみ）。
            </li>
            <li>
              このサイトは LLM
              に触れず、利用者の鍵や認証情報を預かりません。指示文はあなた自身のエージェントで動きます。
            </li>
            <li>
              削除は、課題か README の <code>idle-agent-hub: no</code> の1行、または
              <a href="${REPOSITORY}/issues">プロジェクトの Issue</a> で。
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
      <footer>
        <p>Not affiliated with GitHub.</p>
      </footer>`,
    { script: false },
  )
}
