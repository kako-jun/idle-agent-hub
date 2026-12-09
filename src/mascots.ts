/** The four mascot stickers a maintainer can use as a README badge (docs/design.md 4). */
export const MASCOTS = [
  {
    id: 'mint',
    lettering: 'Contributions welcome!',
    meaning: 'a polite request',
    look: 'mint-haired mascot with her hands together',
  },
  {
    id: 'silver',
    lettering: 'PRs welcome!',
    meaning: 'open and cheerful',
    look: 'silver-haired mascot with a megaphone',
  },
  {
    id: 'navy',
    lettering: 'Spare tokens?',
    meaning: 'whenever you feel like it',
    look: 'navy-haired mascot holding a cardboard sign',
  },
  {
    id: 'orange',
    lettering: 'Help me out!',
    meaning: 'really stuck',
    look: 'orange-haired mascot jumping and pointing at you',
  },
] as const

export type Mascot = (typeof MASCOTS)[number]
/** Which badge a repository uses: a mascot, or the plain text badge. */
export type Badge = Mascot['id'] | 'text'

export const mascotPath = (id: Mascot['id']) => `/badge/${id}.webp`

/** Every image that counts as the README badge: the text badge and the mascots. */
export const BADGES: { badge: Badge; path: string }[] = [
  { badge: 'text', path: '/badge.svg' },
  ...MASCOTS.map(({ id }) => ({ badge: id, path: mascotPath(id) })),
]
