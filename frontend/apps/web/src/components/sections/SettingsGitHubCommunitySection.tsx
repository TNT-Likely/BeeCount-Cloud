import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cloud,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  RefreshCw,
  Star,
  Unlink,
} from 'lucide-react'

import {
  patchProfileMe,
  type GitHubCommunitySyncPayload,
} from '@beecount/api-client'
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  useT,
  useToast,
} from '@beecount/ui'

import { useAuth } from '../../context/AuthContext'
import { localizeError } from '../../i18n/errors'
import {
  BEECOUNT_ECOSYSTEM_REPOS,
  DEFAULT_DONATION_THRESHOLDS,
  GITHUB_DONATION_REGISTER_URL,
  GITHUB_TOKEN_CREATE_URL,
  GitHubNetworkError,
  GitHubRateLimitExceededError,
  GitHubTokenInvalidError,
  formatDonationYuan,
  getContributionStats,
  getDonationTier,
  hasDonationHonor,
  isEffectiveMaintainer,
  isGitHubCommunityBound,
  isGitHubProfileStale,
  maskGitHubToken,
  mergeGitHubRewardPrefs,
  resolveGitHubAvatarUrl,
  verifyAndFetchGitHubProfile,
} from '../../lib/githubCommunity'
import {
  CommunityHonorTiersDialog,
  GitHubMarkIcon,
  honorTierLabelKey,
} from '../community/GitHubHonorBadge'

interface Props {
  onOpenTiers?: () => void
}

function formatCheckedAt(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '-'
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return '-'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const REPO_META_BY_NAME = new Map(
  BEECOUNT_ECOSYSTEM_REPOS.map((repo) => [repo.name.toLowerCase(), repo]),
)

/**
 * 设置页 - GitHub 社区荣誉管理卡片。
 *
 * - 浏览器直连 `https://api.github.com` 核验只读 PAT，汇总核心 3 仓贡献与捐赠支持名单。
 * - 通过 `PATCH /profile/me { github_community }` 与 BeeCount Cloud 及 App 双向同步。
 * - Web 端仅展示并控制「头像荣誉光环与身份徽章」1 个开关（保留 App 其余奖励偏好，
 *   绝不在 Web 展示移动端典藏皮肤卡片、致谢语或海报落款印开关）。
 */
export function SettingsGitHubCommunitySection({ onOpenTiers }: Props) {
  const t = useT()
  const toast = useToast()
  const { token, profileMe, refreshProfile } = useAuth()

  const community = profileMe?.github_community ?? null
  const savedToken = community?.token?.trim() ?? ''
  const tokenInvalid = Boolean(community?.tokenInvalid)
  const profile = community?.profile ?? null
  const isBound = isGitHubCommunityBound(community)
  const showHaloAndBadge = community?.prefs?.showHaloAndBadge ?? true

  const [patInput, setPatInput] = useState('')
  const [showPat, setShowPat] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [prefsSaving, setPrefsSaving] = useState(false)
  const [unbinding, setUnbinding] = useState(false)
  const [unbindDialogOpen, setUnbindDialogOpen] = useState(false)
  const [internalTiersOpen, setInternalTiersOpen] = useState(false)
  const [inlineError, setInlineError] = useState<string | null>(null)
  const [avatarLoadError, setAvatarLoadError] = useState(false)

  // 记录已尝试 24h 静默刷新的快照键，防止失败时重复循环请求
  const silentRefreshAttemptedRef = useRef<string | null>(null)
  const latestSavedTokenRef = useRef(savedToken)
  latestSavedTokenRef.current = savedToken

  const avatarUrl = useMemo(
    () => (profile ? resolveGitHubAvatarUrl(profile) : null),
    [profile],
  )
  useEffect(() => {
    setAvatarLoadError(false)
  }, [avatarUrl])

  // 24h 静默刷新（SWR）：仅当有有效 token、未标记失效且 fetchedAt 超过 24 小时触发；
  // 仅在 HTTP 401 时标记 tokenInvalid: true，网络/限流/5xx 绝不清除已有同步数据。
  useEffect(() => {
    if (!token || !community || verifying || refreshing || unbinding) return
    if (!isGitHubProfileStale(community)) return
    const activeToken = community.token?.trim() ?? ''
    if (!activeToken) return

    const attemptKey = `${activeToken}:${community.profile?.fetchedAt ?? 'none'}`
    if (silentRefreshAttemptedRef.current === attemptKey) return
    silentRefreshAttemptedRef.current = attemptKey

    let cancelled = false
    void (async () => {
      try {
        const freshProfile = await verifyAndFetchGitHubProfile(activeToken)
        if (cancelled || latestSavedTokenRef.current !== activeToken) return
        const nextPayload: GitHubCommunitySyncPayload = {
          ...community,
          version: 1,
          token: activeToken,
          tokenInvalid: false,
          updatedAt: Date.now(),
          profile: freshProfile,
          prefs: mergeGitHubRewardPrefs(community.prefs, {}),
        }
        await patchProfileMe(token, { github_community: nextPayload })
        if (!cancelled) {
          await refreshProfile()
        }
      } catch (err) {
        if (cancelled || latestSavedTokenRef.current !== activeToken) return
        if (err instanceof GitHubTokenInvalidError && err.status === 401) {
          try {
            await patchProfileMe(token, {
              github_community: {
                ...community,
                version: 1,
                token: activeToken,
                tokenInvalid: true,
                updatedAt: Date.now(),
                prefs: mergeGitHubRewardPrefs(community.prefs, {}),
              },
            })
            if (!cancelled) {
              await refreshProfile()
            }
          } catch {
            // 写回失败不影响已有界面态
          }
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [token, community, verifying, refreshing, unbinding, refreshProfile])

  const openTiers = () => {
    if (onOpenTiers) {
      onOpenTiers()
    } else {
      setInternalTiersOpen(true)
    }
  }

  const mapVerifyError = (err: unknown): string => {
    if (err instanceof GitHubTokenInvalidError) {
      return t('github.error.invalidToken')
    }
    if (err instanceof GitHubRateLimitExceededError) {
      return t('github.error.rateLimited')
    }
    if (err instanceof GitHubNetworkError) {
      return t('github.error.network')
    }
    return localizeError(err, t)
  }

  const handleVerifyAndSync = async () => {
    const trimmed = patInput.trim()
    if (!trimmed || verifying) return
    setVerifying(true)
    setInlineError(null)
    try {
      const freshProfile = await verifyAndFetchGitHubProfile(trimmed)
      const nextPayload: GitHubCommunitySyncPayload = {
        version: 1,
        token: trimmed,
        tokenInvalid: false,
        updatedAt: Date.now(),
        profile: freshProfile,
        prefs: mergeGitHubRewardPrefs(community?.prefs, {}),
      }
      await patchProfileMe(token, { github_community: nextPayload })
      await refreshProfile()
      setPatInput('')
      setShowPat(false)
      toast.success(t('github.toast.verified'))
    } catch (err) {
      const message = mapVerifyError(err)
      setInlineError(message)
      toast.error(message)
    } finally {
      setVerifying(false)
    }
  }

  const handleRefresh = async () => {
    if (!savedToken || !community || refreshing) return
    setRefreshing(true)
    setInlineError(null)
    try {
      const freshProfile = await verifyAndFetchGitHubProfile(savedToken)
      const nextPayload: GitHubCommunitySyncPayload = {
        ...community,
        version: 1,
        token: savedToken,
        tokenInvalid: false,
        updatedAt: Date.now(),
        profile: freshProfile,
        prefs: mergeGitHubRewardPrefs(community.prefs, {}),
      }
      await patchProfileMe(token, { github_community: nextPayload })
      await refreshProfile()
      toast.success(t('github.toast.refreshed'))
    } catch (err) {
      if (err instanceof GitHubTokenInvalidError && err.status === 401) {
        try {
          await patchProfileMe(token, {
            github_community: {
              ...community,
              version: 1,
              token: savedToken,
              tokenInvalid: true,
              updatedAt: Date.now(),
              prefs: mergeGitHubRewardPrefs(community.prefs, {}),
            },
          })
          await refreshProfile()
        } catch {
          // ignore secondary failure
        }
      }
      const message = mapVerifyError(err)
      setInlineError(message)
      toast.error(message)
    } finally {
      setRefreshing(false)
    }
  }

  const handleToggleHalo = async () => {
    if (!community || prefsSaving) return
    const nextValue = !showHaloAndBadge
    setPrefsSaving(true)
    try {
      const nextPayload: GitHubCommunitySyncPayload = {
        ...community,
        version: 1,
        updatedAt: Date.now(),
        prefs: mergeGitHubRewardPrefs(community.prefs, {
          showHaloAndBadge: nextValue,
        }),
      }
      await patchProfileMe(token, { github_community: nextPayload })
      await refreshProfile()
      toast.success(t('github.toast.prefsSaved'))
    } catch (err) {
      toast.error(localizeError(err, t))
    } finally {
      setPrefsSaving(false)
    }
  }

  const handleConfirmUnbind = async () => {
    if (unbinding) return
    setUnbinding(true)
    try {
      await patchProfileMe(token, { github_community: {} })
      await refreshProfile()
      setUnbindDialogOpen(false)
      setPatInput('')
      setShowPat(false)
      setInlineError(null)
      toast.success(t('github.toast.unbound'))
    } catch (err) {
      toast.error(localizeError(err, t))
    } finally {
      setUnbinding(false)
    }
  }

  const stats = useMemo(
    () => (profile ? getContributionStats(profile) : null),
    [profile],
  )
  const donationTier = profile ? getDonationTier(profile) : 'none'
  const donationMatched = profile ? hasDonationHonor(profile) : false
  const maintainer = profile ? isEffectiveMaintainer(profile) : false
  const thresholds = profile?.donationThresholds ?? DEFAULT_DONATION_THRESHOLDS
  const hasRealDonationRecord = Boolean(
    profile?.donation && profile.donation.amountCny >= thresholds.supporter,
  )

  const rateLimit = profile?.rateLimit ?? null
  const quotaPillClass = useMemo(() => {
    if (!rateLimit) return ''
    if (rateLimit.remaining <= 0) {
      return 'bg-destructive/15 text-destructive'
    }
    if (rateLimit.limit > 0 && rateLimit.remaining / rateLimit.limit < 0.15) {
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
    }
    return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
  }, [rateLimit])

  const maskedToken = maskGitHubToken(savedToken)
  const ghDisplayName = profile?.displayName?.trim() || profile?.login || ''
  const ghInitials = ghDisplayName.slice(0, 2).toUpperCase() || 'GH'

  return (
    <Card id="github-community-section" className="bc-panel scroll-mt-24">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="flex items-center gap-2">
            <GitHubMarkIcon className="h-4 w-4 text-foreground" />
            <span>{t('github.title')}</span>
          </CardTitle>

          {isBound ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              <Cloud className="h-3 w-3" />
              {t('github.status.synced')}
            </span>
          ) : tokenInvalid ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-destructive/15 px-2.5 py-0.5 text-[11px] font-semibold text-destructive">
              <AlertTriangle className="h-3 w-3" />
              {t('github.status.expired')}
            </span>
          ) : verifying ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-semibold text-primary">
              <Loader2 className="h-3 w-3 animate-spin" />
              {t('github.status.verifying')}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
              {t('github.status.unbound')}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={openTiers}
          className="inline-flex items-center gap-1 text-xs font-semibold text-amber-600 transition hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300"
        >
          <span>{t('github.honorTiers.link')}</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* 401 失效提示条 */}
        {tokenInvalid && savedToken ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{t('github.expired.banner', { token: maskedToken })}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 border-destructive/30 text-xs text-destructive hover:bg-destructive/10"
              onClick={() => setUnbindDialogOpen(true)}
            >
              {t('github.passport.unbind')}
            </Button>
          </div>
        ) : null}

        {/* 操作错误提示条 */}
        {inlineError ? (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{inlineError}</span>
          </div>
        ) : null}

        {!isBound || !profile ? (
          /* ==================== 未绑定 / 令牌失效重新配置态 ==================== */
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('github.bind.desc')}
            </p>

            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void handleVerifyAndSync()
              }}
            >
              <div className="relative min-w-[220px] flex-1">
                <Input
                  type={showPat ? 'text' : 'password'}
                  value={patInput}
                  onChange={(e) => setPatInput(e.target.value)}
                  placeholder={t('github.bind.placeholder')}
                  aria-label={t('github.bind.tokenLabel')}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={verifying}
                  className="h-9 pr-9 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowPat((prev) => !prev)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition hover:text-foreground"
                  aria-label={
                    showPat ? t('github.bind.hideToken') : t('github.bind.showToken')
                  }
                >
                  {showPat ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              <Button
                type="submit"
                size="sm"
                className="h-9 px-4 text-xs font-semibold"
                disabled={verifying || !patInput.trim()}
              >
                {verifying ? (
                  <>
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    {t('github.bind.verifying')}
                  </>
                ) : (
                  t('github.bind.verifyAndSync')
                )}
              </Button>

              <a
                href={GITHUB_TOKEN_CREATE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground transition hover:bg-muted"
              >
                <span>{t('github.bind.createToken')}</span>
                <ExternalLink className="h-3 w-3 text-muted-foreground" />
              </a>
            </form>

            <div className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
              <Lock className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{t('github.bind.securityNote')}</span>
            </div>

            <div className="grid gap-2 pt-1 sm:grid-cols-3">
              <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
                <p className="text-xs font-semibold text-foreground">
                  {t('github.benefit.repos.title')}
                </p>
                <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                  {t('github.benefit.repos.desc')}
                </p>
              </div>
              <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
                <p className="text-xs font-semibold text-foreground">
                  {t('github.benefit.donation.title')}
                </p>
                <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                  {t('github.benefit.donation.desc')}
                </p>
              </div>
              <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
                <p className="text-xs font-semibold text-foreground">
                  {t('github.benefit.sync.title')}
                </p>
                <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                  {t('github.benefit.sync.desc')}
                </p>
              </div>
            </div>
          </div>
        ) : (
          /* ==================== 已绑定态：社区护照 + 左右双栏 + 单一光环徽章开关 ==================== */
          <div className="space-y-3">
            {/* 社区护照条 */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/20 px-3.5 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border/60 bg-primary/15 text-xs font-bold text-foreground">
                  {avatarUrl && !avatarLoadError ? (
                    <img
                      src={avatarUrl}
                      alt={profile.login}
                      className="h-full w-full object-cover"
                      onError={() => setAvatarLoadError(true)}
                    />
                  ) : (
                    ghInitials
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {ghDisplayName}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      @{profile.login}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <Star
                        className={`h-3 w-3 ${
                          profile.starredMainRepo
                            ? 'fill-amber-400 text-amber-500'
                            : 'text-muted-foreground/60'
                        }`}
                      />
                      {profile.starredMainRepo
                        ? t('github.passport.starred')
                        : t('github.passport.notStarred')}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                    PAT: {maskedToken} ·{' '}
                    {t('github.passport.lastChecked', {
                      time: formatCheckedAt(profile.fetchedAt),
                    })}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {rateLimit ? (
                  <span
                    className={`rounded-md px-2 py-1 font-mono text-[11px] font-semibold tabular-nums ${quotaPillClass}`}
                    title={t('github.passport.quotaTooltip')}
                  >
                    {t('github.passport.quota', {
                      remaining: rateLimit.remaining.toLocaleString(),
                      limit: rateLimit.limit.toLocaleString(),
                    })}
                  </span>
                ) : null}

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2.5 text-xs"
                  onClick={() => void handleRefresh()}
                  disabled={refreshing || unbinding}
                >
                  <RefreshCw
                    className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`}
                  />
                  <span>{t('github.passport.refresh')}</span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setUnbindDialogOpen(true)}
                  disabled={refreshing || unbinding}
                >
                  <Unlink className="h-3 w-3" />
                  <span>{t('github.passport.unbind')}</span>
                </Button>
              </div>
            </div>

            {/* 左右双栏：左 核心 3 仓贡献统计 | 右 项目捐赠支持核验 */}
            <div className="grid gap-3 md:grid-cols-[1.15fr_0.85fr]">
              {/* 左栏：核心 3 仓贡献统计 */}
              <div className="rounded-xl border border-border/60 bg-muted/20 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {t('github.contributions.title')}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {t('github.contributions.coverage', {
                      active: stats?.activeRepoCount ?? 0,
                      total: BEECOUNT_ECOSYSTEM_REPOS.length,
                    })}
                  </span>
                </div>

                <div className="my-2.5 grid grid-cols-3 gap-2 tabular-nums">
                  <div className="rounded-lg border border-border/60 bg-card px-2 py-2 text-center">
                    <div className="text-base font-bold text-foreground">
                      {stats?.totalCommits ?? 0}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {t('github.contributions.commits')}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border/60 bg-card px-2 py-2 text-center">
                    <div className="text-base font-bold text-foreground">
                      {stats?.totalMergedPrs ?? 0}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {t('github.contributions.mergedPrs')}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border/60 bg-card px-2 py-2 text-center">
                    <div className="text-base font-bold text-foreground">
                      {stats?.totalIssues ?? 0}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {t('github.contributions.issues')}
                    </div>
                  </div>
                </div>

                {stats && stats.nonEmptyContributions.length > 0 ? (
                  <div className="divide-y divide-border/50">
                    {stats.nonEmptyContributions.map((item) => {
                      const meta = REPO_META_BY_NAME.get(item.repo.toLowerCase())
                      const parts: string[] = []
                      if (item.commits > 0) parts.push(`${item.commits} commits`)
                      if (item.mergedPrs > 0) parts.push(`${item.mergedPrs} PR`)
                      if (item.issues > 0) parts.push(`${item.issues} Issue`)
                      return (
                        <div
                          key={item.repo}
                          className="flex items-center justify-between gap-2 py-1.5 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-foreground">
                              {meta ? meta.fullName : item.repo}
                            </div>
                            {meta ? (
                              <div className="truncate text-[11px] text-muted-foreground">
                                {t(meta.roleKey)}
                              </div>
                            ) : null}
                          </div>
                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                            {parts.join(' · ')}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="pt-1 text-xs leading-relaxed text-muted-foreground">
                    {t('github.contributions.empty')}
                  </p>
                )}
              </div>

              {/* 右栏：项目捐赠支持核验 */}
              <div className="flex flex-col justify-between rounded-xl border border-border/60 bg-muted/20 p-3.5">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      {t('github.donation.title')}
                    </span>
                    {donationMatched && donationTier !== 'none' ? (
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                        {t('github.donation.verified', {
                          tier: t(honorTierLabelKey(donationTier)),
                        })}
                      </span>
                    ) : (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {t('github.donation.unmatched')}
                      </span>
                    )}
                  </div>

                  {hasRealDonationRecord && profile.donation ? (
                    <div className="mt-3 space-y-2">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="text-2xl font-bold tracking-tight tabular-nums text-amber-600 dark:text-amber-400">
                          ¥{formatDonationYuan(profile.donation.amountCny)}
                        </span>
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {t('github.donation.matchedLabel')}
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {t('github.donation.thanks')}
                      </p>
                    </div>
                  ) : maintainer ? (
                    <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                      {t('github.donation.maintainerNote')}
                    </p>
                  ) : (
                    <div className="mt-3 space-y-3">
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {t('github.donation.notFound', { login: profile.login })}
                      </p>
                      <a
                        href={GITHUB_DONATION_REGISTER_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground transition hover:bg-muted"
                      >
                        <span>{t('github.donation.registerAction')}</span>
                        <ExternalLink className="h-3 w-3 text-muted-foreground" />
                      </a>
                    </div>
                  )}
                </div>

                <div className="mt-3 border-t border-border/50 pt-2 text-[11px] text-muted-foreground">
                  {hasRealDonationRecord && profile.donation ? (
                    <span>
                      {t('github.donation.footerAccount', { login: profile.login })}
                      {profile.donation.since
                        ? ` · ${t('github.donation.footerSince', {
                            since: profile.donation.since,
                          })}`
                        : ''}
                    </span>
                  ) : maintainer ? (
                    <span>
                      {t('github.donation.footerAccount', { login: profile.login })}
                    </span>
                  ) : (
                    <span>{t('github.donation.registerHint')}</span>
                  )}
                </div>
              </div>
            </div>

            {/* 底部仅 1 个 Web 荣誉开关：展示头像荣誉光环与身份徽章 */}
            <div className="flex items-center justify-between gap-4 rounded-xl border border-border/60 bg-muted/20 px-4 py-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">
                  {t('github.reward.haloTitle')}
                </p>
                <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                  {t('github.reward.haloDesc')}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={showHaloAndBadge}
                aria-label={t('github.reward.haloTitle')}
                disabled={prefsSaving}
                onClick={() => void handleToggleHalo()}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  showHaloAndBadge ? 'bg-primary' : 'bg-muted-foreground/30'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    showHaloAndBadge ? 'translate-x-[18px]' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </div>
        )}
      </CardContent>

      {/* 解绑二次确认弹窗 */}
      <Dialog open={unbindDialogOpen} onOpenChange={setUnbindDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-destructive">
              {t('github.unbind.title')}
            </DialogTitle>
            <DialogDescription>{t('github.unbind.desc')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setUnbindDialogOpen(false)}
              disabled={unbinding}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleConfirmUnbind()}
              disabled={unbinding}
            >
              {unbinding ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : null}
              {t('github.unbind.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 未外部托管时内部兜底挂载 7 级荣誉体系弹窗 */}
      {!onOpenTiers ? (
        <CommunityHonorTiersDialog
          open={internalTiersOpen}
          onOpenChange={setInternalTiersOpen}
          profile={isBound ? profile : null}
        />
      ) : null}
    </Card>
  )
}
