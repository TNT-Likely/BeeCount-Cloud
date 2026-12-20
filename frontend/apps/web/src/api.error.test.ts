import { describe, expect, it } from 'vitest'

import { ApiError, extractApiError } from '@beecount/api-client'

describe('extractApiError', () => {
  it('parses write conflict metadata', async () => {
    const response = new Response(
      JSON.stringify({
        error: { code: 'WRITE_CONFLICT', message: 'Write conflict' },
        detail: 'Write conflict',
        latest_change_id: 42,
        latest_server_timestamp: '2026-02-24T12:00:00+00:00'
      }),
      {
        status: 409,
        headers: { 'Content-Type': 'application/json' }
      }
    )

    const err = await extractApiError(response)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('WRITE_CONFLICT')
    expect(err.latestChangeId).toBe(42)
    expect(err.latestServerTimestamp).toBe('2026-02-24T12:00:00+00:00')
    expect(err.message).toBe('[WRITE_CONFLICT] Write conflict')
  })

  it('keeps the per-field validation details of a 422 response', async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          request_id: 'req_1'
        },
        detail: 'Request validation failed',
        validation: [
          {
            type: 'category_name_too_long',
            loc: ['body', 'name'],
            msg: 'category name must be at most 20 characters',
            input: '餐'.repeat(21),
            ctx: { max_length: 20 }
          }
        ]
      }),
      { status: 422, headers: { 'Content-Type': 'application/json' } }
    )

    const err = await extractApiError(response)
    expect(err.status).toBe(422)
    expect(err.code).toBe('VALIDATION_ERROR')
    expect(err.validation).toEqual([
      {
        type: 'category_name_too_long',
        loc: ['body', 'name'],
        msg: 'category name must be at most 20 characters',
        ctx: { max_length: 20 }
      }
    ])
  })

  it('leaves validation unset when the server sends no usable details', async () => {
    const noisy = new Response(
      JSON.stringify({
        error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' },
        validation: [{ type: 'missing' }, 'garbage', null]
      }),
      { status: 422, headers: { 'Content-Type': 'application/json' } }
    )
    expect((await extractApiError(noisy)).validation).toBeUndefined()

    const empty = new Response(
      JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' } }),
      { status: 422, headers: { 'Content-Type': 'application/json' } }
    )
    expect((await extractApiError(empty)).validation).toBeUndefined()
  })

  it('falls back to plain text message', async () => {
    const response = new Response('boom', { status: 500 })
    const err = await extractApiError(response)

    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(500)
    expect(err.message).toBe('boom')
  })
})
