import type { ProfileAppearance } from '@beecount/api-client'

import { useAuth } from '../context/AuthContext'

/**
 * 「显示交易时间」偏好的 Web 读取方(#166)。与 App 的 `showTransactionTimeProvider`
 * 同语义:**默认关闭** —— 关闭时交易列表行只显示日期,开启时显示到秒。
 *
 * profile 尚未加载(null)时按默认值处理:列表先按「仅日期」渲染,不会先闪出时间再
 * 消失;profile 到达后 context 更新,行随之重渲染。每次调用都直接读 profile,不做任何
 * 缓存,所以设置页切换后列表立即跟随。
 */
export function showTransactionTimeOf(
  profile: { appearance?: ProfileAppearance | null } | null | undefined
): boolean {
  return profile?.appearance?.show_transaction_time === true
}

export function useShowTransactionTime(): boolean {
  const { profileMe } = useAuth()
  return showTransactionTimeOf(profileMe)
}
