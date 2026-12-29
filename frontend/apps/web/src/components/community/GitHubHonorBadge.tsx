import type { CSSProperties, ReactNode } from 'react'
import { Code2, Coffee, Heart, Shield, Star, Zap } from 'lucide-react'

import type { GitHubCommunityProfile } from '@beecount/api-client'
import {
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  useT,
} from '@beecount/ui'

import {
  ALL_HONOR_TIERS,
  getPrimaryHonorTier,
  hasUnlockedTier,
  type GitHubHonorTier,
} from '../../lib/githubCommunity'

/** 荣誉等级本地化文案键。 */
export function honorTierLabelKey(tier: Exclude<GitHubHonorTier, 'none'>): string {
  return `github.tier.${tier}`
}

/** GitHub 标志 SVG（轻量内联，避免图标库版本差异）。 */
export function GitHubMarkIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('h-3.5 w-3.5 shrink-0', className)}
      aria-hidden
    >
      <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
      <path d="M9 18c-4.51 2-5-2-7-2" />
    </svg>
  )
}

/** 最高级「蜂巢共创者」三峰皇冠 SVG（与 App `_CrownGlyphPainter` 对齐）。 */
function CoCreatorCrownSvg({
  size,
  className,
}: {
  size: number
  className?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={cn('shrink-0', className)}
      aria-hidden
    >
      <path d="M2.4 18.7L1.5 8.2L7.2 13L12 5.3L16.8 13L22.5 8.2L21.6 18.7Z" />
      <rect x="2.9" y="19.2" width="18.2" height="2.6" rx="1.2" />
      <circle cx="1.7" cy="6.7" r="1.45" />
      <circle cx="12" cy="3.8" r="1.45" />
      <circle cx="22.3" cy="6.7" r="1.45" />
    </svg>
  )
}

/** 按 7 级荣誉渲染对应图标，最高级 `coCreator` 使用专属三峰皇冠。 */
export function CommunityTierGlyph({
  tier,
  size = 12,
  className,
}: {
  tier: GitHubHonorTier
  size?: number
  className?: string
}) {
  if (tier === 'none') return null
  if (tier === 'coCreator') {
    return <CoCreatorCrownSvg size={size} className={className} />
  }
  const style: CSSProperties = { width: size, height: size }
  const common = cn('shrink-0', className)
  switch (tier) {
    case 'coreContributor':
      return <Zap style={style} className={common} aria-hidden />
    case 'builder':
      return <Code2 style={style} className={common} aria-hidden />
    case 'hiveGuardian':
      return <Shield style={style} className={common} aria-hidden />
    case 'goldPatron':
      return <Heart style={style} className={common} aria-hidden />
    case 'supporter':
      return <Coffee style={style} className={common} aria-hidden />
    case 'stargazer':
      return <Star style={style} className={common} aria-hidden />
  }
}

interface TierVisualConfig {
  ringGradient?: string
  hasOuterGoldWire?: boolean
  dashedRing?: boolean
  iconClass: string
  badgeClass: string
  cornerBorderClass: string
  emblemChar: string
}

const TIER_VISUALS: Record<Exclude<GitHubHonorTier, 'none'>, TierVisualConfig> = {
  coCreator: {
    ringGradient:
      'conic-gradient(#F8C91C, #D97706, #2E7D78, #5FB4AD, #3B5284, #F8C91C)',
    hasOuterGoldWire: true,
    iconClass: 'text-[#C47A10] dark:text-[#F8C91C]',
    badgeClass:
      'border-[#D9931E]/55 bg-[linear-gradient(90deg,rgba(248,201,28,0.28),rgba(46,125,120,0.20))] text-[#1B2832] dark:border-[#D9931E]/65 dark:bg-[linear-gradient(90deg,rgba(248,201,28,0.28),rgba(95,180,173,0.24))] dark:text-[#FFF5D6]',
    cornerBorderClass: 'border-[#F8C91C]/75',
    emblemChar: '共',
  },
  coreContributor: {
    ringGradient:
      'conic-gradient(#2E7D78, #5FB4AD, #3B5284, #7C96D6, #2E7D78)',
    iconClass: 'text-[#2E7D78] dark:text-[#7ED4CC]',
    badgeClass:
      'border-[#2E7D78]/40 bg-[linear-gradient(90deg,rgba(46,125,120,0.18),rgba(59,82,132,0.18))] text-[#244A5C] dark:border-[#7C96D6]/40 dark:bg-[linear-gradient(90deg,rgba(95,180,173,0.22),rgba(124,150,214,0.22))] dark:text-[#B5D6F5]',
    cornerBorderClass: 'border-[#2E7D78]/45 dark:border-[#7ED4CC]/45',
    emblemChar: '核',
  },
  builder: {
    ringGradient: 'conic-gradient(#2E7D78, #67B8B0, #2E7D78)',
    iconClass: 'text-[#2E7D78] dark:text-[#86DCD4]',
    badgeClass:
      'border-[#2E7D78]/35 bg-[#2E7D78]/15 text-[#1F635E] dark:border-[#5FB4AD]/40 dark:bg-[#5FB4AD]/20 dark:text-[#86DCD4]',
    cornerBorderClass: 'border-[#2E7D78]/40 dark:border-[#5FB4AD]/45',
    emblemChar: '筑',
  },
  hiveGuardian: {
    ringGradient:
      'conic-gradient(#B86B11, #F8C91C, #FFF3C4, #D97706, #B86B11)',
    hasOuterGoldWire: true,
    iconClass: 'text-[#B86814] dark:text-[#F8C91C]',
    badgeClass:
      'border-[#C87A19]/45 bg-[linear-gradient(90deg,rgba(248,201,28,0.24),rgba(184,74,66,0.16))] text-[#8C450C] dark:border-[#F8C91C]/50 dark:bg-[linear-gradient(90deg,rgba(248,201,28,0.24),rgba(224,116,102,0.20))] dark:text-[#FDE08A]',
    cornerBorderClass: 'border-[#F8C91C]/70',
    emblemChar: '守',
  },
  goldPatron: {
    ringGradient:
      'conic-gradient(#C87A19, #F8C91C, #FDE68A, #B45309, #C87A19)',
    iconClass: 'text-[#C87A19] dark:text-[#F8CA6B]',
    badgeClass:
      'border-[#C87A19]/40 bg-[#F5B84E]/20 text-[#9A580A] dark:border-[#F5B84E]/40 dark:bg-[#F5B84E]/20 dark:text-[#F8CA6B]',
    cornerBorderClass: 'border-[#C87A19]/45 dark:border-[#F8CA6B]/45',
    emblemChar: '金',
  },
  supporter: {
    ringGradient: 'conic-gradient(#E5B869, #F3D598, #C87A19, #E5B869)',
    iconClass: 'text-[#C87A19] dark:text-[#F8CA6B]',
    badgeClass:
      'border-[#C87A19]/35 bg-[#C87A19]/15 text-[#9A580A] dark:border-[#F5B84E]/35 dark:bg-[#F5B84E]/18 dark:text-[#F8CA6B]',
    cornerBorderClass: 'border-[#C87A19]/40 dark:border-[#F5B84E]/40',
    emblemChar: '暖',
  },
  stargazer: {
    dashedRing: true,
    iconClass: 'text-slate-500 dark:text-slate-300',
    badgeClass:
      'border-slate-500/30 bg-slate-500/15 text-slate-600 dark:border-slate-400/30 dark:bg-slate-400/15 dark:text-slate-200',
    cornerBorderClass: 'border-slate-400/45',
    emblemChar: '星',
  },
}

export interface CommunityAvatarHaloProps {
  tier: GitHubHonorTier
  enabled?: boolean
  /** 内部头像直径（px）：个人资料卡 64，顶栏 32，弹窗预览 36 */
  size?: number
  /** 顶栏紧凑态：外圈紧贴尺寸，不渲染右下角标 */
  compact?: boolean
  children: ReactNode
  className?: string
}

/**
 * 头像外圈荣誉光环 + 右下角等级角标。
 * - `size={64}` 用于个人资料卡头像
 * - `size={32} compact` 用于顶栏右上角头像
 */
export function CommunityAvatarHalo({
  tier,
  enabled = true,
  size = 64,
  compact = false,
  children,
  className,
}: CommunityAvatarHaloProps) {
  if (!enabled || tier === 'none') {
    return (
      <div className={cn('relative inline-flex shrink-0', className)}>
        {children}
      </div>
    )
  }

  const visual = TIER_VISUALS[tier]

  if (compact) {
    const ringStyle: CSSProperties = visual.dashedRing
      ? {}
      : {
          background: visual.ringGradient,
          boxShadow: visual.hasOuterGoldWire
            ? '0 0 0 1px rgba(248, 201, 28, 0.55)'
            : undefined,
        }
    return (
      <div
        data-honor-halo={tier}
        style={{ width: size, height: size, ...ringStyle }}
        className={cn(
          'relative inline-flex shrink-0 items-center justify-center rounded-full p-[2px]',
          visual.dashedRing &&
            'border-[1.5px] border-dashed border-slate-400/80 dark:border-slate-400/75',
          className,
        )}
      >
        <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-card p-[1px]">
          {children}
        </div>
      </div>
    )
  }

  const ringPad =
    tier === 'coCreator' || tier === 'hiveGuardian' ? 3 : 2.5
  const innerGap = 2
  const outerSize = size + (ringPad + innerGap) * 2
  const dotSize = Math.max(16, Math.min(22, Math.round(size * 0.34)))
  const glyphSize = Math.max(10, Math.round(dotSize * 0.58))

  const ringStyle: CSSProperties = visual.dashedRing
    ? { width: outerSize, height: outerSize, padding: ringPad }
    : {
        width: outerSize,
        height: outerSize,
        padding: ringPad,
        background: visual.ringGradient,
        boxShadow: visual.hasOuterGoldWire
          ? '0 0 0 1.25px rgba(248, 201, 28, 0.58)'
          : undefined,
      }

  return (
    <div
      data-honor-halo={tier}
      style={ringStyle}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-full',
        visual.dashedRing &&
          'border-[1.8px] border-dashed border-slate-400/85 dark:border-slate-400/75',
        className,
      )}
    >
      <div
        style={{ padding: innerGap }}
        className="flex h-full w-full items-center justify-center rounded-full bg-card"
      >
        <div
          style={{ width: size, height: size }}
          className="relative flex items-center justify-center overflow-hidden rounded-full"
        >
          {children}
        </div>
      </div>

      {/* 右下角等级图标角标（pointer-events-none 避免遮挡头像点击） */}
      <span
        style={{ width: dotSize, height: dotSize }}
        className={cn(
          'pointer-events-none absolute -bottom-0.5 -right-0.5 z-10 flex items-center justify-center rounded-full border bg-card shadow-sm',
          visual.cornerBorderClass,
        )}
        aria-hidden
      >
        <CommunityTierGlyph
          tier={tier}
          size={glyphSize}
          className={visual.iconClass}
        />
      </span>
    </div>
  )
}

export interface CommunityHonorBadgeProps {
  tier: GitHubHonorTier
  compact?: boolean
  onClick?: () => void
  className?: string
}

/** 荣誉等级胶囊徽章（个人资料卡昵称旁 / 顶栏下拉菜单 / 荣誉体系弹窗共用）。 */
export function CommunityHonorBadge({
  tier,
  compact = false,
  onClick,
  className,
}: CommunityHonorBadgeProps) {
  const t = useT()
  if (tier === 'none') return null
  const visual = TIER_VISUALS[tier]
  const label = t(honorTierLabelKey(tier))
  const sharedClass = cn(
    'inline-flex max-w-full items-center gap-1 rounded-full border font-semibold leading-tight',
    compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-0.5 text-[11px]',
    visual.badgeClass,
    onClick && 'cursor-pointer transition hover:-translate-y-px hover:brightness-95',
    className,
  )

  const content = (
    <>
      <CommunityTierGlyph
        tier={tier}
        size={compact ? 11 : 12.5}
        className={visual.iconClass}
      />
      <span className="truncate">{label}</span>
    </>
  )

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={sharedClass}
        title={t('github.honorTiers.openHint')}
      >
        {content}
      </button>
    )
  }

  return <span className={sharedClass}>{content}</span>
}

export interface CommunityHonorTiersDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  profile?: GitHubCommunityProfile | null
}

/** 7 级社区荣誉等级体系弹窗（双轨累计规则 + Web 光环徽章 + App 同步奖励）。 */
export function CommunityHonorTiersDialog({
  open,
  onOpenChange,
  profile,
}: CommunityHonorTiersDialogProps) {
  const t = useT()
  const primaryTier = profile ? getPrimaryHonorTier(profile) : 'none'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('github.honorTiers.title')}</DialogTitle>
          <DialogDescription>{t('github.honorTiers.subtitle')}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2">
          {ALL_HONOR_TIERS.map((tier) => {
            const visual = TIER_VISUALS[tier]
            const isCurrent = profile != null && primaryTier === tier
            const isUnlocked = profile != null && hasUnlockedTier(profile, tier)
            const isSupreme = tier === 'coCreator'

            let statusText: string
            let statusClass: string
            if (isCurrent) {
              statusText = isSupreme
                ? t('github.honorTiers.status.currentHighest')
                : t('github.honorTiers.status.current')
              statusClass = isSupreme
                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
            } else if (isUnlocked) {
              statusText = t('github.honorTiers.status.unlocked')
              statusClass =
                'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
            } else {
              statusText = t('github.honorTiers.status.locked')
              statusClass = 'bg-muted text-muted-foreground'
            }

            return (
              <div
                key={tier}
                data-unlocked={String(isUnlocked)}
                className={cn(
                  'flex items-start gap-3 rounded-xl border p-3 transition-colors',
                  isSupreme && 'sm:col-span-2',
                  isCurrent
                    ? 'border-amber-500/60 bg-amber-500/10 dark:border-amber-400/50 dark:bg-amber-400/10'
                    : isUnlocked
                      ? 'border-primary/40 bg-primary/5'
                      : 'border-border/60 bg-muted/20',
                )}
              >
                <CommunityAvatarHalo tier={tier} size={36}>
                  <div className="flex h-full w-full items-center justify-center bg-amber-400/20 text-sm font-bold text-amber-900 dark:bg-amber-400/20 dark:text-amber-100">
                    {visual.emblemChar}
                  </div>
                </CommunityAvatarHalo>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CommunityHonorBadge tier={tier} compact />
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[10px] font-semibold leading-none',
                        statusClass,
                      )}
                    >
                      {statusText}
                    </span>
                  </div>
                  <p className="text-xs font-medium leading-snug text-foreground">
                    {t(`github.honorTiers.rule.${tier}`)}
                  </p>
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    {t(`github.honorTiers.reward.${tier}`)}
                  </p>
                </div>
              </div>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
