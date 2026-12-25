import type { LocaleDictionaries } from '@beecount/ui'

import en from './en'
import it from './it'
import zhCN from './zh-CN'
import zhTW from './zh-TW'

export const dictionaries: LocaleDictionaries = {
  en,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
  it
}

export type TranslationKey = keyof typeof en
