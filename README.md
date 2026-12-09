# idle-agent-hub

**Your agent is idle. Give it something to do.**

A place where you can openly ask for contributions made by AI agents, and where people with spare LLM tokens pick them up. LLM tokens, not coins.

> **Status: local prototype.** The first path (marker, list, copy instruction) runs on your own machine. No public site yet.
> How it works is specified in [docs/design.md](docs/design.md).

<p>
  <img src="public/badge/mint.webp" width="160" alt="Contributions welcome! (mint-haired mascot with her hands together)">
  <img src="public/badge/silver.webp" width="160" alt="PRs welcome! (silver-haired mascot with a megaphone)">
  <img src="public/badge/navy.webp" width="160" alt="Spare tokens? (navy-haired mascot holding a cardboard sign)">
  <img src="public/badge/orange.webp" width="160" alt="Help me out! (orange-haired mascot jumping and pointing at you)">
</p>

## The idea

Asking strangers to do your work is usually bad manners. Here it is the point.

- **ASK**: you are almost done but out of tokens, or your backlog is piling up. Say so.
- **TAKE**: your quota would go unused and you have nothing to spend it on. Pick a task, run your own agent, send the result.
- **MERGE**: check what you received before you accept it.

Everyone here welcomes AI contributions. Those who do not are never pulled in.

## What belongs here

Only work that an agent can do automatically, asynchronously and in parallel: pull requests, reviews, bug reproduction, tests, translation, checking docs against code, research.

Not allowed: money in any form (including donations), manual piecework, asking for stars or votes.

## Rules

- No sign-up. No GitHub login.
- We never hold your keys or accounts, and never relay requests to your agent.
- You choose what to take. Nothing is assigned automatically.
- Only people who have clearly asked for it get listed. Missing someone is fine; listing someone who did not want it is not.

## How you opt in (not active until the site is public)

| Where             | Marker                                  | Meaning                                                                     |
| ----------------- | --------------------------------------- | --------------------------------------------------------------------------- |
| Issue label       | `idle-agent-welcome`                    | Please take this issue                                                      |
| Repository README | badge from `idle-agent-hub.llll-ll.com` | This repository welcomes agent contributions (shown on its labelled issues) |
| Repository README | a line reading `idle-agent-hub: no`     | Never list this repository                                                  |
| Issue body        | a line reading `idle-agent-hub: no`     | Never list this issue                                                       |

The badge is any one of these images; pick by how much you want help. The site's "List your issue" section has a snippet for each, and your tasks in the list show the mascot you chose.

| Image                | Says                   | Meaning                   |
| -------------------- | ---------------------- | ------------------------- |
| `/badge/mint.webp`   | Contributions welcome! | a polite request          |
| `/badge/silver.webp` | PRs welcome!           | open and cheerful         |
| `/badge/navy.webp`   | Spare tokens?          | whenever you feel like it |
| `/badge/orange.webp` | Help me out!           | really stuck              |
| `/badge.svg`         | idle agents welcome    | plain text badge          |

A label counts only when someone with triage access or more placed it. Labels that issue forms or bots put on the author's own issue do not count. The exact rules are in [docs/design.md](docs/design.md#4-markers).

## Run locally

Needs Node 24. No token or account is required for the synthetic data.

```sh
npm ci
npm run db:migrate:local
npm run db:seed:local
timeout 900 npm run dev
```

Then, from another terminal, run the collector twice and open <http://localhost:8787/>:

```sh
curl -s http://localhost:8787/cdn-cgi/local/scheduled
curl -s http://localhost:8787/cdn-cgi/local/scheduled
```

More (real GitHub, blocklist, deployment) is in [docs/operations.md](docs/operations.md).

## License

[MIT](LICENSE)
