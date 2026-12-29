import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Camera,
  Check,
  ChevronDown,
  Loader2,
  Moon,
  MoonStar,
  Palette,
  Pencil,
  Sun,
  Sunrise,
  X,
  type LucideIcon,
} from 'lucide-react'

import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  PrimaryColorPicker,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useT,
  useToast,
  usePrimaryColor,
} from '@beecount/ui'

import {
  patchProfileMe,
  uploadProfileAvatar,
  type ProfileAppearance,
} from '@beecount/api-client'
import { CurrencySelectorTrigger } from '@beecount/web-features'

import { useAuth } from '../../context/AuthContext'
import {
  getActiveGitHubHonorTier,
  isGitHubCommunityBound,
} from '../../lib/githubCommunity'
import { mergeProfileAppearance } from '../../lib/profileAppearance'
import { localizeError } from '../../i18n/errors'
import {
  CommunityAvatarHalo,
  CommunityHonorBadge,
  CommunityHonorTiersDialog,
  GitHubMarkIcon,
} from '../community/GitHubHonorBadge'
import { TwoFactorAuthInline } from './TwoFactorAuthSection'
import { SettingsGitHubCommunitySection } from './SettingsGitHubCommunitySection'
import { SettingsExchangeRatesSection } from './SettingsExchangeRatesSection'

const AVATAR_MAX_BYTES = 4 * 1024 * 1024 // 4 MB,跟 server 限制一致
const DISPLAY_NAME_MAX = 60

/** 按本地时段返回欢迎语 i18n key + 配图 —— 5-11 / 11-13 / 13-18 / 18-23 /
 *  23-5。icon 用 lucide-react,不同时段 vibe 不同。 */
function pickGreeting(): { key: string; icon: LucideIcon; tone: string } {
  const h = new Date().getHours()
  if (h >= 5 && h < 11)
    return { key: 'profile.greeting.morning', icon: Sunrise, tone: 'text-amber-500' }
  if (h >= 11 && h < 13)
    return { key: 'profile.greeting.noon', icon: Sun, tone: 'text-amber-500' }
  if (h >= 13 && h < 18)
    return { key: 'profile.greeting.afternoon', icon: Sun, tone: 'text-orange-500' }
  if (h >= 18 && h < 23)
    return { key: 'profile.greeting.evening', icon: MoonStar, tone: 'text-violet-500' }
  return { key: 'profile.greeting.night', icon: Moon, tone: 'text-indigo-400' }
}

/**
 * 设置 - 账号 / 主题色 / 二次验证 / 同步偏好 section。
 *
 * 头像和收支配色现在 web 端也可写 —— 改完会推送 server,然后 server 广播
 * `profile_change` WS,mobile 端 sync_engine 自动 syncMyProfile() 拉新。
 * 实现见 .docs/web-tx-batch-actions.md(同期):API client 多了 patchProfileMe
 * 的 income_is_red / theme_primary_color / appearance 字段 + uploadProfileAvatar。
 */
export function SettingsProfileAppearanceSection() {
  const t = useT()
  const toast = useToast()
  const { token, profileMe, sessionUserId, refreshProfile } = useAuth()
  const { color: primaryColor } = usePrimaryColor()
  const [themeOpen, setThemeOpen] = useState(false)
  const [tiersOpen, setTiersOpen] = useState(false)
  const [avatarUploading, setAvatarUploading] = useState(false)
  const [incomeColorSaving, setIncomeColorSaving] = useState(false)
  const [nameEditing, setNameEditing] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [nameSaving, setNameSaving] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // 欢迎语随时段变化:每分钟刷一次 tick,刚好跨越 11/13/18/23 这些边界时
  // UI 自动更新。useState 持有 tick 数,变了就重新走 useMemo。
  const [greetingTick, setGreetingTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setGreetingTick((n) => n + 1), 60_000)
    return () => clearInterval(id)
  }, [])
  const greeting = useMemo(() => pickGreeting(), [greetingTick])
  // JSX 要求大写起始,把 icon 别名出来
  const GreetingIcon = greeting.icon

  const profileDisplayLabel = useMemo(
    () => profileMe?.display_name?.trim() || profileMe?.email || sessionUserId || '-',
    [profileMe, sessionUserId]
  )
  const profileInitial = useMemo(
    () => profileDisplayLabel.trim().charAt(0).toUpperCase() || '?',
    [profileDisplayLabel]
  )

  const handleAvatarPick = () => {
    fileInputRef.current?.click()
  }

  const handleAvatarSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // 选完后清掉 input,允许同名文件再次触发 onChange
    event.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      toast.error(t('profile.avatar.upload.invalidType'))
      return
    }
    if (file.size > AVATAR_MAX_BYTES) {
      toast.error(t('profile.avatar.upload.tooLarge'))
      return
    }
    setAvatarUploading(true)
    try {
      await uploadProfileAvatar(token, file)
      // server 已广播 profile_change,WS 监听会触发 refreshProfile;这里也立即拉一次
      // 兜底,避免 WS 偶尔丢包或本地连接刚断开。
      await refreshProfile()
      toast.success(t('profile.avatar.upload.success'))
    } catch (err) {
      toast.error(localizeError(err, t))
    } finally {
      setAvatarUploading(false)
    }
  }

  const startNameEdit = () => {
    setNameDraft(profileMe?.display_name?.trim() || '')
    setNameEditing(true)
    // 聚焦 / 选中走 Input 的 onFocus(挂载后会自动 autoFocus)
  }
  const cancelNameEdit = () => {
    setNameEditing(false)
    setNameDraft('')
  }
  const submitNameEdit = async () => {
    if (nameSaving) return
    const next = nameDraft.trim().slice(0, DISPLAY_NAME_MAX)
    const current = profileMe?.display_name?.trim() || ''
    if (next === current) {
      cancelNameEdit()
      return
    }
    setNameSaving(true)
    try {
      // 空字符串 → 允许清空 display_name(回退到展示 email);server 接受空串
      await patchProfileMe(token, { display_name: next })
      await refreshProfile()
      setNameEditing(false)
      setNameDraft('')
      toast.success(t('profile.displayName.saved'))
    } catch (err) {
      toast.error(localizeError(err, t))
    } finally {
      setNameSaving(false)
    }
  }

  const incomeIsRed = profileMe?.income_is_red ?? true

  const handleIncomeColorToggle = async () => {
    if (incomeColorSaving) return
    const next = !incomeIsRed
    setIncomeColorSaving(true)
    try {
      await patchProfileMe(token, { income_is_red: next })
      await refreshProfile()
      toast.success(t('profile.sync.incomeScheme.saved'))
    } catch (err) {
      toast.error(localizeError(err, t))
    } finally {
      setIncomeColorSaving(false)
    }
  }

  // 跨端同步的 GitHub 社区荣誉（Web 端仅应用头像光环与等级徽章，主题色自由选择不锁定）
  const githubCommunity = profileMe?.github_community ?? null
  const isGitHubBound = isGitHubCommunityBound(githubCommunity)
  const activeHonorTier = getActiveGitHubHonorTier(githubCommunity)
  const githubProfile = isGitHubBound ? (githubCommunity?.profile ?? null) : null
  const githubTokenInvalid = Boolean(githubCommunity?.tokenInvalid)

  const scrollToGitHubCommunity = () => {
    document
      .getElementById('github-community-section')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  // 双端共用外观偏好（余额显示格式 / 备注显示方式 / 显示交易时间）。
  // Web 端不渲染也不提供移动端专属的 header_skin / skin_animation，
  // 但 PATCH 时通过 mergeProfileAppearance 整体合并写回，原样保留服务端已存的皮肤字段。
  const appearance = profileMe?.appearance ?? {}
  const compactAmount = appearance.compact_amount ?? false
  const showTransactionTime = appearance.show_transaction_time ?? false
  const noteDisplayMode = appearance.note_display_mode ?? 'category'
  const [appearanceSaving, setAppearanceSaving] = useState(false)

  const saveAppearance = async (patch: Partial<ProfileAppearance>) => {
    if (appearanceSaving) return
    setAppearanceSaving(true)
    try {
      await patchProfileMe(token, {
        appearance: mergeProfileAppearance(profileMe?.appearance, patch),
      })
      await refreshProfile()
      toast.success(t('profile.sync.appearanceSaved'))
    } catch (err) {
      toast.error(localizeError(err, t))
    } finally {
      setAppearanceSaving(false)
    }
  }

  // 主币种(本位币)—— 资产折算目标,跟 mobile prefs `baseCurrency` 同步。
  const primaryCurrency = (profileMe?.primary_currency || '').trim().toUpperCase()
  const [primaryCurrencySaving, setPrimaryCurrencySaving] = useState(false)

  const handlePrimaryCurrencyChange = async (code: string) => {
    const normalized = code.trim().toUpperCase()
    if (primaryCurrencySaving || !normalized || normalized === primaryCurrency) return
    setPrimaryCurrencySaving(true)
    try {
      await patchProfileMe(token, { primary_currency: normalized })
      await refreshProfile()
      toast.success(t('notice.profileUpdated'))
    } catch (err) {
      toast.error(localizeError(err, t))
    } finally {
      setPrimaryCurrencySaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <Card className="bc-panel overflow-hidden">
        <div className="relative">
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-primary/20 via-primary/5 to-transparent" />
          <CardContent className="relative space-y-5 p-6">
            <div className="flex flex-wrap items-center gap-4">
              {/* 头像 — 套用 GitHub 社区荣誉光环 + 右下角等级图标；hover 出 Camera + 暗罩，点击上传 */}
              <CommunityAvatarHalo tier={activeHonorTier} size={64}>
                <button
                  type="button"
                  onClick={handleAvatarPick}
                  disabled={avatarUploading}
                  className={`group relative h-16 w-16 shrink-0 overflow-hidden rounded-full shadow-sm transition disabled:cursor-not-allowed disabled:opacity-60 ${
                    activeHonorTier === 'none'
                      ? 'border-2 border-primary/30 hover:border-primary/60'
                      : 'border-0'
                  }`}
                  aria-label={t('profile.avatar.upload.button') as string}
                  title={t('profile.avatar.upload.button') as string}
                >
                  {profileMe?.avatar_url ? (
                    <img
                      alt={profileDisplayLabel}
                      className="h-full w-full object-cover"
                      src={profileMe.avatar_url}
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-muted text-base font-semibold text-muted-foreground">
                      {profileInitial}
                    </div>
                  )}
                  <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition group-hover:opacity-100">
                    {avatarUploading ? (
                      <Loader2 className="h-4 w-4 animate-spin text-white" />
                    ) : (
                      <Camera className="h-4 w-4 text-white" />
                    )}
                  </div>
                </button>
              </CommunityAvatarHalo>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleAvatarSelected}
              />
              <div className="min-w-0 flex-1">
                {/* 欢迎语图标 + 文案 + display name 同一行 —— icon 按时段切
                    (Sunrise / Sun / MoonStar / Moon),配色 amber/orange/violet/indigo;
                    名字 hover 出 ✏️,点击进入 inline edit。 */}
                {nameEditing ? (
                  <div className="flex items-center gap-1.5">
                    <GreetingIcon
                      className={`h-4 w-4 shrink-0 ${greeting.tone}`}
                      aria-hidden
                    />
                    <span className="shrink-0 text-sm text-muted-foreground">
                      {t(greeting.key)},
                    </span>
                    <Input
                      autoFocus
                      onFocus={(e) => e.currentTarget.select()}
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void submitNameEdit()
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelNameEdit()
                        }
                      }}
                      maxLength={DISPLAY_NAME_MAX}
                      placeholder={profileMe?.email || ''}
                      className="h-8 max-w-[240px] text-base font-semibold"
                      disabled={nameSaving}
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      onClick={() => void submitNameEdit()}
                      disabled={nameSaving}
                      aria-label={t('common.save') as string}
                    >
                      {nameSaving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      onClick={cancelNameEdit}
                      disabled={nameSaving}
                      aria-label={t('common.cancel') as string}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={startNameEdit}
                      className="group/name -ml-1 flex max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left transition hover:bg-muted/40"
                      aria-label={t('profile.displayName.edit') as string}
                    >
                      <GreetingIcon
                        className={`h-4 w-4 shrink-0 ${greeting.tone}`}
                        aria-hidden
                      />
                      <span className="shrink-0 text-sm text-muted-foreground">
                        {t(greeting.key)},
                      </span>
                      <span className="truncate text-lg font-semibold">
                        {profileDisplayLabel}
                      </span>
                      <Pencil className="h-3 w-3 shrink-0 text-muted-foreground opacity-0 transition group-hover/name:opacity-100" />
                    </button>
                    <CommunityHonorBadge
                      tier={activeHonorTier}
                      onClick={() => setTiersOpen(true)}
                    />
                  </div>
                )}
                <p className="truncate text-xs text-muted-foreground">{profileMe?.email || '-'}</p>
              </div>
            </div>

            {/* Inline pills: 主题色 + 二次验证 + GitHub 社区快捷入口 */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setThemeOpen(true)}
                className="group inline-flex items-center gap-2 rounded-full border border-border/60 bg-muted/40 px-3 py-1.5 text-xs font-medium transition hover:bg-muted"
                aria-label={t('profile.theme.title')}
              >
                <Palette className="h-3.5 w-3.5 text-muted-foreground" />
                <span>{t('profile.theme.title')}</span>
                <span
                  className="inline-block h-3.5 w-3.5 rounded-full border border-border/60 shadow-sm"
                  style={{ background: primaryColor }}
                  aria-hidden
                />
                <ChevronDown className="h-3 w-3 text-muted-foreground transition group-hover:translate-y-0.5" />
              </button>
              <TwoFactorAuthInline />
              <button
                type="button"
                onClick={scrollToGitHubCommunity}
                className="group inline-flex items-center gap-2 rounded-full border border-border/60 bg-muted/40 px-3 py-1.5 text-xs font-medium transition hover:bg-muted"
              >
                <GitHubMarkIcon className="text-muted-foreground" />
                <span>
                  {githubProfile
                    ? t('github.pill.bound', { login: githubProfile.login })
                    : githubTokenInvalid
                      ? t('github.pill.expired')
                      : t('github.pill.unbound')}
                </span>
                <ChevronDown className="h-3 w-3 text-muted-foreground transition group-hover:translate-y-0.5" />
              </button>
            </div>
          </CardContent>
        </div>
      </Card>

      <Dialog open={themeOpen} onOpenChange={setThemeOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('profile.theme.title')}</DialogTitle>
            <DialogDescription>{t('profile.theme.desc')}</DialogDescription>
          </DialogHeader>
          <PrimaryColorPicker />
        </DialogContent>
      </Dialog>

      <CommunityHonorTiersDialog
        open={tiersOpen}
        onOpenChange={setTiersOpen}
        profile={githubProfile}
      />

      <Card className="bc-panel">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>{t('profile.sync.title')}</CardTitle>
          <span className="text-[11px] text-muted-foreground">
            {t('profile.sync.sharedOnlyNote')}
          </span>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* 收支配色:可点 toggle —— web 改后 server 广播 profile_change,
              mobile 端 sync_engine 监听到自动拉新 */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <span
                  className="inline-block h-4 w-4 rounded-full ring-2 ring-background"
                  style={{ background: 'rgb(var(--income-rgb))' }}
                  aria-label={t('enum.txType.income')}
                />
                <span className="text-sm">{t('enum.txType.income')}</span>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className="inline-block h-4 w-4 rounded-full ring-2 ring-background"
                  style={{ background: 'rgb(var(--expense-rgb))' }}
                  aria-label={t('enum.txType.expense')}
                />
                <span className="text-sm">{t('enum.txType.expense')}</span>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={handleIncomeColorToggle}
              disabled={incomeColorSaving}
            >
              {incomeColorSaving ? (
                <Loader2 className="mr-1 h-3 w-3 animate-spin" />
              ) : null}
              {incomeIsRed
                ? t('profile.sync.incomeScheme.red')
                : t('profile.sync.incomeScheme.green')}
            </Button>
          </div>

          {/* 3 列跨端共享偏好：余额显示格式 | 备注显示方式 | 显示交易时间 */}
          <div className="grid gap-2 sm:grid-cols-3">
            {/* 余额显示格式:跟 mobile 一样下拉选择 — full(完整金额) / compact(简洁,如 12.3万) */}
            <div className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {t('profile.sync.compactAmount')}
              </p>
              <Select
                value={compactAmount ? 'compact' : 'full'}
                onValueChange={(value) =>
                  void saveAppearance({ compact_amount: value === 'compact' })
                }
                disabled={appearanceSaving}
              >
                <SelectTrigger className="mt-1 h-8 border-0 bg-transparent px-0 text-sm font-medium shadow-none focus:ring-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">{t('profile.sync.compactAmount.full')}</SelectItem>
                  <SelectItem value="compact">{t('profile.sync.compactAmount.compact')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {/* 备注显示方式:下拉 — category(分类优先) / note(备注优先) */}
            <div className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {t('profile.sync.noteDisplay')}
              </p>
              <Select
                value={noteDisplayMode}
                onValueChange={(value) =>
                  void saveAppearance({ note_display_mode: value as 'category' | 'note' })
                }
                disabled={appearanceSaving}
              >
                <SelectTrigger className="mt-1 h-8 border-0 bg-transparent px-0 text-sm font-medium shadow-none focus:ring-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="category">{t('profile.sync.noteDisplay.category')}</SelectItem>
                  <SelectItem value="note">{t('profile.sync.noteDisplay.note')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {/* 显示交易时间:Switch 风格(iOS pill) */}
            <div className="flex flex-col justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {t('profile.sync.showTime')}
              </p>
              <div className="mt-1 flex h-8 items-center justify-between gap-2">
                <span className="text-sm font-medium">
                  {showTransactionTime
                    ? t('profile.sync.showTime.on')
                    : t('profile.sync.showTime.off')}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showTransactionTime}
                  aria-label={t('profile.sync.showTime') as string}
                  disabled={appearanceSaving}
                  onClick={() =>
                    void saveAppearance({ show_transaction_time: !showTransactionTime })
                  }
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                    showTransactionTime ? 'bg-primary' : 'bg-muted-foreground/30'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                      showTransactionTime ? 'translate-x-[18px]' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>

          {/* 主币种(本位币)—— 资产折算目标,与 mobile prefs baseCurrency 同步。
              空值时占位显示「未设置」;旧值不在内置列表会被 currencyOptions 补上。 */}
          <div className="rounded-lg border border-border/60 bg-muted/20 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{t('settings.primaryCurrency')}</p>
                <p className="text-xs text-muted-foreground">
                  {t('settings.primaryCurrency.hint')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {primaryCurrencySaving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                ) : null}
                <CurrencySelectorTrigger
                  value={primaryCurrency}
                  onChange={(value) => void handlePrimaryCurrencyChange(value)}
                  disabled={primaryCurrencySaving}
                  placeholder={t('settings.primaryCurrency.unset')}
                  className="h-8 w-auto min-w-[140px] max-w-[220px] py-1"
                />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* GitHub 社区荣誉（Token + 荣誉档案双向同步，Web 仅应用头像光环与徽章） */}
      <SettingsGitHubCommunitySection onOpenTiers={() => setTiersOpen(true)} />

      {/* 汇率管理小节 —— 主币种未设置时内部渲染空态、不发请求 */}
      <SettingsExchangeRatesSection />
    </div>
  )
}
