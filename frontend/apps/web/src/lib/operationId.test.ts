import { afterEach, expect, it, vi } from 'vitest'

import { newOperationId } from './operationId'

afterEach(() => vi.unstubAllGlobals())

it('creates an operation ID on a LAN origin without crypto.randomUUID', () => {
  let call = 0
  vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(++call) })
  expect(newOperationId()).toBe('01010101-0101-4101-8101-010101010101')
  expect(newOperationId()).toBe('02020202-0202-4202-8202-020202020202')
})
