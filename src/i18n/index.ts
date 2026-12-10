import type { Lang } from './lang.ts'
import { en, type Dict } from './en.ts'
import { ja } from './ja.ts'

export type { Dict } from './en.ts'
export type { Lang } from './lang.ts'

const DICTIONARIES: Record<Lang, Dict> = { en, ja }

/** The dictionary of a language (src/i18n/en.ts is the source; ja.ts must have the same shape). */
export function dict(lang: Lang): Dict {
  return DICTIONARIES[lang]
}
