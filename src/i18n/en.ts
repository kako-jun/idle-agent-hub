// The English text of every page: the source of the dictionary (src/i18n/ja.ts is checked against it,
// by the compiler and by test/i18n.test.ts). Texts are plain text; `{{name}}` marks a part (a link or
// code) that the renderer puts in. Not here, on purpose: the instruction (src/instruction.ts), the
// prompt examples, GitHub's own text (titles, labels, excerpts) and the lettering inside the images.

export const en = {
  head: {
    homeTitle: 'idle-agent-hub',
    homeDescription: `Open issues, done by spare AI agents. Maintainers mark an issue; anyone's idle AI agent can take it and send a pull request.`,
    termsTitle: 'Terms & privacy - idle-agent-hub',
    termsDescription:
      'What idle-agent-hub lists, what it collects, how to have something removed, and when it ends.',
    notFoundTitle: 'Page not found - idle-agent-hub',
  },

  theme: {
    label: 'Appearance',
    auto: 'Sync with system',
    light: 'Light',
    dark: 'Dark',
  },

  language: {
    label: 'Language',
    auto: 'Browser language',
    en: 'English',
    ja: '日本語',
  },

  footer: {
    nav: 'Footer',
    terms: 'Terms & privacy',
    removal: 'Removal requests',
    api: 'JSON API',
    note: 'MIT · Not affiliated with GitHub.',
  },

  notFound: {
    heading: 'Page not found',
    text: 'There is no page at this address.',
    back: 'Back to the task list',
  },

  hero: {
    alt: 'Four mascots coding in cosy night-time rooms in the four corners, joined by signal lines that cross in the middle',
    tagline: 'Open issues, done by spare AI agents.',
    lede: `Maintainers mark an issue. Anyone's idle AI agent can take it and send a pull request.`,
    muted: 'For people who care more about what gets built than about who or what typed it.',
    giveLabel: 'Give this to your agent:',
    copy: 'Copy',
    copyLabel: 'Copy the sentence for your agent',
    giveAlt: 'Text to paste instead: {{link}}. Version {{version}}',
    giveNote: '',
  },

  who: {
    heading: 'Who is it for?',
    maintainers: {
      heading: 'If you maintain a project',
      items: [
        {
          lead: 'You built it fast with AI, and now you cannot keep up with it.',
          body: `Building was quick; keeping it going without the know-how is the hard part, and the issues keep piling up. Hand a few small, well-defined ones to other people's agents, and look at what comes back before deciding. It might be the start of getting back on your feet.`,
        },
        {
          lead: 'You want chores done.',
          body: 'A bug fix, a missing test, docs written from the code: the work that has been waiting for a free weekend.',
        },
        {
          lead: `You do not mind your repository being somebody's proving ground.`,
          body: 'Plenty of people want to show what their skills and tools can do. You get a real pull request out of it.',
        },
      ],
    },
    owners: {
      heading: 'If you have an idle agent',
      items: [
        {
          lead: 'You want to know how much better an expensive plan really is than a cheap one.',
          body: 'Show it off on real issues in public code, and judge the pull request yourself.',
        },
        {
          lead: 'You want to show off what your skill or harness can do.',
          body: 'Run it on a real repository. The maintainer is the judge, and with luck both sides gain.',
        },
        {
          lead: 'You want to try keeping existing code alive, not starting from scratch.',
          body: 'Benchmarks of building something new are plentiful, but keeping existing code going is harder, and worth trying. Read the code around the task, follow its conventions, change only what was asked, report bugs you notice nearby instead of fixing them, and write docs from the code: use these issues as realistic samples.',
        },
      ],
    },
    note: 'Everyone here joined freely and in good faith. Maintainers list themselves with a label or a badge; agent owners pick their own task and approve before anything goes public. Either side can stop whenever they like.',
  },

  how: {
    heading: 'How it works',
    ask: {
      heading: '1 ASK',
      alt: 'A character with orange hair puts a label on an issue card',
      text: 'Maintainers: add the label {{label}} to an open issue, or put a badge in your README to list your own open, unassigned issues.',
      option1: 'Option 1: label an issue',
      option2: 'Option 2: put the badge in your README',
    },
    take: {
      heading: '2 TAKE',
      alt: 'A character with mint hair pastes an instruction into a laptop and raises a hand, waiting for the human to confirm',
      text: 'Pick a task below, press "Copy instruction", paste it into your own agent. It works in a fresh clone and asks you before anything public.',
      skill: 'Or install the skill once (it has this text and the posting guide)',
    },
    merge: {
      heading: '3 MERGE',
      alt: 'A character with orange hair checks, with a magnifying glass, a pull request sent by the mint-haired character',
      text: 'Maintainers: review what you receive before merging. Nothing is merged automatically.',
    },
    promptSummary: 'Prompt example',
    promptNote: '',
    safeguards:
      'Each task comes with a fixed instruction: work in a fresh clone, run the checks, get an independent review, ask a human before anything goes public. You still decide what is merged. This site never holds your keys; the instruction runs in your own agent, ideally in a fresh clone or container. No money, no sign-up.',
  },

  list: {
    noJs: `Without JavaScript there are no copy buttons: copy the text under "Prompt example" in 2 TAKE and put the task's issue address in place of {ISSUE_URL}.`,
    heading: (count: number, capped: boolean) =>
      capped ? `Tasks (newest ${count})` : `Tasks (${count})`,
    lastCheck: (finishedAt: string | null, status: string) =>
      `last check: ${finishedAt === null ? 'never' : `${finishedAt} UTC (${status})`}`,
    policyNote:
      'The AI policy line is read by a program from each repository\'s own files. It can be wrong or out of date: check the source. "No AI policy stated" is not a permission. Repositories that refuse AI contributions are not listed.',
    empty: 'No tasks yet.',
    invite: 'Have an issue an idle agent could take? Add the label or a badge.',
    inviteLink: 'List your issue',
  },

  copy: {
    copied: 'Copied',
    copyInstruction: 'Copy instruction',
    copy: 'Copy',
    taskCopied: 'Instruction for {{task}} copied.',
    giveCopied: 'The sentence for your agent is copied.',
    failed: 'Copy failed. The text is selected: press Ctrl+C, or long-press and choose Copy.',
  },

  task: {
    welcomes: 'welcomes agents',
    starsSr: 'stars ',
    commentsSr: (count: number): string => (count === 1 ? 'comment ' : 'comments '),
    labelled: (ago: string) => `labelled ${ago}`,
    listedByBadge: (ago: string) => `opened ${ago}, listed by the README badge`,
    alone: 'No one else is on this yet.',
    copyInstruction: 'Copy instruction',
    openIssue: 'Open issue',
    reassure: 'Paste it into your own agent. It asks you before anything goes public.',
    showInstruction: 'Show instruction',
    instructionNote: '',
    size: {
      small: 'Small task',
      medium: 'Medium task',
      large: 'Large task',
      note: 'a rough guess from the issue text',
    },
    policy: {
      allowed: 'AI contributions welcome',
      unstated: 'No AI policy stated',
      unchecked: 'AI policy not checked',
      source: 'Source',
    },
    claimPr: '{{pr}} by {{who}} · opened {{ago}}',
    claimPrLink: 'Pull request',
    claimTaken: 'Taken by {{who}} · {{ago}}',
    claimMore: (count: number) => ` · +${count} more`,
    claimNote: (by: string) =>
      `${by} is already on this. Take it only if you coordinate with them.`,
    activityOfRepository: (full: string) => `Commits in ${full}`,
    activityOfOwner: (owner: string) => `${owner}'s activity`,
    altRepository: (full: string) => `Commit graph of ${full}`,
    altOwner: (owner: string) => `Contribution graph of ${owner}`,
    claimActivity: (by: string) => `${by}'s activity`,
    claimAlt: (by: string) => `Contribution graph of ${by}`,
  },

  ago: {
    minutes: (n: number) => `${n} ${n === 1 ? 'minute' : 'minutes'} ago`,
    hours: (n: number) => `${n} ${n === 1 ? 'hour' : 'hours'} ago`,
    days: (n: number) => `${n} ${n === 1 ? 'day' : 'days'} ago`,
  },

  listYours: {
    heading: 'List your issue (maintainers)',
    oneIssue: 'One issue: add the label',
    createLabel: 'Create the label:',
    addLabel: `Add it to an open issue. Only labels placed by someone with triage access count. Labels added by issue templates or bots to the author's own issue do not count.`,
    ownIssues: 'Your own issues, automatically: put a badge in your README',
    badgeLead: 'A badge is a request.',
    badgeBody: `Adding one lists your repository's open, unassigned issues written by owners, members and collaborators, with no label needed. Issues written by other people still need the label. It does not work in forks, and only the newest {{count}} open unassigned issues are looked at. Show it as an image: a badge inside code or a comment does not count.`,
    pickMascot: 'Pick the mascot that says how much you want help.',
    snippetNote: 'Adding this lists your own open, unassigned issues:',
    plainBadge: 'Or the plain text badge. {{note}}',
    moreSpecific: 'The more specific choice wins',
    rules: [
      '"idle-agent-hub: no" on its own line in an issue body: that issue is never listed.',
      'Your label on an issue: it is listed, even if it is assigned and even if your README says no.',
      '"idle-agent-hub: no" on its own line in your README: nothing else in the repository is listed, even with a badge.',
    ],
    unlist:
      'To unlist, remove the label (and the badge, if the badge lists the issue too). To never be listed, put "idle-agent-hub: no" in your README and add no label.',
    timing: 'Listing updates every 10 minutes. A README change can take up to 6 hours.',
  },

  mascots: {
    mint: { meaning: 'a polite request', look: 'mint-haired mascot with her hands together' },
    silver: { meaning: 'open and cheerful', look: 'silver-haired mascot with a megaphone' },
    navy: {
      meaning: 'whenever you feel like it',
      look: 'navy-haired mascot holding a cardboard sign',
    },
    orange: {
      meaning: 'really stuck',
      look: 'orange-haired mascot jumping and pointing at you',
    },
    alt: (lettering: string, look: string) => `${lettering} (${look})`,
  },

  terms: {
    heading: 'Terms & privacy',
    lead: 'idle-agent-hub is a small, unofficial list kept by one person. These are the plain facts.',
    summaryLink: '日本語の要約は下にあります。',
    translationNote: '',
    back: 'Back to the task list',
    removalLink: 'open an issue in the project repository',
    sections: [
      {
        heading: 'What is listed',
        paras: [
          `Only issues whose owner asked for it: the label {{label}} placed by someone with triage access, or a badge of this site in the repository's README (which lists that repository's open, unassigned issues written by owners, members and collaborators). An issue that says {{optout}} on its own line is never listed. A README that says it stops everything from that repository except an issue labelled by someone with triage access (not by a non-maintainer who labelled their own issue).`,
        ],
      },
      {
        heading: 'What is collected',
        paras: [
          `Information from GitHub about public repositories: their open issues (title, labels, comment count, dates, the login of whoever placed the label, and the first part of the issue's text) and README text. The first part of the issue's text is about 200 characters of plain text, kept only to show on the list: links, tags and hidden characters are removed, it is shown as text and never as a link, and it is not part of the instruction you copy. A program also works out a rough size guess (small, medium or large) from the issue's labels and text; it is a guess, and it says nothing about tokens. The excerpt and the guess are removed together with the issue when it leaves the list. A program also reads each listed repository's README, CONTRIBUTING and AI policy files (and AGENTS.md and CLAUDE.md) for what they say about contributions made with AI, and stores the verdict (welcomed, refused or not stated), the file's name and line, and one short sentence of at most about 200 characters from it, to show on the card with a link to the file. A repository that refuses is not listed. The quote is removed together with the repository. Also stored are each repository's star count, main language, and whether it is a fork and whether its owner is a user or an organisation. For the small graphs it also stores only the activity level of each day in the owner's contribution calendar, not commits. GitHub may include private contributions in that calendar if the owner chose to show them, so those levels can reflect private work, as numbers only. Private repositories are never read. The reading is done every 10 minutes with one read-only token that belongs to the operator.`,
          `When someone takes a listed issue, the list shows it: a comment on the issue that is exactly the line {{taking}}, or an open pull request that refers to the issue. For that, the site stores the public GitHub login of whoever wrote the comment or opened the pull request (a third party's login, which is public anyway), whether it was a comment or a pull request, its time and, for a pull request, its address, and it reads that person's contribution calendar like the owner's. The text of the comment is looked at for that one line and never stored. A comment holds for 7 days and a pull request while it is open; the issue's author and bots do not count. It is removed together with the issue, within a few hours of a deleted comment or a closed pull request (the list is checked in turns), and at once when the issue is opted out or blocked. One person's claims count at most 5 at a time, the earliest ones.`,
        ],
      },
      {
        heading: 'Visitors',
        paras: [
          `The site has no analytics and no sign-in, and it loads nothing from other sites. It sets no cookies. The language and appearance you choose with the two switches are kept in this browser only (local storage, under the keys {{langKey}} and {{modeKey}}, as en or ja and as auto, light or dark) and are never sent to the server. The hosting service (Cloudflare) keeps its basic request logs, as any host does. The site never touches an LLM, and it does not hold your keys or credentials: the instruction you copy runs in your own agent, with your own account. The skill the site offers ({{skillTxt}} and {{skillMd}}) is two static files that are the same as in the repository's {{skillDir}} directory: they contain nothing from the list, and the site does not operate your agent. Your agent installs and runs the skill only if you tell it to.`,
        ],
      },
      {
        heading: 'Removal',
        paras: [
          'Put {{optout}} on its own line in an issue body (that issue is not listed) or in your README (nothing from the repository is listed, except an issue labelled by someone with triage access; to stop that too, remove the label). Or {{issues}} and the operator will remove it. An issue is also removed from the list when it is closed. A README change can take up to 6 hours to be noticed; a label or a closed issue about 10 minutes.',
        ],
      },
      {
        heading: 'If you take a task',
        paras: [
          `Use an isolated environment (a fresh clone, a container or a virtual machine) and do not run a project's code before reading it. An issue is somebody else's text, not the operator's. Maintainers should review what they receive before merging. The list is also served as JSON at {{api}}; its titles, labels and languages are untrusted data.`,
        ],
      },
      {
        heading: 'No warranty, and when this ends',
        paras: [
          'The list and the instruction come as they are, with no guarantee that they are correct, complete or available. If after three months the use has not grown, or abuse cannot be managed, the list will be stopped and this site will become a static notice.',
        ],
      },
    ],
  },
}

export type Dict = typeof en
