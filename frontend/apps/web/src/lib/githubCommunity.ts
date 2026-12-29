/**
 * BeeCount GitHub 社区身份核验、核心 3 仓贡献统计、捐赠支持匹配与 7 级荣誉判定服务。
 *
 * 业务规则与 App 侧 `lib/services/github/github_community_models.dart` /
 * `github_community_service.dart` / `github_token_store.dart` 严格对齐。
 */
import type {
  GitHubCommunityProfile,
  GitHubCommunitySyncPayload,
  GitHubDonationInfo,
  GitHubDonationThresholds,
  GitHubRateLimit,
  GitHubRepoContribution,
  GitHubRewardPreferences,
} from '@beecount/api-client'

export const GITHUB_API_BASE = 'https://api.github.com'
export const GITHUB_TOKEN_CREATE_URL =
  'https://github.com/settings/tokens/new?description=BeeCount&scopes='
export const GITHUB_DONATION_REGISTER_URL =
  'https://github.com/TNT-Likely/BeeCount/issues/new?template=donation_info.yml'
export const GITHUB_COMMUNITY_CACHE_TTL_MS = 24 * 60 * 60 * 1000
export const GITHUB_REQUEST_TIMEOUT_MS = 20_000

const SUPPORTERS_CACHE_KEY = 'beecount.github.supporters.v1'

/** 内置维护者特判（忽略大小写），确保离线或远端 JSON 未就绪时作者仍享有最高荣誉。 */
export const kBuiltInMaintainerLogins = ['tnt-likely'] as const

const BUILT_IN_MAINTAINER_SET = new Set<string>(kBuiltInMaintainerLogins)

export interface GitHubEcosystemRepo {
  owner: string
  name: string
  fullName: string
  roleKey: string
}

/** BeeCount 家族核心 3 个仓库（与 App `kBeeCountEcosystemRepos` 严格对齐）。 */
export const BEECOUNT_ECOSYSTEM_REPOS: readonly GitHubEcosystemRepo[] = [
  {
    owner: 'TNT-Likely',
    name: 'BeeCount',
    fullName: 'TNT-Likely/BeeCount',
    roleKey: 'github.repo.BeeCount',
  },
  {
    owner: 'TNT-Likely',
    name: 'BeeCount-Cloud',
    fullName: 'TNT-Likely/BeeCount-Cloud',
    roleKey: 'github.repo.BeeCount-Cloud',
  },
  {
    owner: 'TNT-Likely',
    name: 'BeeCount-Website',
    fullName: 'TNT-Likely/BeeCount-Website',
    roleKey: 'github.repo.BeeCount-Website',
  },
] as const

const CORE_REPO_NAME_SET = new Set<string>(
  BEECOUNT_ECOSYSTEM_REPOS.map((r) => r.name.toLowerCase()),
)

export const DEFAULT_DONATION_THRESHOLDS: GitHubDonationThresholds = {
  supporter: 1,
  goldPatron: 50,
  hiveGuardian: 150,
}

/**
 * 内置兜底支持者清单基线（同步自 App `docs/donate/supporters.json`）。
 * 联网时优先动态拉取最新 main 分支 JSON 并与基线合并，离线或远端不可达时仍可准确核验。
 */
export const BUNDLED_SUPPORTERS_JSON = JSON.stringify({
  version: 1,
  updatedAt: '2026-12-22',
  maintainers: ['TNT-Likely'],
  tiers: {
    supporter: 1,
    goldPatron: 50,
    hiveGuardian: 150,
  },
  supporters: [
    { github: 'fishdivinity', name: 'fishdivinity', amountCny: 150 },
    { github: 'ttxinn', name: 'Nwalker', amountCny: 100 },
    { github: 'HowcanoeWang', name: '浩瀚猫', amountCny: 98 },
    { github: '542474846', name: '542474846', amountCny: 66 },
    { github: 'shd1ve', name: 'wyhhhh', amountCny: 66 },
    { github: 'JOHN-2025', name: 'JOHN-2025', amountCny: 30 },
    { github: 'idedele', name: '刘源', amountCny: 28.88 },
    { github: 'birdnofoots', name: 'birdnofoots', amountCny: 10 },
    { github: 'charieswang72-pro', name: 'Charies', amountCny: 10 },
    { github: 'SeanHuang413', name: '春风亭', amountCny: 9.99 },
    { github: 'zifengfanzhuo', name: '紫风', amountCny: 5 },
    { github: 'Cangwu1937', name: '冰糖葫芦不要冰', amountCny: 5 },
  ],
})

export type GitHubHonorTier =
  | 'none'
  | 'stargazer'
  | 'builder'
  | 'coreContributor'
  | 'supporter'
  | 'goldPatron'
  | 'hiveGuardian'
  | 'coCreator'

export const ALL_HONOR_TIERS: readonly Exclude<GitHubHonorTier, 'none'>[] = [
  'stargazer',
  'builder',
  'coreContributor',
  'supporter',
  'goldPatron',
  'hiveGuardian',
  'coCreator',
] as const

export interface ParsedSupportersRegistry {
  maintainers: Set<string>
  thresholds: GitHubDonationThresholds
  supportersByLogin: Record<string, GitHubDonationInfo>
}

export class GitHubTokenInvalidError extends Error {
  readonly status?: number

  constructor(message = 'Unauthorized', status?: number) {
    super(message)
    this.name = 'GitHubTokenInvalidError'
    this.status = status
  }
}

export class GitHubRateLimitExceededError extends Error {
  readonly rateLimit?: GitHubRateLimit | null

  constructor(message = 'Rate limit exceeded', rateLimit?: GitHubRateLimit | null) {
    super(message)
    this.name = 'GitHubRateLimitExceededError'
    this.rateLimit = rateLimit
  }
}

export class GitHubNetworkError extends Error {
  readonly status?: number

  constructor(message = 'Network error', status?: number) {
    super(message)
    this.name = 'GitHubNetworkError'
    this.status = status
  }
}

/** 脱敏展示 PAT，与 App `GitHubTokenStore.maskToken` 完全一致。 */
export function maskGitHubToken(token: string | null | undefined): string {
  const trimmed = (token ?? '').trim()
  if (!trimmed) return ''
  if (trimmed.length <= 8) return '••••••••'
  const prefixLen = trimmed.startsWith('github_pat_') ? 11 : 6
  const safePrefix =
    trimmed.length > prefixLen + 4
      ? trimmed.slice(0, prefixLen)
      : trimmed.slice(0, 4)
  const suffix = trimmed.slice(-4)
  return `${safePrefix}••••••${suffix}`
}

/**
 * 构造浏览器端 GitHub REST API 请求头。
 * 严禁设置 `User-Agent`，避免触发浏览器 CORS 预检失败。
 */
export function buildGitHubHeaders(token: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  const trimmed = token.trim()
  if (trimmed) {
    headers.Authorization = `Bearer ${trimmed}`
  }
  return headers
}

/** 解析 Link 响应头中 `rel="last"` 的页码。 */
export function parseLastPageFromLinkHeader(
  linkHeader: string | null | undefined,
): number | null {
  if (!linkHeader) return null
  const match = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(linkHeader)
  if (!match) return null
  const page = Number.parseInt(match[1], 10)
  return Number.isFinite(page) ? page : null
}

/** 从响应头解析 X-RateLimit-*。 */
export function parseRateLimitHeaders(
  headers: Headers | Record<string, string | null | undefined>,
): GitHubRateLimit | null {
  const read = (name: string): string | null => {
    if (typeof (headers as Headers).get === 'function') {
      return (headers as Headers).get(name)
    }
    const lower = name.toLowerCase()
    for (const [key, val] of Object.entries(headers)) {
      if (key.toLowerCase() === lower) return val ?? null
    }
    return null
  }

  const limitRaw = read('x-ratelimit-limit')
  const remainingRaw = read('x-ratelimit-remaining')
  if (limitRaw == null || remainingRaw == null) return null
  const limit = Number.parseInt(limitRaw, 10)
  const remaining = Number.parseInt(remainingRaw, 10)
  if (!Number.isFinite(limit) || !Number.isFinite(remaining)) return null

  const resetRaw = read('x-ratelimit-reset')
  const resetSec = resetRaw != null ? Number.parseInt(resetRaw, 10) : Number.NaN
  return {
    limit,
    remaining,
    ...(Number.isFinite(resetSec) ? { resetAt: resetSec * 1000 } : {}),
  }
}

function normalizeThresholds(
  raw?: Partial<GitHubDonationThresholds> | null,
): GitHubDonationThresholds {
  const supporter =
    typeof raw?.supporter === 'number' && Number.isFinite(raw.supporter)
      ? raw.supporter
      : DEFAULT_DONATION_THRESHOLDS.supporter
  const goldPatron =
    typeof raw?.goldPatron === 'number' && Number.isFinite(raw.goldPatron)
      ? raw.goldPatron
      : DEFAULT_DONATION_THRESHOLDS.goldPatron
  const hiveGuardian =
    typeof raw?.hiveGuardian === 'number' && Number.isFinite(raw.hiveGuardian)
      ? raw.hiveGuardian
      : DEFAULT_DONATION_THRESHOLDS.hiveGuardian
  return { supporter, goldPatron, hiveGuardian }
}

/** 解析结构化 `docs/donate/supporters.json`。 */
export function parseSupportersJson(rawJson: string): ParsedSupportersRegistry {
  let decoded: unknown
  try {
    decoded = JSON.parse(rawJson)
  } catch {
    return {
      maintainers: new Set<string>(),
      thresholds: { ...DEFAULT_DONATION_THRESHOLDS },
      supportersByLogin: {},
    }
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    return {
      maintainers: new Set<string>(),
      thresholds: { ...DEFAULT_DONATION_THRESHOLDS },
      supportersByLogin: {},
    }
  }
  const map = decoded as Record<string, unknown>

  const maintainers = new Set<string>()
  if (Array.isArray(map.maintainers)) {
    for (const item of map.maintainers) {
      const login = typeof item === 'string' ? item.trim().toLowerCase() : ''
      if (login) maintainers.add(login)
    }
  }

  const thresholds =
    map.tiers && typeof map.tiers === 'object' && !Array.isArray(map.tiers)
      ? normalizeThresholds(map.tiers as Partial<GitHubDonationThresholds>)
      : { ...DEFAULT_DONATION_THRESHOLDS }

  const supportersByLogin: Record<string, GitHubDonationInfo> = {}
  if (Array.isArray(map.supporters)) {
    for (const entry of map.supporters) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const row = entry as Record<string, unknown>
      const github =
        typeof row.github === 'string' ? row.github.trim().toLowerCase() : ''
      if (!github) continue
      const amount = typeof row.amountCny === 'number' ? row.amountCny : Number(row.amountCny)
      if (!Number.isFinite(amount) || amount <= 0) continue

      const existing = supportersByLogin[github]
      const displayName =
        typeof row.name === 'string' && row.name.trim()
          ? row.name.trim()
          : existing?.displayName ?? undefined
      const since =
        typeof row.since === 'string' && row.since.trim()
          ? row.since.trim()
          : existing?.since ?? undefined

      supportersByLogin[github] = {
        amountCny: (existing?.amountCny ?? 0) + amount,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(since !== undefined ? { since } : {}),
      }
    }
  }

  return { maintainers, thresholds, supportersByLogin }
}

/** 兼容回退：从 README.md 的「感谢支持者」HTML 表格中提取带 GitHub 链接的支持者与金额。 */
export function parseReadmeSupporters(markdown: string): ParsedSupportersRegistry {
  const supportersByLogin: Record<string, GitHubDonationInfo> = {}
  const pattern =
    /href="https:\/\/github\.com\/([A-Za-z0-9-]+)"[^>]*>[\s\S]*?alt="([^"]*)"[^>]*>[\s\S]*?<\/a><br\s*\/?>\s*[¥￥]([0-9]+(?:\.[0-9]+)?)/gi

  let match: RegExpExecArray | null
  while ((match = pattern.exec(markdown)) !== null) {
    const login = match[1]?.trim().toLowerCase() ?? ''
    const name = match[2]?.trim() ?? ''
    const amount = Number.parseFloat(match[3] ?? '')
    if (!login || !Number.isFinite(amount) || amount <= 0) continue
    const existing = supportersByLogin[login]
    const displayName = name || existing?.displayName || undefined
    supportersByLogin[login] = {
      amountCny: (existing?.amountCny ?? 0) + amount,
      ...(displayName !== undefined ? { displayName } : {}),
    }
  }

  return {
    maintainers: new Set<string>(),
    thresholds: { ...DEFAULT_DONATION_THRESHOLDS },
    supportersByLogin,
  }
}

function mergeWithBundledBaseline(
  primary: ParsedSupportersRegistry,
  baseline: ParsedSupportersRegistry | null,
): ParsedSupportersRegistry {
  if (!baseline) return primary
  const mergedMaintainers = new Set<string>([
    ...baseline.maintainers,
    ...primary.maintainers,
  ])
  const mergedSupporters: Record<string, GitHubDonationInfo> = {
    ...baseline.supportersByLogin,
    ...primary.supportersByLogin,
  }
  const hasPrimaryData =
    Object.keys(primary.supportersByLogin).length > 0 ||
    primary.maintainers.size > 0
  return {
    maintainers: mergedMaintainers,
    thresholds: hasPrimaryData ? primary.thresholds : baseline.thresholds,
    supportersByLogin: mergedSupporters,
  }
}

function decodeBase64Utf8(base64: string): string {
  const normalized = base64.replace(/\s+/g, '')
  const binary = atob(normalized)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder('utf-8').decode(bytes)
}

function decodeGitHubFileContent(body: Record<string, unknown>): string | null {
  const content = typeof body.content === 'string' ? body.content : ''
  if (!content) return null
  if (body.encoding === 'base64') {
    try {
      return decodeBase64Utf8(content)
    } catch {
      return null
    }
  }
  return content
}

// ==================== 7 级荣誉判定逻辑 ====================

export function isEffectiveMaintainer(
  profile: Pick<GitHubCommunityProfile, 'login' | 'isMaintainer'>,
): boolean {
  return (
    Boolean(profile.isMaintainer) ||
    BUILT_IN_MAINTAINER_SET.has(profile.login.trim().toLowerCase())
  )
}

export function getContributionStats(
  profile: Pick<GitHubCommunityProfile, 'contributions'>,
) {
  const list = Array.isArray(profile.contributions) ? profile.contributions : []
  let totalCommits = 0
  let totalMergedPrs = 0
  let totalIssues = 0
  let activeCodeRepoCount = 0
  const nonEmptyContributions: GitHubRepoContribution[] = []

  for (const item of list) {
    if (!CORE_REPO_NAME_SET.has((item.repo ?? '').trim().toLowerCase())) {
      continue
    }
    const commits = item.commits || 0
    const mergedPrs = item.mergedPrs || 0
    const issues = item.issues || 0
    totalCommits += commits
    totalMergedPrs += mergedPrs
    totalIssues += issues
    if (commits > 0 || mergedPrs > 0) {
      activeCodeRepoCount += 1
    }
    if (commits > 0 || mergedPrs > 0 || issues > 0) {
      nonEmptyContributions.push(item)
    }
  }

  return {
    totalCommits,
    totalMergedPrs,
    totalIssues,
    activeCodeRepoCount,
    activeRepoCount: nonEmptyContributions.length,
    nonEmptyContributions,
  }
}

/** 是否达到代码贡献者门槛（≥1 次 Commit 或 ≥1 个已合并 PR，或维护者特判）。提 Issue 不计入。 */
export function hasCodeHonor(profile: GitHubCommunityProfile): boolean {
  if (isEffectiveMaintainer(profile)) return true
  const { totalCommits, totalMergedPrs } = getContributionStats(profile)
  return totalCommits > 0 || totalMergedPrs > 0
}

/** 是否达到捐赠支持者门槛（匹配到支持者名单且金额 ≥ supporter 阈值，或维护者特判）。 */
export function hasDonationHonor(profile: GitHubCommunityProfile): boolean {
  if (isEffectiveMaintainer(profile)) return true
  const thresholds = normalizeThresholds(profile.donationThresholds)
  return profile.donation != null && profile.donation.amountCny >= thresholds.supporter
}

/** 代码贡献细分等级。 */
export function getCodeTier(profile: GitHubCommunityProfile): GitHubHonorTier {
  const maintainer = isEffectiveMaintainer(profile)
  const { totalCommits, totalMergedPrs, activeCodeRepoCount } =
    getContributionStats(profile)
  if (
    maintainer ||
    totalMergedPrs >= 5 ||
    totalCommits >= 20 ||
    activeCodeRepoCount >= 2
  ) {
    return 'coreContributor'
  }
  if (hasCodeHonor(profile)) {
    return 'builder'
  }
  return 'none'
}

/** 捐赠支持细分等级。 */
export function getDonationTier(profile: GitHubCommunityProfile): GitHubHonorTier {
  if (isEffectiveMaintainer(profile)) return 'hiveGuardian'
  const thresholds = normalizeThresholds(profile.donationThresholds)
  const amount = profile.donation?.amountCny ?? 0
  if (amount >= thresholds.hiveGuardian) return 'hiveGuardian'
  if (amount >= thresholds.goldPatron) return 'goldPatron'
  if (amount >= thresholds.supporter) return 'supporter'
  return 'none'
}

/** 是否同时具备代码贡献与捐赠支持（或维护者特判）。 */
export function isCoCreator(profile: GitHubCommunityProfile): boolean {
  return (
    isEffectiveMaintainer(profile) ||
    (hasCodeHonor(profile) && hasDonationHonor(profile))
  )
}

/** 对外展示的最高主身份等级（与 App `GitHubCommunityProfile.primaryTier` 完全一致）。 */
export function getPrimaryHonorTier(profile: GitHubCommunityProfile): GitHubHonorTier {
  if (isCoCreator(profile)) return 'coCreator'
  if (hasCodeHonor(profile)) return getCodeTier(profile)
  if (hasDonationHonor(profile)) return getDonationTier(profile)
  if (profile.starredMainRepo) return 'stargazer'
  return 'none'
}

/** 判断用户是否已达成指定荣誉等级（用于 7 级荣誉体系弹窗高亮）。 */
export function hasUnlockedTier(
  profile: GitHubCommunityProfile,
  tier: GitHubHonorTier,
): boolean {
  if (isEffectiveMaintainer(profile)) return tier !== 'none'
  switch (tier) {
    case 'none':
      return true
    case 'stargazer':
      return (
        Boolean(profile.starredMainRepo) ||
        hasCodeHonor(profile) ||
        hasDonationHonor(profile)
      )
    case 'builder':
      return hasCodeHonor(profile)
    case 'coreContributor':
      return getCodeTier(profile) === 'coreContributor'
    case 'supporter':
      return hasDonationHonor(profile)
    case 'goldPatron': {
      const dt = getDonationTier(profile)
      return dt === 'goldPatron' || dt === 'hiveGuardian'
    }
    case 'hiveGuardian':
      return getDonationTier(profile) === 'hiveGuardian'
    case 'coCreator':
      return isCoCreator(profile)
  }
}

/**
 * 合并社区展示偏好：Web 端仅允许修改 `showHaloAndBadge`，
 * 必须原样保留 App 端的 `showCustomGreeting` 与 `showPosterStamp`（及未来字段）。
 */
export function mergeGitHubRewardPrefs(
  existing: GitHubRewardPreferences | null | undefined,
  patch: Partial<GitHubRewardPreferences>,
): GitHubRewardPreferences {
  return {
    showHaloAndBadge: existing?.showHaloAndBadge ?? true,
    showCustomGreeting: existing?.showCustomGreeting ?? true,
    showPosterStamp: existing?.showPosterStamp ?? true,
    ...(existing ?? {}),
    ...patch,
  }
}

/** 当前同步负载是否处于有效已绑定态。 */
export function isGitHubCommunityBound(
  community: GitHubCommunitySyncPayload | null | undefined,
): boolean {
  return Boolean(
    community &&
      typeof community.token === 'string' &&
      community.token.trim().length > 0 &&
      !community.tokenInvalid &&
      community.profile &&
      typeof community.profile.login === 'string' &&
      community.profile.login.trim().length > 0,
  )
}

/** 计算 Web 端当前应展示的头像光环与荣誉徽章等级（关闭开关或未绑定时返回 `'none'`）。 */
export function getActiveGitHubHonorTier(
  community: GitHubCommunitySyncPayload | null | undefined,
): GitHubHonorTier {
  if (!isGitHubCommunityBound(community) || !community?.profile) return 'none'
  if (community.prefs?.showHaloAndBadge === false) return 'none'
  return getPrimaryHonorTier(community.profile)
}

/** 判断缓存的社区资料是否需要 24h 静默刷新（SWR）。 */
export function isGitHubProfileStale(
  community: GitHubCommunitySyncPayload | null | undefined,
  now = Date.now(),
): boolean {
  if (!community || typeof community.token !== 'string' || !community.token.trim()) {
    return false
  }
  if (community.tokenInvalid) return false
  const fetchedAt = community.profile?.fetchedAt
  if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) return true
  return now - fetchedAt >= GITHUB_COMMUNITY_CACHE_TTL_MS
}

export function resolveGitHubAvatarUrl(
  profile: Pick<GitHubCommunityProfile, 'login' | 'avatarUrl'>,
): string | null {
  const explicit = profile.avatarUrl?.trim()
  if (explicit) return explicit
  const login = profile.login.trim()
  if (!login) return null
  return `https://github.com/${encodeURIComponent(login)}.png?size=160`
}

export function formatDonationYuan(amount: number): string {
  if (Number.isInteger(amount)) return String(amount)
  return Number(amount.toFixed(2)).toString()
}

// ==================== 浏览器端 GitHub REST API 核验 ====================

function createTimeoutSignal(ms = GITHUB_REQUEST_TIMEOUT_MS): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms)
  }
  return undefined
}

function readCachedSupportersFromStorage(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(SUPPORTERS_CACHE_KEY)
    return raw && raw.trim() ? raw : null
  } catch {
    return null
  }
}

function saveCachedSupportersToStorage(rawJson: string): void {
  if (typeof window === 'undefined') return
  const trimmed = rawJson.trim()
  if (!trimmed) return
  try {
    window.localStorage.setItem(SUPPORTERS_CACHE_KEY, trimmed)
  } catch {
    // private mode or quota exceeded
  }
}

export interface VerifyGitHubOptions {
  fetchImpl?: typeof fetch
  now?: () => number
  cachedSupportersLoader?: () => string | null
  cachedSupportersSaver?: (rawJson: string) => void
  timeoutMs?: number
}

function buildRepoSearchQuery(
  login: string,
  type: 'pr' | 'issue',
  mergedOnly: boolean,
): string {
  const repoClause = BEECOUNT_ECOSYSTEM_REPOS.map((r) => `repo:${r.fullName}`).join(' ')
  const merged = mergedOnly ? ' is:merged' : ''
  return `type:${type}${merged} author:${login} ${repoClause}`
}

async function fetchSearchRepoCounts(
  fetchImpl: typeof fetch,
  headers: Record<string, string>,
  query: string,
  timeoutMs: number,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  try {
    const url = `${GITHUB_API_BASE}/search/issues?q=${encodeURIComponent(query)}&per_page=100`
    const resp = await fetchImpl(url, {
      headers,
      signal: createTimeoutSignal(timeoutMs),
    })
    if (resp.status !== 200) return counts
    const body = (await resp.json()) as { items?: Array<{ repository_url?: string }> }
    const items = Array.isArray(body?.items) ? body.items : []
    for (const item of items) {
      const repoUrl = typeof item?.repository_url === 'string' ? item.repository_url : ''
      const match = /\/repos\/([^/]+\/[^/]+)$/.exec(repoUrl)
      if (match) {
        const fullName = match[1].toLowerCase()
        counts[fullName] = (counts[fullName] ?? 0) + 1
      }
    }
  } catch {
    // 单项搜索失败不阻断整体核验
  }
  return counts
}

async function fetchRepoCommitCount(
  fetchImpl: typeof fetch,
  headers: Record<string, string>,
  repo: GitHubEcosystemRepo,
  login: string,
  timeoutMs: number,
): Promise<number> {
  try {
    const url = `${GITHUB_API_BASE}/repos/${repo.fullName}/commits?author=${encodeURIComponent(login)}&per_page=1`
    const resp = await fetchImpl(url, {
      headers,
      signal: createTimeoutSignal(timeoutMs),
    })
    if (resp.status !== 200) return 0
    const data = (await resp.json()) as unknown
    if (!Array.isArray(data) || data.length === 0) return 0
    const lastPage = parseLastPageFromLinkHeader(resp.headers.get('link'))
    return lastPage ?? data.length
  } catch {
    return 0
  }
}

async function fetchStarredMainRepo(
  fetchImpl: typeof fetch,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<boolean> {
  try {
    const resp = await fetchImpl(
      `${GITHUB_API_BASE}/user/starred/TNT-Likely/BeeCount`,
      {
        headers,
        signal: createTimeoutSignal(timeoutMs),
      },
    )
    return resp.status === 204
  } catch {
    return false
  }
}

async function fetchSupportersRegistry(
  fetchImpl: typeof fetch,
  headers: Record<string, string>,
  timeoutMs: number,
  cachedLoader: () => string | null,
  cachedSaver: (rawJson: string) => void,
): Promise<ParsedSupportersRegistry> {
  const bundled = parseSupportersJson(BUNDLED_SUPPORTERS_JSON)

  // 1. 优先联网拉取 main 分支最新 docs/donate/supporters.json
  try {
    const resp = await fetchImpl(
      `${GITHUB_API_BASE}/repos/TNT-Likely/BeeCount/contents/docs/donate/supporters.json`,
      {
        headers,
        signal: createTimeoutSignal(timeoutMs),
      },
    )
    if (resp.status === 200) {
      const body = (await resp.json()) as Record<string, unknown>
      const decoded = decodeGitHubFileContent(body)
      if (decoded && decoded.trim()) {
        const parsed = parseSupportersJson(decoded)
        try {
          cachedSaver(decoded)
        } catch {
          // ignore storage failures
        }
        return mergeWithBundledBaseline(parsed, bundled)
      }
    }
  } catch {
    // fallback to cache / README / bundled
  }

  // 2. 回退到本机动态缓存过的最新 supporters.json
  try {
    const cachedRaw = cachedLoader()
    if (cachedRaw && cachedRaw.trim()) {
      return mergeWithBundledBaseline(parseSupportersJson(cachedRaw), bundled)
    }
  } catch {
    // ignore
  }

  // 3. 回退解析远端 README.md 的支持者表格
  try {
    const resp = await fetchImpl(
      `${GITHUB_API_BASE}/repos/TNT-Likely/BeeCount/contents/README.md`,
      {
        headers,
        signal: createTimeoutSignal(timeoutMs),
      },
    )
    if (resp.status === 200) {
      const body = (await resp.json()) as Record<string, unknown>
      const decoded = decodeGitHubFileContent(body)
      if (decoded && decoded.trim()) {
        const fromReadme = parseReadmeSupporters(decoded)
        if (Object.keys(fromReadme.supportersByLogin).length > 0) {
          return mergeWithBundledBaseline(fromReadme, bundled)
        }
      }
    }
  } catch {
    // ignore
  }

  // 4. 最终兜底：内置基线数据
  return bundled
}

/**
 * 浏览器端使用只读 PAT 直接核验 GitHub 身份并汇总核心 3 仓贡献与捐赠支持状态。
 *
 * 错误分类：
 * - 401 / 非限流 403 -> `GitHubTokenInvalidError`（含 `status`）
 * - 403 / 429 且 `x-ratelimit-remaining === 0` -> `GitHubRateLimitExceededError`
 * - 网络异常 / 超时 / 5xx -> `GitHubNetworkError`（调用方不得清除已有同步数据）
 */
export async function verifyAndFetchGitHubProfile(
  rawToken: string,
  options: VerifyGitHubOptions = {},
): Promise<GitHubCommunityProfile> {
  const token = rawToken.trim()
  if (!token) {
    throw new GitHubTokenInvalidError('Token is empty')
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const now = options.now ?? (() => Date.now())
  const timeoutMs = options.timeoutMs ?? GITHUB_REQUEST_TIMEOUT_MS
  const cachedLoader =
    options.cachedSupportersLoader ?? readCachedSupportersFromStorage
  const cachedSaver =
    options.cachedSupportersSaver ?? saveCachedSupportersToStorage
  const headers = buildGitHubHeaders(token)

  // 1. 校验 Token 并读取身份与实时速率配额
  let userResp: Response
  try {
    userResp = await fetchImpl(`${GITHUB_API_BASE}/user`, {
      headers,
      signal: createTimeoutSignal(timeoutMs),
    })
  } catch (err) {
    throw new GitHubNetworkError(
      err instanceof Error ? err.message : 'Unable to reach GitHub',
    )
  }

  const userRateLimit = parseRateLimitHeaders(userResp.headers)
  if (userResp.status === 401) {
    throw new GitHubTokenInvalidError('HTTP 401', 401)
  }
  if (userResp.status === 403 || userResp.status === 429) {
    if (userRateLimit && userRateLimit.remaining === 0) {
      throw new GitHubRateLimitExceededError('Rate limit exceeded', userRateLimit)
    }
    throw new GitHubTokenInvalidError(`HTTP ${userResp.status}`, userResp.status)
  }
  if (userResp.status >= 500) {
    throw new GitHubNetworkError(`HTTP ${userResp.status}`, userResp.status)
  }
  if (userResp.status !== 200) {
    throw new GitHubNetworkError(
      `GitHub /user failed: HTTP ${userResp.status}`,
      userResp.status,
    )
  }

  let userData: Record<string, unknown>
  try {
    const parsed = (await userResp.json()) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new GitHubTokenInvalidError('Invalid user payload')
    }
    userData = parsed as Record<string, unknown>
  } catch (err) {
    if (err instanceof GitHubTokenInvalidError) throw err
    throw new GitHubNetworkError('Invalid JSON response from GitHub /user')
  }

  const login = typeof userData.login === 'string' ? userData.login.trim() : ''
  if (!login) {
    throw new GitHubTokenInvalidError('Missing login')
  }
  const displayName =
    typeof userData.name === 'string' && userData.name.trim()
      ? userData.name.trim()
      : null
  const avatarUrl =
    typeof userData.avatar_url === 'string' && userData.avatar_url.trim()
      ? userData.avatar_url.trim()
      : null

  // 2. 并行拉取核心 3 仓 PR / Issue / Commits、Star 状态与支持者清单
  const [prByRepo, issueByRepo, commitCounts, starredMainRepo, registry] =
    await Promise.all([
      fetchSearchRepoCounts(
        fetchImpl,
        headers,
        buildRepoSearchQuery(login, 'pr', true),
        timeoutMs,
      ),
      fetchSearchRepoCounts(
        fetchImpl,
        headers,
        buildRepoSearchQuery(login, 'issue', false),
        timeoutMs,
      ),
      Promise.all(
        BEECOUNT_ECOSYSTEM_REPOS.map((repo) =>
          fetchRepoCommitCount(fetchImpl, headers, repo, login, timeoutMs),
        ),
      ),
      fetchStarredMainRepo(fetchImpl, headers, timeoutMs),
      fetchSupportersRegistry(
        fetchImpl,
        headers,
        timeoutMs,
        cachedLoader,
        cachedSaver,
      ),
    ])

  const contributions: GitHubRepoContribution[] = BEECOUNT_ECOSYSTEM_REPOS.map(
    (repo, idx) => {
      const key = repo.fullName.toLowerCase()
      return {
        repo: repo.name,
        commits: commitCounts[idx] ?? 0,
        mergedPrs: prByRepo[key] ?? 0,
        issues: issueByRepo[key] ?? 0,
      }
    },
  )

  const loginLower = login.toLowerCase()
  const isMaintainer =
    BUILT_IN_MAINTAINER_SET.has(loginLower) || registry.maintainers.has(loginLower)
  const donation = registry.supportersByLogin[loginLower] ?? null

  return {
    login,
    ...(displayName ? { displayName } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
    isMaintainer,
    starredMainRepo,
    contributions,
    ...(donation ? { donation } : {}),
    donationThresholds: registry.thresholds,
    ...(userRateLimit ? { rateLimit: userRateLimit } : {}),
    fetchedAt: now(),
  }
}
