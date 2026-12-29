import type { ProfileAppearance } from '@beecount/api-client'

/**
 * 合并外观偏好 patch，用于 `PATCH /profile/me { appearance }`。
 *
 * 服务端对 `appearance` 为整体替换语义。Web 端不渲染也不编辑移动端专属的
 * `header_skin` 与 `skin_animation`，但在修改双端共享项
 * （`compact_amount` / `note_display_mode` / `show_transaction_time`）时，
 * 必须以 `{ ...current, ...patch }` 原样透传保留服务端已存的皮肤及未来字段，
 * 避免影响多台手机间的皮肤同步。
 */
export function mergeProfileAppearance(
  current: ProfileAppearance | null | undefined,
  patch: Partial<ProfileAppearance>,
): ProfileAppearance {
  return {
    ...(current ?? {}),
    ...patch,
  }
}
