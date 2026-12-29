import { useEffect, useState } from 'react'
import type { AIProvider } from '@beecount/api-client'

import {
  type AIProviderTemplate,
  resolveProviderTemplate,
} from '../../lib/aiProviderTemplates'

export type ProviderLogoSize = 'xs' | 'sm' | 'md' | 'lg'

interface ProviderLogoProps {
  template?: AIProviderTemplate | null
  provider?: Pick<AIProvider, 'id' | 'name' | 'templateId' | 'baseUrl'> | null
  unavailable?: boolean
  size?: ProviderLogoSize
  className?: string
}

const CONTAINER_SIZES: Record<ProviderLogoSize, string> = {
  xs: 'h-4 w-4 rounded p-0.5 text-[9px]',
  sm: 'h-6 w-6 rounded-md p-1 text-[11px]',
  md: 'h-8 w-8 rounded-lg p-1.5 text-xs',
  lg: 'h-9 w-9 rounded-lg p-1.5 text-sm',
}

const IMG_SIZES: Record<ProviderLogoSize, string> = {
  xs: 'h-3 w-3',
  sm: 'h-4 w-4',
  md: 'h-5 w-5',
  lg: 'h-5 w-5',
}

/**
 * 统一 AI 服务商官方 SVG Logo 徽标。
 *
 * - 11 家一线主流服务商渲染 `/icons/ai/<id>.svg`，使用柔和浅色圆角底承托，
 *   保证彩色与单色（currentColor）及 Kimi 蓝点在浅色/深色模式下均清晰锐利。
 * - 区域受限不可用配置显示琥珀色 `!`。
 * - 自定义/未知服务商显示干净圆角首字母徽标。
 */
export function ProviderLogo({
  template,
  provider,
  unavailable = false,
  size = 'md',
  className = '',
}: ProviderLogoProps) {
  const resolved = template ?? resolveProviderTemplate(provider)
  const logoPath = !unavailable && resolved && !resolved.isCustom ? resolved.logoPath : undefined
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [logoPath])

  const sizeClass = CONTAINER_SIZES[size]

  if (unavailable) {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center border border-amber-500/30 bg-amber-100 font-semibold text-amber-700 dark:bg-amber-500/20 dark:text-amber-300 ${sizeClass} ${className}`}
      >
        !
      </span>
    )
  }

  if (logoPath && !failed) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border border-border/50 bg-white dark:bg-zinc-100 ${sizeClass} ${className}`}
      >
        <img
          src={logoPath}
          alt={resolved?.name || provider?.name || ''}
          className={`${IMG_SIZES[size]} object-contain select-none`}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
        />
      </span>
    )
  }

  const glyph =
    resolved?.glyph || (provider?.name?.trim().slice(0, 1).toUpperCase() || '?')
  const swatch = resolved?.swatch || '#ECEFF3'
  const tint = resolved?.tint || '#596977'

  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center font-semibold ${sizeClass} ${className}`}
      style={{ backgroundColor: swatch, color: tint }}
    >
      {glyph}
    </span>
  )
}
