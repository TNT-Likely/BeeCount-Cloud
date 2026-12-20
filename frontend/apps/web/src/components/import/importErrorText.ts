import type { TranslateParams } from '@beecount/ui'
import { CATEGORY_NAME_MAX_LENGTH } from '@beecount/web-features'

type Translator = (key: string, params?: TranslateParams) => string

type ImportFailure = {
  code: string
  message: string
  field_name?: string | null
}

/** 服务端对「这次导入会新建的分类名超过上限」返回的行错误码(transformer.py)。 */
const CATEGORY_NAME_TOO_LONG_CODE = 'PARSE_CATEGORY_NAME_TOO_LONG'

function categoryNameTooLong(t: Translator): string {
  return t('import.stats.errors.categoryNameTooLong', { max: CATEGORY_NAME_MAX_LENGTH })
}

/**
 * 预览里每一行错误的原因。有本地化文案的错误码只显示文案(服务端 message 是英文
 * 原话,给排错用);其余保持原样:`code (字段) · message`。
 */
export function importErrorText(error: ImportFailure, t: Translator): string {
  if (error.code === CATEGORY_NAME_TOO_LONG_CODE) return categoryNameTooLong(t)
  const code = [error.code, error.field_name ? `(${error.field_name})` : '']
    .filter(Boolean)
    .join(' ')
  return `${code} · ${error.message}`
}

/** 只要原因本身,不带 code 和字段:执行阶段错误弹窗的第二行用。 */
export function importErrorReason(error: ImportFailure, t: Translator): string {
  return error.code === CATEGORY_NAME_TOO_LONG_CODE ? categoryNameTooLong(t) : error.message
}
