import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { ProfileAppearance } from '@beecount/api-client'
import {
  LocaleProvider,
  PrimaryColorProvider,
  ThemeProvider,
  ToastProvider,
} from '@beecount/ui'

import { SettingsProfileAppearanceSection } from '../components/sections/SettingsProfileAppearanceSection'
import { AuthProvider } from '../context/AuthContext'
import { dictionaries } from '../i18n'
import { mergeProfileAppearance } from './profileAppearance'

describe('mergeProfileAppearance', () => {
  it('preserves server-stored header_skin and skin_animation when updating compact_amount / note_display_mode / show_transaction_time', () => {
    const existing: ProfileAppearance = {
      header_skin: 'community_woodblock_lamp',
      skin_animation: false,
      compact_amount: false,
      note_display_mode: 'category',
      show_transaction_time: false,
    }

    const afterCompact = mergeProfileAppearance(existing, { compact_amount: true })
    expect(afterCompact).toEqual({
      header_skin: 'community_woodblock_lamp',
      skin_animation: false,
      compact_amount: true,
      note_display_mode: 'category',
      show_transaction_time: false,
    })

    const afterNote = mergeProfileAppearance(afterCompact, {
      note_display_mode: 'note',
    })
    expect(afterNote.header_skin).toBe('community_woodblock_lamp')
    expect(afterNote.skin_animation).toBe(false)
    expect(afterNote.note_display_mode).toBe('note')

    const afterTime = mergeProfileAppearance(afterNote, {
      show_transaction_time: true,
    })
    expect(afterTime.header_skin).toBe('community_woodblock_lamp')
    expect(afterTime.skin_animation).toBe(false)
    expect(afterTime.show_transaction_time).toBe(true)
  })

  it('passes through unknown future mobile appearance fields without dropping them', () => {
    const existing = {
      header_skin: 'anniversary',
      skin_animation: true,
      future_mobile_field: 'keep-me',
    } as ProfileAppearance & { future_mobile_field: string }

    const next = mergeProfileAppearance(existing, {
      compact_amount: true,
    }) as ProfileAppearance & { future_mobile_field?: string }

    expect(next.header_skin).toBe('anniversary')
    expect(next.skin_animation).toBe(true)
    expect(next.future_mobile_field).toBe('keep-me')
    expect(next.compact_amount).toBe(true)
  })

  it('handles null or undefined current appearance cleanly', () => {
    expect(mergeProfileAppearance(null, { show_transaction_time: true })).toEqual({
      show_transaction_time: true,
    })
    expect(mergeProfileAppearance(undefined, { note_display_mode: 'note' })).toEqual({
      note_display_mode: 'note',
    })
  })
})

describe('SettingsProfileAppearanceSection skin removal & GitHub honor integration', () => {
  it('removes mobile skin select and skin animation toggle while keeping 3 shared appearance controls and honor badge', () => {
    const html = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          PrimaryColorProvider,
          null,
          createElement(
            LocaleProvider,
            { dictionaries },
            createElement(
              ToastProvider,
              null,
              createElement(AuthProvider, {
                token: 'jwt-token',
                profileMe: {
                  user_id: 'u1',
                  email: 'demo@beecount.local',
                  display_name: 'Lin Shen',
                  avatar_version: 1,
                  appearance: {
                    header_skin: 'community_woodblock_lamp',
                    skin_animation: true,
                    compact_amount: false,
                    note_display_mode: 'category',
                    show_transaction_time: true,
                  },
                  github_community: {
                    version: 1,
                    token: 'ghp_1234567890abcdef',
                    tokenInvalid: false,
                    profile: {
                      login: 'linshen-dev',
                      displayName: 'Lin Shen',
                      isMaintainer: false,
                      starredMainRepo: true,
                      contributions: [
                        { repo: 'BeeCount', commits: 12, mergedPrs: 2, issues: 1 },
                      ],
                      donation: { amountCny: 66 },
                      donationThresholds: {
                        supporter: 1,
                        goldPatron: 50,
                        hiveGuardian: 150,
                      },
                      fetchedAt: Date.now(),
                    },
                    prefs: {
                      showHaloAndBadge: true,
                      showCustomGreeting: true,
                      showPosterStamp: true,
                    },
                  },
                },
                sessionUserId: 'u1',
                isAdmin: false,
                isAdminResolved: true,
                refreshProfile: async () => undefined,
                logout: () => undefined,
                children: createElement(SettingsProfileAppearanceSection),
              }),
            ),
          ),
        ),
      ),
    )

    // 3 shared preference controls exist
    expect(html).toContain('Balance display')
    expect(html).toContain('Note display')
    expect(html).toContain('Show transaction time')

    // Mobile-only skin controls are completely removed
    expect(html).not.toContain('Skin animation')
    expect(html).not.toContain('profile.sync.headerSkin')
    expect(html).not.toContain('Constellation No.1')

    // Profile hero renders honor halo + badge + GitHub Community quick entry
    expect(html).toContain('data-honor-halo="coCreator"')
    expect(html).toContain('Hive Co-Creator')
    expect(html).toContain('GitHub · @linshen-dev')
    expect(html).toContain('id="github-community-section"')
  })
})
