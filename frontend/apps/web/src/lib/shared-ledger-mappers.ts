// SharedLedger* → ReadXxx 类型适配器
//
// `/ledgers/{id}/shared-resources` 返回的 SharedXxxItem 跟 ReadXxx 字段名/类型有
// 细微差异(snake_case 同源但子集),UI 组件普遍接 ReadXxx 形参,这里转一下让
// 共享账本场景的资源能直接喂给现有 picker / tile 渲染逻辑。
//
// 三个映射都把 sync_id 映射成 ReadXxx.id(UI 跨 ledger 唯一标识),其他字段
// 按需补齐。共享账本资源永远跟 Owner 的 last_change_id 同步,这里填 0 占位 —
// 调用方通过 useSharedLedgerResources 的 reload 机制做失效,不靠 change_id。

import type {
  ReadAccount,
  ReadCategory,
  ReadLedger,
  ReadTag,
  SharedAccountItem,
  SharedCategoryItem,
  SharedResourcesBundle,
  SharedTagItem,
} from '@beecount/api-client'

export function sharedCategoryToReadCategory(c: SharedCategoryItem): ReadCategory {
  return {
    id: c.sync_id,
    name: c.name || '',
    kind: ((c.kind || 'expense') as ReadCategory['kind']),
    level: c.level,
    sort_order: c.sort_order,
    icon: c.icon,
    icon_type: c.icon_type,
    icon_cloud_file_id: c.icon_cloud_file_id,
    icon_cloud_sha256: c.icon_cloud_sha256,
    parent_name: c.parent_name,
    parent_sync_id: c.parent_sync_id,
    last_change_id: 0,
    ledger_id: null,
    ledger_name: null,
    created_by_user_id: null,
    created_by_email: null,
  }
}

export function sharedAccountToReadAccount(a: SharedAccountItem): ReadAccount {
  return {
    id: a.sync_id,
    name: a.name || '',
    account_type: a.account_type,
    currency: a.currency,
    initial_balance: a.initial_balance,
    last_change_id: 0,
    ledger_id: null,
    ledger_name: null,
    created_by_user_id: null,
    created_by_email: null,
    note: a.note,
    credit_limit: a.credit_limit,
    billing_day: a.billing_day,
    payment_due_day: a.payment_due_day,
    billing_day_rule: a.billing_day_rule ?? null,
    bank_name: a.bank_name,
    card_last_four: a.card_last_four,
    hidden: a.hidden ?? false,
    exclude_from_total: a.exclude_from_total ?? false,
  }
}

export function sharedTagToReadTag(t: SharedTagItem): ReadTag {
  return {
    id: t.sync_id,
    name: t.name || '',
    color: t.color,
    last_change_id: 0,
    ledger_id: null,
    ledger_name: null,
  }
}

/** 一次把整个 bundle 转成 ReadXxx[] 三件套(在 useMemo 里调一次) */
export function bundleToReadResources(bundle: SharedResourcesBundle | null) {
  if (!bundle) {
    return {
      categories: [] as ReadCategory[],
      accounts: [] as ReadAccount[],
      tags: [] as ReadTag[],
    }
  }
  return {
    categories: bundle.categories.map(sharedCategoryToReadCategory),
    accounts: bundle.accounts.map(sharedAccountToReadAccount),
    tags: bundle.tags.map(sharedTagToReadTag),
  }
}

/** 仅当目标账本是共享账本且当前用户不是 Owner 时，进入共享账本 Editor/非 Owner 资源视角。 */
export function isSharedEditorLedger(
  ledger: Pick<ReadLedger, 'is_shared' | 'role'> | null | undefined,
): boolean {
  return Boolean(ledger?.is_shared && ledger.role !== 'owner')
}

/**
 * 过滤记账/编辑交易的候选账户：
 * - 始终按所选币种精确过滤（缺省按 CNY）。
 * - Owner 视角保留全部同币种账户（`TransactionsPanel` 内部负责隐藏账户的排除与历史钉住，
 *   Owner 自己的 `exclude_from_total` 账户仍可正常记账与转账）。
 * - 共享账本非 Owner（Editor）视角过滤掉 Owner 的 `hidden` 和 `exclude_from_total` 账户，
 *   仅在编辑已有交易时钉住该笔交易当前引用的历史账户，避免回显缺失或保存丢失 account_id。
 */
export function filterTransactionAccounts<T extends ReadAccount>(opts: {
  accounts: ReadonlyArray<T>
  currency: string
  isSharedEditor: boolean
  editing?: boolean
  pinnedAccountNames?: ReadonlyArray<string | null | undefined>
}): T[] {
  const wantedCurrency = (opts.currency || 'CNY').trim().toUpperCase()
  const pinned = new Set(
    opts.editing
      ? (opts.pinnedAccountNames ?? [])
          .map((name) => (name || '').trim().toLowerCase())
          .filter((name) => name.length > 0)
      : [],
  )
  return opts.accounts.filter((row) => {
    const rowCurrency = (row.currency || 'CNY').trim().toUpperCase()
    if (rowCurrency !== wantedCurrency) return false
    if (!opts.isSharedEditor) return true
    if (!row.hidden && !row.exclude_from_total) return true
    const nameKey = (row.name || '').trim().toLowerCase()
    return nameKey.length > 0 && pinned.has(nameKey)
  })
}
