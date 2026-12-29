import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import type {
  GitHubCommunityProfile,
  GitHubCommunitySyncPayload,
} from '@beecount/api-client'
import { LocaleProvider, ThemeProvider, ToastProvider } from '@beecount/ui'

import { AvatarDropdown } from '../components/AvatarDropdown'
import {
  CommunityAvatarHalo,
  CommunityHonorBadge,
} from '../components/community/GitHubHonorBadge'
import { SettingsGitHubCommunitySection } from '../components/sections/SettingsGitHubCommunitySection'
import { AuthProvider } from '../context/AuthContext'
import { dictionaries } from '../i18n'
import {
  BEECOUNT_ECOSYSTEM_REPOS,
  BUNDLED_SUPPORTERS_JSON,
  DEFAULT_DONATION_THRESHOLDS,
  GITHUB_COMMUNITY_CACHE_TTL_MS,
  GitHubNetworkError,
  GitHubRateLimitExceededError,
  GitHubTokenInvalidError,
  buildGitHubHeaders,
  getActiveGitHubHonorTier,
  getCodeTier,
  getDonationTier,
  getPrimaryHonorTier,
  hasCodeHonor,
  hasDonationHonor,
  hasUnlockedTier,
  isCoCreator,
  isGitHubCommunityBound,
  isGitHubProfileStale,
  kBuiltInMaintainerLogins,
  maskGitHubToken,
  mergeGitHubRewardPrefs,
  parseLastPageFromLinkHeader,
  parseRateLimitHeaders,
  parseReadmeSupporters,
  parseSupportersJson,
  verifyAndFetchGitHubProfile,
} from './githubCommunity'

function makeProfile(
  overrides: Partial<GitHubCommunityProfile> = {},
): GitHubCommunityProfile {
  return {
    login: 'alice',
    displayName: 'Alice',
    avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
    isMaintainer: false,
    starredMainRepo: false,
    contributions: [],
    donation: null,
    donationThresholds: { ...DEFAULT_DONATION_THRESHOLDS },
    rateLimit: { limit: 5000, remaining: 4990 },
    fetchedAt: 1_700_000_000_000,
    ...overrides,
  }
}

function encodeBase64Utf8(text: string): string {
  return Buffer.from(text, 'utf-8').toString('base64')
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

describe('githubCommunity constants & token masking', () => {
  it('aligns the 3 core BeeCount repos and built-in maintainer list with App', () => {
    expect(BEECOUNT_ECOSYSTEM_REPOS.map((r) => r.fullName)).toEqual([
      'TNT-Likely/BeeCount',
      'TNT-Likely/BeeCount-Cloud',
      'TNT-Likely/BeeCount-Website',
    ])
    expect(kBuiltInMaintainerLogins).toEqual(['tnt-likely'])
  })

  it('masks tokens identically to App GitHubTokenStore.maskToken', () => {
    expect(maskGitHubToken('')).toBe('')
    expect(maskGitHubToken('   ')).toBe('')
    expect(maskGitHubToken('short123')).toBe('••••••••')
    expect(maskGitHubToken('ghp_1234567890abcdef')).toBe('ghp_12••••••cdef')
    expect(
      maskGitHubToken('github_pat_11ABCDEF0123456789_demoReadOnly8f2a'),
    ).toBe('github_pat_••••••8f2a')
    expect(maskGitHubToken('github_pat_abcd')).toBe('gith••••••abcd')
  })

  it('builds CORS-safe GitHub headers without User-Agent', () => {
    const headers = buildGitHubHeaders(' ghp_secret123 ')
    expect(headers).toEqual({
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: 'Bearer ghp_secret123',
    })
    expect('User-Agent' in headers).toBe(false)
    expect('user-agent' in headers).toBe(false)
  })
})

describe('githubCommunity parsers', () => {
  it('parses Link header rel="last" page numbers', () => {
    expect(
      parseLastPageFromLinkHeader(
        '<https://api.github.com/repositories/1/commits?author=a&per_page=1&page=2>; rel="next", <https://api.github.com/repositories/1/commits?author=a&per_page=1&page=42>; rel="last"',
      ),
    ).toBe(42)
    expect(
      parseLastPageFromLinkHeader(
        '<https://api.github.com/repositories/1/commits?page=1>; rel="prev"',
      ),
    ).toBeNull()
    expect(parseLastPageFromLinkHeader(null)).toBeNull()
  })

  it('parses X-RateLimit headers', () => {
    const headers = new Headers({
      'X-RateLimit-Limit': '5000',
      'X-RateLimit-Remaining': '4982',
      'X-RateLimit-Reset': '1700003600',
    })
    expect(parseRateLimitHeaders(headers)).toEqual({
      limit: 5000,
      remaining: 4982,
      resetAt: 1_700_003_600_000,
    })
    expect(parseRateLimitHeaders({})).toBeNull()
  })

  it('parses bundled supporters.json and aggregates duplicate logins case-insensitively', () => {
    const bundled = parseSupportersJson(BUNDLED_SUPPORTERS_JSON)
    expect(bundled.maintainers.has('tnt-likely')).toBe(true)
    expect(bundled.thresholds).toEqual({
      supporter: 1,
      goldPatron: 50,
      hiveGuardian: 150,
    })
    expect(bundled.supportersByLogin['fishdivinity']?.amountCny).toBe(150)
    expect(bundled.supportersByLogin['howcanoewang']?.displayName).toBe('浩瀚猫')
    expect(Object.keys(bundled.supportersByLogin)).toHaveLength(12)

    const merged = parseSupportersJson(
      JSON.stringify({
        tiers: { supporter: 2, goldPatron: 60, hiveGuardian: 200 },
        supporters: [
          { github: 'Alice', name: 'Alice', amountCny: 30, since: '2026-01' },
          { github: 'alice', amountCny: 36 },
          { github: 'invalidZero', amountCny: 0 },
        ],
      }),
    )
    expect(merged.thresholds).toEqual({
      supporter: 2,
      goldPatron: 60,
      hiveGuardian: 200,
    })
    expect(merged.supportersByLogin['alice']).toEqual({
      amountCny: 66,
      displayName: 'Alice',
      since: '2026-01',
    })
    expect(merged.supportersByLogin['invalidzero']).toBeUndefined()
    expect(parseSupportersJson('not-json').supportersByLogin).toEqual({})
  })

  it('parses README.md HTML supporters table as fallback', () => {
    const md = `
      <td><a href="https://github.com/HowcanoeWang"><img src="x" alt="浩瀚猫" /></a><br />¥98</td>
      <td><a href="https://github.com/howcanoewang"><img src="x" alt="浩瀚猫" /></a><br>￥2.5</td>
    `
    const parsed = parseReadmeSupporters(md)
    expect(parsed.supportersByLogin['howcanoewang']).toEqual({
      amountCny: 100.5,
      displayName: '浩瀚猫',
    })
  })
})

describe('7-tier honor classification', () => {
  it('returns none when user has only issues or legacy non-core repo contributions', () => {
    const p = makeProfile({
      contributions: [
        { repo: 'BeeCount', commits: 0, mergedPrs: 0, issues: 10 },
        { repo: 'BeeCount-Design', commits: 12, mergedPrs: 3, issues: 1 },
        { repo: 'beecount-openharmony', commits: 5, mergedPrs: 1, issues: 0 },
        { repo: 'honeycomb', commits: 8, mergedPrs: 2, issues: 0 },
      ],
    })
    expect(hasCodeHonor(p)).toBe(false)
    expect(hasDonationHonor(p)).toBe(false)
    expect(getPrimaryHonorTier(p)).toBe('none')
  })

  it('classifies stargazer, builder, coreContributor, supporter, goldPatron, hiveGuardian, coCreator', () => {
    const stargazer = makeProfile({ starredMainRepo: true })
    expect(getPrimaryHonorTier(stargazer)).toBe('stargazer')
    expect(hasUnlockedTier(stargazer, 'stargazer')).toBe(true)
    expect(hasUnlockedTier(stargazer, 'builder')).toBe(false)

    const builder = makeProfile({
      contributions: [{ repo: 'BeeCount', commits: 1, mergedPrs: 0, issues: 0 }],
    })
    expect(getCodeTier(builder)).toBe('builder')
    expect(getPrimaryHonorTier(builder)).toBe('builder')

    const coreByCommits = makeProfile({
      contributions: [{ repo: 'BeeCount', commits: 20, mergedPrs: 0, issues: 0 }],
    })
    expect(getPrimaryHonorTier(coreByCommits)).toBe('coreContributor')

    const coreByPrs = makeProfile({
      contributions: [{ repo: 'BeeCount', commits: 0, mergedPrs: 5, issues: 0 }],
    })
    expect(getPrimaryHonorTier(coreByPrs)).toBe('coreContributor')

    const coreByMultiRepo = makeProfile({
      contributions: [
        { repo: 'BeeCount', commits: 1, mergedPrs: 0, issues: 0 },
        { repo: 'BeeCount-Cloud', commits: 0, mergedPrs: 1, issues: 0 },
      ],
    })
    expect(getPrimaryHonorTier(coreByMultiRepo)).toBe('coreContributor')

    const supporter = makeProfile({ donation: { amountCny: 10 } })
    expect(getDonationTier(supporter)).toBe('supporter')
    expect(getPrimaryHonorTier(supporter)).toBe('supporter')

    const goldPatron = makeProfile({ donation: { amountCny: 50 } })
    expect(getPrimaryHonorTier(goldPatron)).toBe('goldPatron')
    expect(hasUnlockedTier(goldPatron, 'supporter')).toBe(true)
    expect(hasUnlockedTier(goldPatron, 'goldPatron')).toBe(true)
    expect(hasUnlockedTier(goldPatron, 'hiveGuardian')).toBe(false)

    const hiveGuardian = makeProfile({ donation: { amountCny: 150 } })
    expect(getPrimaryHonorTier(hiveGuardian)).toBe('hiveGuardian')
    expect(hasUnlockedTier(hiveGuardian, 'hiveGuardian')).toBe(true)

    const coCreator = makeProfile({
      contributions: [{ repo: 'BeeCount', commits: 2, mergedPrs: 1, issues: 0 }],
      donation: { amountCny: 66 },
    })
    expect(isCoCreator(coCreator)).toBe(true)
    expect(getPrimaryHonorTier(coCreator)).toBe('coCreator')
    expect(hasUnlockedTier(coCreator, 'coCreator')).toBe(true)

    const builtInMaintainer = makeProfile({ login: 'TNT-Likely', isMaintainer: false })
    expect(isCoCreator(builtInMaintainer)).toBe(true)
    expect(getPrimaryHonorTier(builtInMaintainer)).toBe('coCreator')
    expect(hasUnlockedTier(builtInMaintainer, 'hiveGuardian')).toBe(true)
  })
})

describe('prefs merge, active tier, and 24h staleness', () => {
  it('mergeGitHubRewardPrefs preserves App-only showCustomGreeting & showPosterStamp', () => {
    const existing = {
      showHaloAndBadge: true,
      showCustomGreeting: false,
      showPosterStamp: false,
    }
    const next = mergeGitHubRewardPrefs(existing, { showHaloAndBadge: false })
    expect(next).toEqual({
      showHaloAndBadge: false,
      showCustomGreeting: false,
      showPosterStamp: false,
    })

    expect(mergeGitHubRewardPrefs(undefined, { showHaloAndBadge: false })).toEqual({
      showHaloAndBadge: false,
      showCustomGreeting: true,
      showPosterStamp: true,
    })
  })

  it('computes bound status, active tier, and 24h SWR staleness accurately', () => {
    const now = 1_700_100_000_000
    const bound: GitHubCommunitySyncPayload = {
      version: 1,
      token: 'ghp_valid1234567890',
      tokenInvalid: false,
      profile: makeProfile({
        starredMainRepo: true,
        fetchedAt: now - GITHUB_COMMUNITY_CACHE_TTL_MS + 1000,
      }),
      prefs: { showHaloAndBadge: true },
    }
    expect(isGitHubCommunityBound(bound)).toBe(true)
    expect(getActiveGitHubHonorTier(bound)).toBe('stargazer')
    expect(isGitHubProfileStale(bound, now)).toBe(false)

    // Hidden when showHaloAndBadge === false
    expect(
      getActiveGitHubHonorTier({
        ...bound,
        prefs: { showHaloAndBadge: false },
      }),
    ).toBe('none')

    // Stale when >= 24h old
    const stale: GitHubCommunitySyncPayload = {
      ...bound,
      profile: makeProfile({
        starredMainRepo: true,
        fetchedAt: now - GITHUB_COMMUNITY_CACHE_TTL_MS,
      }),
    }
    expect(isGitHubProfileStale(stale, now)).toBe(true)

    // Invalid token -> not bound, not auto-refreshed, no active halo
    const invalid: GitHubCommunitySyncPayload = {
      ...stale,
      tokenInvalid: true,
    }
    expect(isGitHubCommunityBound(invalid)).toBe(false)
    expect(getActiveGitHubHonorTier(invalid)).toBe('none')
    expect(isGitHubProfileStale(invalid, now)).toBe(false)
  })
})

describe('verifyAndFetchGitHubProfile', () => {
  it('verifies token, aggregates 3 core repos + supporters.json, and omits User-Agent header', async () => {
    const seenHeaders: Array<Record<string, string>> = []
    const commitUrls: string[] = []
    let savedSupporters = ''

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>)
      expect(init?.signal).toBeDefined()
      if (url.includes('/commits')) {
        commitUrls.push(url)
      }

      if (url === 'https://api.github.com/user') {
        return jsonResponse(
          {
            login: 'HowcanoeWang',
            name: '浩瀚猫',
            avatar_url: 'https://avatars.githubusercontent.com/u/99',
          },
          200,
          {
            'x-ratelimit-limit': '5000',
            'x-ratelimit-remaining': '4988',
            'x-ratelimit-reset': '1700003600',
          },
        )
      }
      if (url.includes('/search/issues') && url.includes('is%3Amerged')) {
        return jsonResponse({
          items: [
            { repository_url: 'https://api.github.com/repos/TNT-Likely/BeeCount' },
            { repository_url: 'https://api.github.com/repos/TNT-Likely/BeeCount-Cloud' },
          ],
        })
      }
      if (url.includes('/search/issues')) {
        return jsonResponse({
          items: [
            { repository_url: 'https://api.github.com/repos/TNT-Likely/BeeCount-Cloud' },
          ],
        })
      }
      if (url.includes('/repos/TNT-Likely/BeeCount/commits')) {
        return jsonResponse([{ sha: 'abc' }], 200, {
          link: '<https://api.github.com/repos/TNT-Likely/BeeCount/commits?page=14>; rel="last"',
        })
      }
      if (url.includes('/repos/TNT-Likely/BeeCount-Cloud/commits')) {
        return jsonResponse([{ sha: 'def' }], 200, {
          link: '<https://api.github.com/repos/TNT-Likely/BeeCount-Cloud/commits?page=8>; rel="last"',
        })
      }
      if (url.includes('/commits')) {
        return jsonResponse([])
      }
      if (url.endsWith('/user/starred/TNT-Likely/BeeCount')) {
        return new Response(null, { status: 204 })
      }
      if (url.endsWith('/contents/docs/donate/supporters.json')) {
        const remoteJson = JSON.stringify({
          maintainers: ['TNT-Likely'],
          tiers: { supporter: 1, goldPatron: 50, hiveGuardian: 150 },
          supporters: [
            {
              github: 'HowcanoeWang',
              name: '浩瀚猫',
              amountCny: 98,
              since: '2026-09',
            },
          ],
        })
        return jsonResponse({
          encoding: 'base64',
          content: encodeBase64Utf8(remoteJson),
        })
      }
      return jsonResponse({}, 404)
    })

    const profile = await verifyAndFetchGitHubProfile('ghp_testtoken1234', {
      fetchImpl: mockFetch as unknown as typeof fetch,
      now: () => 1_700_000_000_000,
      cachedSupportersLoader: () => null,
      cachedSupportersSaver: (raw) => {
        savedSupporters = raw
      },
    })

    expect(profile.login).toBe('HowcanoeWang')
    expect(profile.displayName).toBe('浩瀚猫')
    expect(profile.starredMainRepo).toBe(true)
    expect(profile.contributions).toHaveLength(3)
    expect(commitUrls).toHaveLength(3)
    expect(commitUrls.every((u) => !u.includes('BeeCount-Design') && !u.includes('beecount-openharmony') && !u.includes('honeycomb'))).toBe(true)
    expect(profile.contributions[0]).toEqual({
      repo: 'BeeCount',
      commits: 14,
      mergedPrs: 1,
      issues: 0,
    })
    expect(profile.contributions[1]).toEqual({
      repo: 'BeeCount-Cloud',
      commits: 8,
      mergedPrs: 1,
      issues: 1,
    })
    expect(profile.donation).toEqual({
      amountCny: 98,
      displayName: '浩瀚猫',
      since: '2026-09',
    })
    expect(profile.rateLimit).toEqual({
      limit: 5000,
      remaining: 4988,
      resetAt: 1_700_003_600_000,
    })
    expect(getPrimaryHonorTier(profile)).toBe('coCreator')
    expect(savedSupporters).toContain('浩瀚猫')

    // Confirm zero requests included User-Agent
    expect(seenHeaders.length).toBeGreaterThan(0)
    for (const h of seenHeaders) {
      expect('User-Agent' in h).toBe(false)
      expect(h['X-GitHub-Api-Version']).toBe('2022-11-28')
    }
  })

  it('distinguishes 401 invalid token, 403 rate limit, 403 unauthorized, and network/5xx errors', async () => {
    const fetch401 = vi.fn(async () => jsonResponse({ message: 'Bad credentials' }, 401))
    await expect(
      verifyAndFetchGitHubProfile('ghp_bad', {
        fetchImpl: fetch401 as unknown as typeof fetch,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof GitHubTokenInvalidError && err.status === 401,
    )

    const fetchRateLimited = vi.fn(async () =>
      jsonResponse({ message: 'API rate limit exceeded' }, 403, {
        'x-ratelimit-limit': '5000',
        'x-ratelimit-remaining': '0',
      }),
    )
    await expect(
      verifyAndFetchGitHubProfile('ghp_limited', {
        fetchImpl: fetchRateLimited as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(GitHubRateLimitExceededError)

    const fetch403Auth = vi.fn(async () =>
      jsonResponse({ message: 'Forbidden' }, 403, {
        'x-ratelimit-limit': '5000',
        'x-ratelimit-remaining': '4999',
      }),
    )
    await expect(
      verifyAndFetchGitHubProfile('ghp_forbidden', {
        fetchImpl: fetch403Auth as unknown as typeof fetch,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof GitHubTokenInvalidError && err.status === 403,
    )

    const fetch500 = vi.fn(async () => jsonResponse({ message: 'Server error' }, 502))
    await expect(
      verifyAndFetchGitHubProfile('ghp_server_err', {
        fetchImpl: fetch500 as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(GitHubNetworkError)

    const fetchOffline = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(
      verifyAndFetchGitHubProfile('ghp_offline', {
        fetchImpl: fetchOffline as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(GitHubNetworkError)
  })
})

describe('Web honor UI boundary assertions', () => {
  it('renders avatar halo and badge for coCreator and hides them when disabled', () => {
    const htmlActive = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        { dictionaries },
        createElement(
          'div',
          null,
          createElement(CommunityAvatarHalo, {
            tier: 'coCreator',
            size: 64,
            children: createElement('span', null, 'A'),
          }),
          createElement(CommunityHonorBadge, { tier: 'coCreator' }),
        ),
      ),
    )
    expect(htmlActive).toContain('data-honor-halo="coCreator"')
    expect(htmlActive).toContain('Hive Co-Creator')

    const htmlHidden = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        { dictionaries },
        createElement(
          'div',
          null,
          createElement(CommunityAvatarHalo, {
            tier: 'coCreator',
            enabled: false,
            size: 64,
            children: createElement('span', null, 'A'),
          }),
          createElement(CommunityHonorBadge, { tier: 'none' }),
        ),
      ),
    )
    expect(htmlHidden).not.toContain('data-honor-halo=')
    expect(htmlHidden).not.toContain('Hive Co-Creator')
  })

  it('SettingsGitHubCommunitySection renders exactly 1 reward switch (showHaloAndBadge) and no mobile skin/greeting/poster toggles', () => {
    const boundCommunity: GitHubCommunitySyncPayload = {
      version: 1,
      token: 'github_pat_11ABCDEF0123456789_demoReadOnly8f2a',
      tokenInvalid: false,
      profile: makeProfile({
        login: 'linshen-dev',
        displayName: 'Lin Shen',
        starredMainRepo: true,
        contributions: [
          { repo: 'BeeCount', commits: 14, mergedPrs: 3, issues: 2 },
          { repo: 'BeeCount-Cloud', commits: 8, mergedPrs: 2, issues: 1 },
        ],
        donation: { amountCny: 66, since: '2026-09' },
      }),
      prefs: {
        showHaloAndBadge: true,
        showCustomGreeting: false,
        showPosterStamp: false,
      },
    }

    const html = renderToStaticMarkup(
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
              display_name: 'Demo',
              avatar_version: 1,
              github_community: boundCommunity,
            },
            sessionUserId: 'u1',
            isAdmin: false,
            isAdminResolved: true,
            refreshProfile: async () => undefined,
            logout: () => undefined,
            children: createElement(SettingsGitHubCommunitySection),
          }),
        ),
      ),
    )

    // Exactly one switch in the bound community section
    const switchMatches = html.match(/role="switch"/g) ?? []
    expect(switchMatches).toHaveLength(1)
    expect(html).toContain('github_pat_••••••8f2a')
    expect(html).toContain('TNT-Likely/BeeCount')
    expect(html).toContain('¥66')
    // Must not expose App-only collector skins / greeting / poster stamp toggles
    expect(html).not.toContain('community_woodblock_lamp')
    expect(html).not.toContain('community_honey_jar')
    expect(html).not.toContain('showCustomGreeting')
    expect(html).not.toContain('showPosterStamp')
  })

  it('AvatarDropdown applies compact halo & badge only when bound and showHaloAndBadge !== false', () => {
    const boundCommunity: GitHubCommunitySyncPayload = {
      version: 1,
      token: 'ghp_valid1234567890',
      tokenInvalid: false,
      profile: makeProfile({ login: 'dev', starredMainRepo: true }),
      prefs: { showHaloAndBadge: true },
    }

    const renderDropdown = (community: GitHubCommunitySyncPayload | null) =>
      renderToStaticMarkup(
        createElement(
          ThemeProvider,
          null,
          createElement(
            LocaleProvider,
            { dictionaries },
            createElement(AvatarDropdown, {
              profileMe: {
                email: 'dev@beecount.local',
                display_name: 'Dev',
                avatar_url: null,
                avatar_version: 1,
                github_community: community,
              },
              currentSection: 'overview',
              isAdminUser: false,
              avatarMenuItems: [],
              onNavigate: () => undefined,
              onLogout: () => undefined,
              onOpenAbout: () => undefined,
              onOpenAnnualReport: () => undefined,
            }),
          ),
        ),
      )

    const withHalo = renderDropdown(boundCommunity)
    expect(withHalo).toContain('data-honor-halo="stargazer"')
    expect(withHalo).toContain('Stargazer')

    const withHaloOff = renderDropdown({
      ...boundCommunity,
      prefs: { showHaloAndBadge: false },
    })
    expect(withHaloOff).not.toContain('data-honor-halo=')
    expect(withHaloOff).not.toContain('Stargazer')
  })
})
