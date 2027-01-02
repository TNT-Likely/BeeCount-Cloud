export type LoginResponse = {
  /** 2FA 已启用且未验证时为 true,其余字段除 challenge_token / available_methods 外都 undefined */
  requires_2fa?: boolean
  // 2FA 未启用 / 已验证时填这些(后端 AuthLoginResponse 见 .docs/2fa-design.md):
  access_token?: string
  refresh_token?: string
  expires_in?: number
  device_id?: string
  scopes?: string[]
  user?: { id: string; email: string; is_admin?: boolean }
  // 2FA 启用且未验证时填这些:
  challenge_token?: string
  available_methods?: Array<'totp' | 'recovery_code'>
}

export type TwoFASetupResponse = {
  secret: string
  qr_code_uri: string
  expires_in: number
}

export type TwoFAConfirmResponse = {
  enabled: boolean
  recovery_codes: string[]
}

export type TwoFAStatusResponse = {
  enabled: boolean
  enabled_at: string | null
}

export type TwoFARegenerateResponse = {
  recovery_codes: string[]
}

export type ProfileAppearance = {
  /** 顶部皮肤 id:'none' | 'aurora' | 'mountains' | … 详见 mobile kHeaderSkins。
   *  Web 端不渲染皮肤也不提供切换，但更新其他外观字段时必须原样透传保留。 */
  header_skin?: string
  /** 紧凑金额显示(万/亿) */
  compact_amount?: boolean
  /** 交易行是否显示时间 */
  show_transaction_time?: boolean
  /**
   * 动态皮肤是否播放动效（仅 mobile 使用）。
   * Web 端不渲染皮肤也不提供开关，更新 appearance 时原样透传保留。
   */
  skin_animation?: boolean
  /** 明细行第一行显示方式:'category'(默认,分类+备注括号) | 'note'(备注优先) */
  note_display_mode?: 'category' | 'note'
}

/** GitHub API 速率配额快照（与 App `GitHubRateLimit.toJson()` 字段完全对齐）。 */
export interface GitHubRateLimit {
  limit: number
  remaining: number
  resetAt?: number | null
}

/** 单个 BeeCount 生态仓库的贡献明细（与 App `GitHubRepoContribution.toJson()` 对齐）。 */
export interface GitHubRepoContribution {
  repo: string
  commits: number
  mergedPrs: number
  issues: number
}

/** 捐赠支持者档位阈值（与 App `GitHubDonationThresholds.toJson()` 对齐）。 */
export interface GitHubDonationThresholds {
  supporter: number
  goldPatron: number
  hiveGuardian: number
}

/** 匹配到的捐赠记录（与 App `GitHubDonationInfo.toJson()` 对齐）。 */
export interface GitHubDonationInfo {
  amountCny: number
  displayName?: string | null
  since?: string | null
}

/** 完整的 GitHub 社区身份快照（与 App `GitHubCommunityProfile.toJson()` 字段完全对齐）。 */
export interface GitHubCommunityProfile {
  login: string
  displayName?: string | null
  avatarUrl?: string | null
  isMaintainer: boolean
  starredMainRepo: boolean
  contributions: GitHubRepoContribution[]
  donation?: GitHubDonationInfo | null
  donationThresholds: GitHubDonationThresholds
  rateLimit?: GitHubRateLimit | null
  fetchedAt: number
}

/** 社区 UI 奖励展示开关（与 App `GitHubRewardPreferences.toJson()` 字段完全对齐）。 */
export interface GitHubRewardPreferences {
  showHaloAndBadge?: boolean
  showCustomGreeting?: boolean
  showPosterStamp?: boolean
}

/**
 * 跨 App / Web 双向同步的 GitHub 社区身份与只读 PAT 负载。
 * 传 `{}` 给 `PATCH /profile/me` 表示全端解绑清空。
 */
export interface GitHubCommunitySyncPayload {
  version?: number
  token?: string | null
  tokenInvalid?: boolean
  updatedAt?: number
  profile?: GitHubCommunityProfile | null
  prefs?: GitHubRewardPreferences
}

export type AIProviderProtocol = 'standardChat' | 'zhipu' | 'onDevice'
export type AIModelCapability = 'text' | 'chatTools' | 'vision' | 'speech' | 'thinking'
export type AIModelThinkingControl = 'unknown' | 'unsupported' | 'toggle' | 'effortLevels' | 'fixedOn'
export type AIThinkingEffort = 'low' | 'high' | 'max'
export type AIThinkingMode = 'off' | 'followModel' | 'on'

export type AIModelEntry = {
  id: string
  displayName?: string
  capabilities?: AIModelCapability[]
  thinkingControl?: AIModelThinkingControl
  supportedEfforts?: AIThinkingEffort[]
  verified?: boolean
  verifiedAt?: string | null
}

export type AIThinkingSettings = {
  thinkingMode?: AIThinkingMode
  thinkingEffort?: AIThinkingEffort
  bookkeepingThinkingMode?: AIThinkingMode
}

/**
 * AI 服务商单条配置 —— 字段命名严格对齐 mobile `AIServiceProviderConfig.toJson()`,
 * server 是透传 JSON,**不要** snake_case 化(mobile 期待 `textProviderId` /
 * `apiKey` / `isBuiltIn` 这种命名)。
 */
export type AIProvider = {
  id: string
  name: string
  isBuiltIn?: boolean
  apiKey?: string
  baseUrl?: string
  textModel?: string
  visionModel?: string
  audioModel?: string
  templateId?: string | null
  protocol?: AIProviderProtocol
  savedModels?: AIModelEntry[]
  createdAt?: string // ISO 8601
}

export type AICapabilityBinding = {
  chatProviderId?: string | null
  chatModelId?: string | null
  textProviderId?: string | null
  textModelId?: string | null
  visionProviderId?: string | null
  visionModelId?: string | null
  speechProviderId?: string | null
  speechModelId?: string | null
}

/**
 * 完整 AI 配置 snapshot —— 跟 mobile `AIProviderManager.snapshotForSync()` 对齐。
 * server 的 `ai_config_json` 列存的就是这个 shape 序列化后的字符串。
 */
export type AIConfig = {
  providers?: AIProvider[]
  binding?: AICapabilityBinding
  thinking?: AIThinkingSettings
  custom_prompt?: string
  strategy?: string
  bill_extraction_enabled?: boolean
  use_vision?: boolean
}

/** 内置「智谱GLM」provider id —— 跟 mobile `zhipuDefault.id` 对齐,删除 fallback 用。 */
export const BUILTIN_PROVIDER_ID = 'zhipu_glm'

export type ProfileMe = {
  user_id: string
  email: string
  display_name?: string | null
  avatar_url?: string | null
  avatar_version: number
  /** mobile `incomeExpenseColorSchemeProvider` 同步过来的配色偏好：
   *  true  = 红色收入 / 绿色支出（mobile 默认）
   *  false = 红色支出 / 绿色收入
   *  null  = 未设置过，web 视为 true */
  income_is_red?: boolean | null
  /** mobile 推过来的主题色（`#RRGGBB`）。web 端用作"初始偏好"：
   *  - 用户在 web 本地改过主题色（localStorage 有值）→ 本地优先，忽略 server
   *  - 否则 apply server 值到 CSS var（不写 localStorage，保持 server 作权威） */
  theme_primary_color?: string | null
  /** mobile 推过来的外观偏好(打包的 JSON)。web 目前只读展示,不编辑。 */
  appearance?: ProfileAppearance | null
  /** mobile 推过来的 AI 配置(providers / binding / custom_prompt / strategy …)。
   *  API key 存在这里面,只读展示时要脱敏。shape 由 mobile 的 snapshotForSync
   *  定义,这里用 Record 宽松接收,避免 web 跟 mobile 的实现耦合。 */
  ai_config?: Record<string, any> | null
  /** 主币种(本位币),资产折算目标。mobile prefs `baseCurrency` 同步而来。 */
  primary_currency?: string | null
  /** 跨端同步的 GitHub 社区身份、只读 PAT 与荣誉展示偏好（`{}` / `null` 表示未绑定）。 */
  github_community?: GitHubCommunitySyncPayload | null
}

export type WriteCommitMeta = {
  ledger_id: string
  base_change_id: number
  new_change_id: number
  server_timestamp: string
  idempotency_replayed: boolean
  entity_id: string | null
}

export type AttachmentRef = {
  fileName: string
  originalName?: string | null
  fileSize?: number | null
  width?: number | null
  height?: number | null
  sortOrder?: number | null
  cloudFileId?: string | null
  cloudSha256?: string | null
}

export type LedgerCreatePayload = {
  ledger_id?: string | null
  ledger_name: string
  currency?: string | null
  month_start_day?: number | null
}

export type LedgerMetaPayload = {
  ledger_name?: string | null
  currency?: string | null
  month_start_day?: number | null
}

export type ReadLedger = {
  ledger_id: string
  ledger_name: string
  currency: string
  month_start_day?: number
  transaction_count: number
  income_total: number
  expense_total: number
  balance: number
  exported_at: string | null
  updated_at: string
  role: 'owner' | 'editor' | 'viewer'
  is_shared?: boolean
  member_count?: number
}

export type ReadLedgerDetail = ReadLedger & {
  source_change_id: number
}

export type ReadTransaction = {
  id: string
  tx_index: number
  tx_type: 'expense' | 'income' | 'transfer'
  amount: number
  happened_at: string
  note: string | null
  category_name: string | null
  category_kind: string | null
  category_id?: string | null
  account_name: string | null
  account_id?: string | null
  from_account_name: string | null
  from_account_id?: string | null
  to_account_name: string | null
  to_account_id?: string | null
  tags: string | null
  tags_list: string[]
  tag_ids?: string[]
  attachments: AttachmentRef[] | null
  /** 不计入收支统计(仍计入账户余额/净资产)。历史交易默认 false。 */
  exclude_from_stats?: boolean
  /** 不计入预算用量(仅 expense 有意义)。历史交易默认 false。 */
  exclude_from_budget?: boolean
  /** 交易原币种(ISO)。历史交易可能为 null,视作账本本位币。 */
  currency_code?: string | null
  /** 折账本本位币的金额快照(记账时汇率,保存即定)。null 时 fallback 用 amount。 */
  native_amount?: number | null
  last_change_id: number
  ledger_id?: string | null
  ledger_name?: string | null
  created_by_user_id?: string | null
  created_by_email?: string | null
  created_by_display_name?: string | null
  created_by_avatar_url?: string | null
  created_by_avatar_version?: number | null
  // §7 共享账本 — server projection 的 last_edited_by_user_id 加上 user 信息回填,
  // tx 列表显示"创建 / 编辑"双角色。
  last_edited_by_user_id?: string | null
  last_edited_by_email?: string | null
  last_edited_by_display_name?: string | null
  last_edited_by_avatar_url?: string | null
  last_edited_by_avatar_version?: number | null
}

export type CreditBillingDayRule = 'next_cycle' | 'current_cycle'

export type ReadAccount = {
  id: string
  name: string
  account_type: string | null
  currency: string | null
  initial_balance: number | null
  last_change_id: number
  ledger_id?: string | null
  ledger_name?: string | null
  created_by_user_id?: string | null
  created_by_email?: string | null
  /** 备注,所有类型可填。null = 未填。 */
  note?: string | null
  /** 信用额度,仅 credit_card。 */
  credit_limit?: number | null
  /** 账单日(1-31),仅 credit_card。 */
  billing_day?: number | null
  /** 还款日(1-31),仅 credit_card。 */
  payment_due_day?: number | null
  /** 账单日当天消费归属偏好('next_cycle' | 'current_cycle' | null)。未同步/未设置时 Web 默认回退 'next_cycle'(计入下期)。 */
  billing_day_rule?: CreditBillingDayRule | null
  /** 开户行,bank_card / credit_card 元信息。 */
  bank_name?: string | null
  /** 卡号后四位,bank_card / credit_card。 */
  card_last_four?: string | null
  /** 账户隐藏(issue #240):true = 已隐藏 —— 记账/转账选择器不再出现,主列表
   *  退场收进「已隐藏」分区;但仍计入净资产/资产/收支(D1,服务端不做统计过滤)。
   *  缺省 false(旧接口未提供该字段时视为未隐藏)。 */
  hidden?: boolean
  /** 不计入总资产(BeeCount #651):净资产/资产/负债/资产构成跳过该账户。缺省 false。 */
  exclude_from_total?: boolean
}

export type ReadCategory = {
  id: string
  name: string
  kind: 'expense' | 'income' | 'transfer'
  level: number | null
  sort_order: number | null
  icon: string | null
  icon_type: string | null
  custom_icon_path?: string | null
  icon_cloud_file_id?: string | null
  icon_cloud_sha256?: string | null
  parent_name: string | null
  parent_sync_id?: string | null
  last_change_id: number
  ledger_id?: string | null
  ledger_name?: string | null
  created_by_user_id?: string | null
  created_by_email?: string | null
}

export type ReadTag = {
  sort_order?: number
  rule_count?: number
  pinned?: boolean
  last_used?: string | null
  revision?: number
  id: string
  name: string
  color: string | null
  last_change_id: number
  ledger_id?: string | null
  ledger_name?: string | null
  created_by_user_id?: string | null
  created_by_email?: string | null
}

export type ReadBudget = {
  id: string
  /** `total` = 整账本总预算 / `category` = 分类预算 */
  type: 'total' | 'category' | string
  category_id?: string | null
  category_name?: string | null
  amount: number
  period: 'monthly' | 'weekly' | 'yearly' | string
  start_day: number
  enabled: boolean
  last_change_id: number
  ledger_id?: string | null
  ledger_name?: string | null
}

export type WorkspaceTransaction = ReadTransaction & {
  ledger_id: string
  ledger_name: string
  created_by_user_id: string | null
  created_by_email: string | null
  created_by_display_name?: string | null
  created_by_avatar_url?: string | null
  created_by_avatar_version?: number | null
}

export type WorkspaceTransactionPage = {
  items: WorkspaceTransaction[]
  total: number
  limit: number
  offset: number
}

export type WorkspaceAccount = ReadAccount & {
  ledger_id: string | null
  ledger_name: string | null
  created_by_user_id: string | null
  created_by_email: string | null
  tx_count?: number | null
  income_total?: number | null
  expense_total?: number | null
  balance?: number | null
}

export type WorkspaceCategory = ReadCategory & {
  ledger_id: string | null
  ledger_name: string | null
  created_by_user_id: string | null
  created_by_email: string | null
  // 服务端按 category_sync_id 聚合的笔数,跨所有账本累加(跟 dedup 后的展
  // 示口径一致)。None = 历史接口未提供。
  tx_count?: number | null
}

export type WorkspaceTag = ReadTag & {
  ledger_id: string | null
  ledger_name: string | null
  created_by_user_id: string | null
  created_by_email: string | null
  // 服务端一次性算好，跨全账本全期。前端不再需要自己从分页 tx 里聚合。
  tx_count?: number | null
  expense_total?: number | null
  income_total?: number | null
}

export type AnalyticsScope = 'month' | 'year' | 'all'
export type AnalyticsMetric = 'expense' | 'income' | 'balance'

export type WorkspaceLedgerCounts = {
  tx_count: number
  /** 首次记账到今天（含当天）。对齐 mobile `getCountsForLedger` 的 dayCount。 */
  days_since_first_tx: number
  /** 有数据的日期数（distinct DATE）。备用字段，首页不用。 */
  distinct_days: number
  first_tx_at?: string | null
}

export type WorkspaceAnalyticsSummary = {
  transaction_count: number
  income_total: number
  expense_total: number
  balance: number
  distinct_days?: number
  first_tx_at?: string | null
  last_tx_at?: string | null
}

export type WorkspaceAnalyticsSeriesItem = {
  bucket: string
  expense: number
  income: number
  balance: number
}

export type WorkspaceAnalyticsSubCategoryRank = {
  category_id?: string | null
  category_name: string
  total: number
  tx_count: number
}

export type WorkspaceAnalyticsCategoryRank = {
  category_id?: string | null
  category_name: string
  total: number
  tx_count: number
  direct_total?: number
  direct_tx_count?: number
  sub_categories?: WorkspaceAnalyticsSubCategoryRank[]
}

export type WorkspaceAnalyticsAnomalyAttribution = {
  category_name: string
  amount: number
  /** 该分类在其他月份的中位数;本月独有(其他月都 0)时为 0。 */
  median_others: number
  /** amount / median_others;本月独有时为 null,前端显示"本月独有"。 */
  multiplier: number | null
}

export type WorkspaceAnalyticsAnomalyMonth = {
  /** "YYYY-MM" */
  bucket: string
  expense: number
  /** median(已发生月份的 expense),见 .docs/dashboard-anomaly-budget/plan.md §2.1 */
  baseline: number
  /** (expense - baseline) / baseline */
  deviation_pct: number
  /** 归因到的 top 1-2 分类(按 diff 降序) */
  top_attributions: WorkspaceAnalyticsAnomalyAttribution[]
}

export type WorkspaceAnalyticsRange = {
  scope: AnalyticsScope
  metric: AnalyticsMetric
  period: string | null
  start_at: string | null
  end_at: string | null
}

export type WorkspaceAnalytics = {
  summary: WorkspaceAnalyticsSummary
  series: WorkspaceAnalyticsSeriesItem[]
  category_ranks: WorkspaceAnalyticsCategoryRank[]
  /** 仅 scope=year 时填,已发生月份 < 3 时为空。 */
  anomaly_months: WorkspaceAnalyticsAnomalyMonth[]
  range: WorkspaceAnalyticsRange
}

export type UserAdmin = {
  id: string
  email: string
  is_admin: boolean
  is_enabled: boolean
  created_at: string
  display_name?: string | null
  avatar_url?: string | null
  avatar_version?: number
}

export type UserAdminCreatePayload = {
  email: string
  password: string
  is_admin?: boolean
  is_enabled?: boolean
}

export type UserAdminList = {
  total: number
  items: UserAdmin[]
}

export type AdminOverview = {
  users_total: number
  users_enabled_total: number
  ledgers_total: number
  transactions_total: number
  accounts_total: number
  categories_total: number
  tags_total: number
}

export type AdminHealth = {
  status: string
  db: string
  online_ws_users: number
  time: string
}

export type RagIndexLanguageStatus = {
  build_time: string | null
  chunk_count: number
  dim: number
}

export type RagIndexStatus = {
  source: string
  corpus_hash: string | null
  embedding_model: string | null
  languages: Record<string, RagIndexLanguageStatus>
  last_checked_at: string | null
  last_updated_at: string | null
  last_error: string | null
  remote_corpus_hash: string | null
  is_latest: boolean | null
}

// ────────── 数据清理(替代旧 IntegrityScan)──────────

export type DataCleanupOrphanType =
  | 'tx_missing_category'
  | 'tx_missing_account'
  | 'tx_missing_from_account'
  | 'tx_missing_to_account'
  | 'budget_missing_category'
  | 'category_missing_parent'
  | 'sync_change_missing_entity'
  | 'attachment_no_ref'
  | 'attachment_file_missing'
  | 'disk_file_no_ref'
  | 'tx_ref_broken_attachment'

export type DataCleanupRecord = {
  type: DataCleanupOrphanType | string
  title: string
  subtitle: string
  user_id?: string | null
  row_id?: string | null
  sync_id?: string | null
  file_path?: string | null
  size_bytes?: number | null
  can_clean?: boolean
  extra?: Record<string, unknown> | null
}

export type DataCleanupScanReport = {
  db_orphans: DataCleanupRecord[]
  file_orphans: DataCleanupRecord[]
  sync_orphans: DataCleanupRecord[]
  total_count: number
  total_size_bytes: number
}

export type DataCleanupFailure = {
  record_key: string
  error: string
}

export type DataCleanupResult = {
  success_count: number
  failures: DataCleanupFailure[]
}

export type AdminSyncErrorItem = {
  id: number
  action: string
  metadata: Record<string, unknown> | null
  createdAt: string
}

export type AdminSyncErrors = {
  count: number
  items: AdminSyncErrorItem[]
}

export type AdminLogEntry = {
  seq: number
  ts: string
  level: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL' | string
  logger: string
  message: string
  ledger_id?: string | null
  user_id?: string | null
  device_id?: string | null
}

export type AdminLogList = {
  items: AdminLogEntry[]
  capacity: number
  latest_seq: number
}

export type AdminBackupArtifact = {
  id: string
  ledger_id: string
  kind: 'db' | 'snapshot'
  file_name: string
  content_type: string | null
  checksum: string
  size: number
  created_at: string
  created_by: string
  note: string | null
  metadata: Record<string, unknown>
}

export type AdminBackupCreateResponse = {
  snapshot_id: string
  ledger_id: string
  created_at: string
}

export type AdminBackupRestoreResponse = {
  restored: boolean
  ledger_id: string
  change_id: number
}

export type TxPayload = {
  tx_type: 'expense' | 'income' | 'transfer'
  amount: number
  happened_at: string
  /** 交易级多币种(0018):原币种;不传 = 账本本位币(不产生字段)。 */
  currency_code?: string | null
  /** 折账本本位币的金额快照(前端按 server 汇率算好传入)。 */
  native_amount?: number | null
  note?: string | null
  category_name?: string | null
  category_kind?: 'expense' | 'income' | 'transfer' | null
  category_id?: string | null
  account_name?: string | null
  account_id?: string | null
  from_account_name?: string | null
  from_account_id?: string | null
  to_account_name?: string | null
  to_account_id?: string | null
  tags?: string | string[] | null
  tag_ids?: string[] | null
  tag_edit?: { op: string; base: string[] }
  attachments?: AttachmentRef[] | null
  /** 不计入收支统计(income/expense 可填,transfer 无意义)。 */
  exclude_from_stats?: boolean | null
  /** 不计入预算用量(仅 expense 有意义)。 */
  exclude_from_budget?: boolean | null
}

export type BudgetCreatePayload = {
  type: 'total' | 'category'
  /** category 预算必填,total 可省略;后端校验。 */
  category_id?: string | null
  amount: number
  period?: 'monthly' | 'weekly' | 'yearly'
  /** 起始日(1-28),默认 1。 */
  start_day?: number
  enabled?: boolean
}

export type BudgetUpdatePayload = {
  amount?: number
  period?: 'monthly' | 'weekly' | 'yearly'
  start_day?: number
  enabled?: boolean
}

export type AccountPayload = {
  name: string
  account_type?: string | null
  currency?: string | null
  initial_balance?: number | null
  note?: string | null
  credit_limit?: number | null
  billing_day?: number | null
  payment_due_day?: number | null
  billing_day_rule?: CreditBillingDayRule | null
  bank_name?: string | null
  card_last_four?: string | null
  /** 账户隐藏(issue #240)。create 缺省 false;update 不传 = 不改(服务端
   *  merge 缺键保留,见 snapshot_mutator._apply_account_optional_fields)。 */
  hidden?: boolean | null
  /** 不计入总资产(BeeCount #651)。update 不传 = 不改。 */
  exclude_from_total?: boolean | null
}

export type CategoryPayload = {
  name: string
  kind: 'expense' | 'income' | 'transfer'
  level?: number | null
  sort_order?: number | null
  icon?: string | null
  icon_type?: string | null
  custom_icon_path?: string | null
  icon_cloud_file_id?: string | null
  icon_cloud_sha256?: string | null
  parent_name?: string | null
  parent_sync_id?: string | null
}

export type TagPayload = {
  name: string
  color?: string | null
}

export type AdminDevice = {
  id: string
  name: string
  platform: string
  app_version: string | null
  os_version: string | null
  device_model: string | null
  last_ip: string | null
  created_at: string
  last_seen_at: string
  is_online: boolean
  user_id: string
  user_email: string
}

export type AdminDeviceList = {
  total: number
  items: AdminDevice[]
}

export type AttachmentUploadOut = {
  file_id: string
  ledger_id: string
  sha256: string
  size: number
  mime_type: string | null
  file_name: string
  created_at: string
}

export type AttachmentExistsItem = {
  sha256: string
  exists: boolean
  file_id: string | null
  size: number | null
  mime_type: string | null
}

export type AttachmentBatchExistsResponse = {
  items: AttachmentExistsItem[]
}

// === 共享账本 Editor 视角资源 ===
// 对应 server src/routers/shared_resources.py — Editor 进共享账本后通过
// /ledgers/{external_id}/shared-resources 拉一次 Owner 的 user-global 资源
// 快照,前端缓存到独立 state(Map<ledgerId, SharedResourcesBundle>),
// picker / tile / icon lookup 在共享账本场景下走这套数据,不污染用户
// 自己的 user-global state。effacing mobile 端 SharedLedger{Categories,
// Accounts,Tags} 镜像表的思路。
export type SharedCategoryItem = {
  sync_id: string
  name: string | null
  kind: string | null
  icon: string | null
  icon_type: string | null
  icon_cloud_file_id: string | null
  icon_cloud_sha256: string | null
  sort_order: number | null
  level: number | null
  parent_name: string | null
  // 二级分类父子关系的稳定 FK(parent 的 sync_id)。client 优先用它建父子链,
  // parent_name 是显示 / 兜底。
  parent_sync_id: string | null
}

export type SharedAccountItem = {
  sync_id: string
  name: string | null
  account_type: string | null
  currency: string | null
  initial_balance: number | null
  note: string | null
  credit_limit: number | null
  billing_day: number | null
  payment_due_day: number | null
  billing_day_rule?: CreditBillingDayRule | null
  bank_name: string | null
  card_last_four: string | null
  hidden?: boolean
  exclude_from_total?: boolean
}

export type SharedTagItem = {
  sync_id: string
  name: string | null
  color: string | null
}

export type SharedResourcesBundle = {
  owner_user_id: string
  categories: SharedCategoryItem[]
  accounts: SharedAccountItem[]
  tags: SharedTagItem[]
}

export type ExchangeRatesResponse = {
  base: string
  rate_date: string
  source: string
  fetched_at: string
  stale: boolean
  /** 方向:1 base = x quote(展示折算前需取倒数,与 App 同规则)。 */
  rates: Record<string, string>
}

export type ExchangeRateOverride = {
  sync_id: string
  base_currency: string
  quote_currency: string
  /** 方向:1 quote = rate base。 */
  rate: string
  updated_at: string
}

export type NetWorthHistorySeriesItem = {
  bucket: string
  net_worth: number
  assets: number
  liabilities: number
}

export type NetWorthHistory = {
  series: NetWorthHistorySeriesItem[]
  multi_currency: boolean
}
