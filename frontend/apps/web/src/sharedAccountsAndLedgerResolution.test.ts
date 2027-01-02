import type {
  ExchangeRatesResponse,
  ReadAccount,
  ReadLedger,
  SharedAccountItem,
  WorkspaceAccount,
} from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { AccountsPanel, accountDefaults } from '@beecount/web-features'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { dictionaries } from './i18n'
import {
  bundleToReadResources,
  filterTransactionAccounts,
  isSharedEditorLedger,
  sharedAccountToReadAccount,
} from './lib/shared-ledger-mappers'
import {
  computeConvertedAssetSummary,
  distinctCountedCurrencies,
  resolveOwnerWriteLedger,
} from './pages/sections/AccountsPage'
import { hasOtherOwnedLedger } from './pages/sections/LedgersPage'

function makeSharedAccount(overrides: Partial<SharedAccountItem> = {}): SharedAccountItem {
  return {
    sync_id: 'acc-1',
    name: 'Shared Cash',
    account_type: 'cash',
    currency: 'CNY',
    initial_balance: 0,
    note: null,
    credit_limit: null,
    billing_day: null,
    payment_due_day: null,
    billing_day_rule: null,
    bank_name: null,
    card_last_four: null,
    ...overrides,
  }
}

function makeAccount(
  overrides: Partial<ReadAccount> & { balance?: number | null } = {},
): ReadAccount {
  return {
    id: 'acc-1',
    name: 'Cash',
    account_type: 'cash',
    currency: 'CNY',
    initial_balance: 0,
    last_change_id: 1,
    hidden: false,
    exclude_from_total: false,
    ...overrides,
  } as ReadAccount
}

function makeLedger(overrides: Partial<ReadLedger> = {}): ReadLedger {
  return {
    ledger_id: 'ledger-1',
    ledger_name: 'Personal',
    currency: 'CNY',
    transaction_count: 0,
    income_total: 0,
    expense_total: 0,
    balance: 0,
    exported_at: null,
    updated_at: '2026-01-01T00:00:00Z',
    role: 'owner',
    is_shared: false,
    ...overrides,
  }
}

describe('sharedAccountToReadAccount & bundleToReadResources', () => {
  it('maps hidden and exclude_from_total faithfully and defaults omitted flags to false', () => {
    const defaultMapped = sharedAccountToReadAccount(makeSharedAccount({ sync_id: 'a-default' }))
    expect(defaultMapped.hidden).toBe(false)
    expect(defaultMapped.exclude_from_total).toBe(false)

    const flaggedMapped = sharedAccountToReadAccount(
      makeSharedAccount({
        sync_id: 'a-flagged',
        name: 'Private Vault',
        hidden: true,
        exclude_from_total: true,
      }),
    )
    expect(flaggedMapped.id).toBe('a-flagged')
    expect(flaggedMapped.hidden).toBe(true)
    expect(flaggedMapped.exclude_from_total).toBe(true)

    const bundle = bundleToReadResources({
      owner_user_id: 'owner-1',
      categories: [],
      tags: [],
      accounts: [
        makeSharedAccount({ sync_id: 'a1', name: 'Normal', hidden: false, exclude_from_total: false }),
        makeSharedAccount({ sync_id: 'a2', name: 'Hidden', hidden: true, exclude_from_total: false }),
        makeSharedAccount({ sync_id: 'a3', name: 'Excluded', hidden: false, exclude_from_total: true }),
      ],
    })
    expect(bundle.accounts.map((a) => ({ id: a.id, hidden: a.hidden, excluded: a.exclude_from_total }))).toEqual([
      { id: 'a1', hidden: false, excluded: false },
      { id: 'a2', hidden: true, excluded: false },
      { id: 'a3', hidden: false, excluded: true },
    ])
  })
})

describe('isSharedEditorLedger & filterTransactionAccounts', () => {
  const accounts: ReadAccount[] = [
    makeAccount({ id: 'a-normal', name: 'Joint Cash', currency: 'CNY' }),
    makeAccount({ id: 'a-hidden', name: 'Old Hidden Card', currency: 'CNY', hidden: true }),
    makeAccount({ id: 'a-excluded', name: 'Owner Private Deposit', currency: 'CNY', exclude_from_total: true }),
    makeAccount({ id: 'a-both', name: 'Hidden Private', currency: 'CNY', hidden: true, exclude_from_total: true }),
    makeAccount({ id: 'a-usd', name: 'USD Wallet', currency: 'USD' }),
  ]

  it('treats only non-owner members of a shared ledger as shared-editor mode', () => {
    expect(isSharedEditorLedger(makeLedger({ is_shared: false, role: 'owner' }))).toBe(false)
    expect(isSharedEditorLedger(makeLedger({ is_shared: true, role: 'owner' }))).toBe(false)
    expect(isSharedEditorLedger(makeLedger({ is_shared: true, role: 'editor' }))).toBe(true)
    expect(isSharedEditorLedger(makeLedger({ is_shared: true, role: 'viewer' }))).toBe(true)
    expect(isSharedEditorLedger(null)).toBe(false)
  })

  it('filters out Owner hidden and exclude_from_total accounts for Editor new transactions', () => {
    const result = filterTransactionAccounts({
      accounts,
      currency: 'CNY',
      isSharedEditor: true,
      editing: false,
      pinnedAccountNames: ['Old Hidden Card', 'Owner Private Deposit'],
    })
    expect(result.map((a) => a.name)).toEqual(['Joint Cash'])
  })

  it('preserves pinned historical hidden/excluded accounts for Editor when editing an existing transaction', () => {
    const editingExcluded = filterTransactionAccounts({
      accounts,
      currency: 'CNY',
      isSharedEditor: true,
      editing: true,
      pinnedAccountNames: ['  owner private deposit  '],
    })
    expect(editingExcluded.map((a) => a.name)).toEqual(['Joint Cash', 'Owner Private Deposit'])

    const editingTransfer = filterTransactionAccounts({
      accounts,
      currency: 'CNY',
      isSharedEditor: true,
      editing: true,
      pinnedAccountNames: ['', 'Old Hidden Card', 'Owner Private Deposit'],
    })
    expect(editingTransfer.map((a) => a.name)).toEqual([
      'Joint Cash',
      'Old Hidden Card',
      'Owner Private Deposit',
    ])
    // Preserves hidden flag so TransactionsPanel can pin it in hiddenAccountNames with suffix
    expect(editingTransfer.find((a) => a.name === 'Old Hidden Card')?.hidden).toBe(true)

    // Switching away from the pinned account immediately removes it from options
    const switchedAway = filterTransactionAccounts({
      accounts,
      currency: 'CNY',
      isSharedEditor: true,
      editing: true,
      pinnedAccountNames: ['Joint Cash'],
    })
    expect(switchedAway.map((a) => a.name)).toEqual(['Joint Cash'])
  })

  it('keeps Owner full accounts of the selected currency (including exclude_from_total and hidden for TransactionsPanel)', () => {
    const result = filterTransactionAccounts({
      accounts,
      currency: 'CNY',
      isSharedEditor: false,
      editing: false,
    })
    expect(result.map((a) => a.name)).toEqual([
      'Joint Cash',
      'Old Hidden Card',
      'Owner Private Deposit',
      'Hidden Private',
    ])
  })
})

describe('LedgersPage delete guard', () => {
  it('requires a different owned ledger, including when the list changes during confirmation', () => {
    const target = makeLedger({ ledger_id: 'personal', role: 'owner' })
    const shared = makeLedger({ ledger_id: 'family', role: 'editor' })
    const other = makeLedger({ ledger_id: 'work', role: 'owner' })
    expect(hasOtherOwnedLedger([target, shared, other], target)).toBe(true)
    expect(hasOtherOwnedLedger([target, shared], target)).toBe(false)
    expect(hasOtherOwnedLedger([target], target)).toBe(false)
    expect(hasOtherOwnedLedger([], target)).toBe(false)
  })
})

describe('AccountsPage resolveOwnerWriteLedger', () => {
  const personalA = makeLedger({ ledger_id: 'l-personal-a', ledger_name: 'Personal A', role: 'owner', is_shared: false })
  const personalB = makeLedger({ ledger_id: 'l-personal-b', ledger_name: 'Personal B', role: 'owner', is_shared: false })
  const ownedShared = makeLedger({ ledger_id: 'l-owned-shared', ledger_name: 'Household', role: 'owner', is_shared: true })
  const joinedEditor = makeLedger({ ledger_id: 'l-joined-editor', ledger_name: 'Partner Book', role: 'editor', is_shared: true })
  const joinedViewer = makeLedger({ ledger_id: 'l-joined-viewer', ledger_name: 'Readonly Book', role: 'viewer', is_shared: true })

  it('uses activeLedgerId when it is an owned non-shared ledger', () => {
    const resolved = resolveOwnerWriteLedger([personalA, personalB, joinedEditor], personalB.ledger_id)
    expect(resolved?.ledger_id).toBe(personalB.ledger_id)
  })

  it('ignores active joined shared ledger (editor/viewer) and resolves personal owned ledger', () => {
    expect(
      resolveOwnerWriteLedger([joinedEditor, ownedShared, personalA], joinedEditor.ledger_id)?.ledger_id,
    ).toBe(personalA.ledger_id)
    expect(
      resolveOwnerWriteLedger([joinedViewer, personalA], joinedViewer.ledger_id)?.ledger_id,
    ).toBe(personalA.ledger_id)
  })

  it('prefers a non-shared owned ledger over an active owned shared ledger', () => {
    const resolved = resolveOwnerWriteLedger([ownedShared, personalA], ownedShared.ledger_id)
    expect(resolved?.ledger_id).toBe(personalA.ledger_id)
  })

  it('falls back to an owned shared ledger only when the user owns no personal ledger', () => {
    const resolved = resolveOwnerWriteLedger([joinedEditor, ownedShared], joinedEditor.ledger_id)
    expect(resolved?.ledger_id).toBe(ownedShared.ledger_id)
  })

  it('returns null when the user has no owned ledgers at all', () => {
    expect(resolveOwnerWriteLedger([joinedEditor, joinedViewer], joinedEditor.ledger_id)).toBeNull()
    expect(resolveOwnerWriteLedger([], '')).toBeNull()
  })
})

describe('AccountsPage multi-currency summary & FX loader exclude_from_total filtering', () => {
  const t = (key: string) => key

  it('distinctCountedCurrencies ignores excluded foreign currency accounts', () => {
    const rows = [
      makeAccount({ id: 'a1', currency: 'CNY', balance: 1000 }),
      makeAccount({ id: 'a2', currency: 'USD', balance: 500, exclude_from_total: true }),
      makeAccount({ id: 'a3', currency: 'JPY', balance: 10000, exclude_from_total: true }),
    ]
    expect([...distinctCountedCurrencies(rows)]).toEqual(['CNY'])
    expect(distinctCountedCurrencies(rows).size).toBe(1)

    const allExcluded = rows.map((row) => ({ ...row, exclude_from_total: true }))
    expect(distinctCountedCurrencies(allExcluded).size).toBe(0)
  })

  it('computeConvertedAssetSummary treats excluded-only foreign accounts as single-currency without needsBase or missing FX', () => {
    const rows = [
      makeAccount({ id: 'a1', name: 'Cash', currency: 'CNY', balance: 2500 }),
      makeAccount({ id: 'a2', name: 'Excluded USD', currency: 'USD', balance: 1000, exclude_from_total: true }),
    ]
    const converted = computeConvertedAssetSummary({
      rows,
      base: '',
      rates: null,
      rateOverrides: [],
      t,
    })
    expect(converted).not.toBeNull()
    expect(converted && 'needsBase' in converted && converted.needsBase).toBe(false)
    if (!converted || converted.needsBase) throw new Error('unexpected state')
    expect(converted.singleCurrency).toBe(true)
    expect(converted.base).toBe('CNY')
    expect(converted.netWorth).toBe(2500)
    expect(converted.assetTotal).toBe(2500)
    expect(converted.liabilityTotal).toBe(0)
    expect(converted.missing).toEqual([])
    expect(converted.buckets.map((b) => b.currency)).toEqual(['CNY'])
  })

  it('returns a clean 0.00 single-currency summary when all accounts are exclude_from_total (never null or needsBase)', () => {
    const rows = [
      makeAccount({ id: 'a1', name: 'Excl USD', currency: 'usd', balance: 1000, exclude_from_total: true }),
      makeAccount({ id: 'a2', name: 'Excl JPY', currency: 'JPY', balance: 50000, exclude_from_total: true }),
    ]

    const withoutBase = computeConvertedAssetSummary({
      rows,
      base: '',
      rates: null,
      rateOverrides: [],
      t,
    })
    expect(withoutBase).toEqual({
      needsBase: false,
      base: 'USD',
      singleCurrency: true,
      netWorth: 0,
      assetTotal: 0,
      liabilityTotal: 0,
      mergedGroups: [],
      buckets: [],
      missing: [],
      rateDate: undefined,
    })

    const withBase = computeConvertedAssetSummary({
      rows,
      base: 'eur',
      rates: null,
      rateOverrides: [],
      t,
    })
    expect(withBase).toEqual({
      needsBase: false,
      base: 'EUR',
      singleCurrency: true,
      netWorth: 0,
      assetTotal: 0,
      liabilityTotal: 0,
      mergedGroups: [],
      buckets: [],
      missing: [],
      rateDate: undefined,
    })
  })

  it('returns null for empty rows and converts genuine multi-currency counted accounts while ignoring excluded currencies', () => {
    expect(
      computeConvertedAssetSummary({
        rows: [],
        base: 'CNY',
        rates: null,
        rateOverrides: [],
        t,
      }),
    ).toBeNull()

    const rows = [
      makeAccount({ id: 'a1', currency: 'CNY', balance: 1000 }),
      makeAccount({ id: 'a2', currency: 'USD', balance: 100 }),
      makeAccount({ id: 'a3', currency: 'JPY', balance: 50000, exclude_from_total: true }),
    ]

    expect(
      computeConvertedAssetSummary({
        rows,
        base: '',
        rates: null,
        rateOverrides: [],
        t,
      }),
    ).toEqual({ needsBase: true })

    const rates = {
      base: 'CNY',
      rate_date: '2026-03-01',
      source: 'test',
      fetched_at: '2026-03-01T00:00:00Z',
      stale: false,
      rates: { USD: '0.25' }, // 1 CNY = 0.25 USD -> 1 USD = 4 CNY
    } satisfies ExchangeRatesResponse

    const converted = computeConvertedAssetSummary({
      rows,
      base: 'CNY',
      rates,
      rateOverrides: [],
      t,
    })
    if (!converted || converted.needsBase) throw new Error('unexpected state')
    expect(converted.singleCurrency).toBe(false)
    expect(converted.base).toBe('CNY')
    expect(converted.netWorth).toBeCloseTo(1400)
    expect(converted.missing).toEqual([])
    expect(converted.buckets.map((b) => b.currency).sort()).toEqual(['CNY', 'USD'])
    expect(converted.rateDate).toBe('2026-03-01')
  })
})

describe('AccountsPanel disables mutations when canManage is false', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('disables create, adjust balance, edit, and delete controls when user owns no ledger', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => 'zh-CN' } })
    const rows: WorkspaceAccount[] = [
      {
        id: 'acc-1',
        name: '现金',
        account_type: 'cash',
        currency: 'CNY',
        initial_balance: 100,
        balance: 100,
        tx_count: 0,
        last_change_id: 1,
        ledger_id: null,
        ledger_name: null,
        created_by_user_id: null,
        created_by_email: null,
      },
    ]
    const noop = () => undefined
    const html = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        { dictionaries },
        createElement(AccountsPanel, {
          form: accountDefaults(),
          rows,
          canManage: false,
          hideCurrencyCards: true,
          onFormChange: noop,
          onSave: async () => true,
          onReset: noop,
          onEdit: noop,
          onDelete: noop,
          onAdjustBalance: noop,
        }),
      ),
    )
    expect(html).toContain('disabled=""')
    // Ensure create button is disabled
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>新建账户<\/button>/)
    // Ensure adjust balance button is disabled
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>修改余额<\/button>/)
  })
})
