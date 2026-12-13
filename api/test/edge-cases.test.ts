import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { type Bill, call, createBill, createHome, type Member, type Share } from './helpers'

describe('defensive cases', () => {
  it('rejects non-JSON, malformed JSON, array bodies, and empty names with error JSON', async () => {
    const empty = await call('POST', '/api/homes', { body: { name: '   ' } })
    expect(empty.status).toBe(400)
    expect(empty.body).toMatchObject({ error: expect.any(String) })

    const arrayBody = await call('POST', '/api/homes', { body: ['Flat 4B'] })
    expect(arrayBody.status).toBe(400)
    expect(arrayBody.body).toMatchObject({ error: expect.any(String) })

    const malformedResponse = await exports.default.fetch(
      new Request('http://localhost/api/homes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not-valid-json',
      }),
    )
    expect(malformedResponse.status).toBe(400)
    expect(await malformedResponse.json()).toMatchObject({ error: expect.any(String) })

    const { homeId } = await createHome(['Asha'])
    const badMember = await call('POST', `/api/homes/${homeId}/members`, { body: { name: '  ' } })
    expect(badMember.status).toBe(400)
    expect(badMember.body).toMatchObject({ error: expect.any(String) })

    const badBillTitle = await call('POST', `/api/homes/${homeId}/bills`, {
      body: { title: '   ', totalCents: 100 },
    })
    expect(badBillTitle.status).toBe(422)
    expect(badBillTitle.body).toMatchObject({ error: expect.any(String) })
  })

  it('rejects unsafe and fractional bill amounts', async () => {
    const { homeId } = await createHome(['Asha'])
    for (const amount of [Number.MAX_SAFE_INTEGER + 1, -1, 0, 1.2]) {
      const result = await call('POST', `/api/homes/${homeId}/bills`, {
        body: { title: 'Test', totalCents: amount },
      })
      expect(result.status).toBe(422)
      expect(result.body).toMatchObject({ error: expect.any(String) })
    }
  })

  it('allows zero-cent shares when total cents are fewer than member count', async () => {
    const { homeId } = await createHome(['Asha', 'Ben', 'Chitra'])
    const bill = await createBill(homeId, 1)
    expect(bill.status).toBe(201)
    expect(bill.body.shares.map((s) => s.amountCents)).toEqual([1, 0, 0])

    const summary = await call<{ balances: { outstandingCents: number }[] }>(
      'GET',
      `/api/homes/${homeId}/balances`,
    )
    expect(summary.status).toBe(200)
    expect(summary.body.balances.map((b) => b.outstandingCents)).toEqual([1, 0, 0])
  })

  it('rejects whitespace-only and oversized Idempotency-Key headers', async () => {
    const { homeId } = await createHome(['Asha'])
    const bill = await createBill(homeId, 200)
    const share = bill.body.shares[0]
    if (!share) throw new Error('share missing')

    const blankKey = await call('POST', `/api/bills/${bill.body.id}/shares/${share.id}/pay`, {
      headers: { 'Idempotency-Key': '   ' },
    })
    expect(blankKey.status).toBe(400)
    expect(blankKey.body).toMatchObject({ error: expect.any(String) })

    const longKey = await call('POST', `/api/bills/${bill.body.id}/shares/${share.id}/pay`, {
      headers: { 'Idempotency-Key': 'k'.repeat(256) },
    })
    expect(longKey.status).toBe(400)
    expect(longKey.body).toMatchObject({ error: expect.any(String) })
  })

  it('does not permit a share from a different bill', async () => {
    const { homeId } = await createHome(['Asha', 'Ben'])
    const one = await createBill(homeId, 101)
    const two = await createBill(homeId, 101)
    const result = await call(
      'POST',
      `/api/bills/${one.body.id}/shares/${two.body.shares[0]?.id}/pay`,
      { headers: { 'Idempotency-Key': crypto.randomUUID() } },
    )
    expect(result.status).toBe(404)
    expect(result.body).toMatchObject({ error: expect.any(String) })
  })

  it('serializes competing requests to pay the same share with different keys', async () => {
    const { homeId } = await createHome(['Asha', 'Ben'])
    const bill = await createBill(homeId, 123)
    const share = bill.body.shares[0]
    if (!share) throw new Error('share missing')
    const results = await Promise.all([
      call<Share>('POST', `/api/bills/${bill.body.id}/shares/${share.id}/pay`, {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }),
      call<Share>('POST', `/api/bills/${bill.body.id}/shares/${share.id}/pay`, {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    const balances = await call<{ balances: { outstandingCents: number }[] }>(
      'GET',
      `/api/homes/${homeId}/balances`,
    )
    expect(balances.body.balances.map((b) => b.outstandingCents)).toEqual([0, 61])
  })

  it('handles concurrent payment retries with the same Idempotency-Key idempotently', async () => {
    const { homeId } = await createHome(['Asha', 'Ben'])
    const bill = await createBill(homeId, 500)
    const share = bill.body.shares[0]
    if (!share) throw new Error('share missing')
    const key = crypto.randomUUID()

    const results = await Promise.all([
      call<Share>('POST', `/api/bills/${bill.body.id}/shares/${share.id}/pay`, {
        headers: { 'Idempotency-Key': key },
      }),
      call<Share>('POST', `/api/bills/${bill.body.id}/shares/${share.id}/pay`, {
        headers: { 'Idempotency-Key': key },
      }),
    ])
    expect(results.map((r) => r.status)).toEqual([200, 200])
    expect(results[0]?.body.paidAt).toEqual(expect.any(String))
    expect(results[1]?.body.paidAt).toBe(results[0]?.body.paidAt)

    const balances = await call<{ balances: { outstandingCents: number }[] }>(
      'GET',
      `/api/homes/${homeId}/balances`,
    )
    expect(balances.body.balances.map((b) => b.outstandingCents)).toEqual([0, 250])
  })

  it('includes members with zero outstanding balance', async () => {
    const { homeId } = await createHome(['Asha', 'Ben'])
    const summary = await call<{ balances: { outstandingCents: number }[] }>(
      'GET',
      `/api/homes/${homeId}/balances`,
    )
    expect(summary.status).toBe(200)
    expect(summary.body.balances.map((b) => b.outstandingCents)).toEqual([0, 0])
  })

  it('returns consistent JSON error responses on unknown routes and read endpoints', async () => {
    const unknownRoute = await call('GET', '/api/unknown-endpoint')
    expect(unknownRoute.status).toBe(404)
    expect(unknownRoute.body).toMatchObject({ error: expect.any(String) })

    const missingHome = await call('GET', '/api/homes/missing-home')
    expect(missingHome.status).toBe(404)
    expect(missingHome.body).toMatchObject({ error: expect.any(String) })

    const missingBills = await call('GET', '/api/homes/missing-home/bills')
    expect(missingBills.status).toBe(404)
    expect(missingBills.body).toMatchObject({ error: expect.any(String) })
  })

  it('returns home members and multi-bill shares in deterministic order', async () => {
    const { homeId, members } = await createHome(['Asha', 'Ben', 'Chitra'])
    const first = await createBill(homeId, 100)
    const second = await createBill(homeId, 200)

    const homeRes = await call<{ id: string; name: string; members: Member[] }>(
      'GET',
      `/api/homes/${homeId}`,
    )
    expect(homeRes.status).toBe(200)
    expect(homeRes.body.members.map((m) => m.id)).toEqual(members.map((m) => m.id))

    const billsRes = await call<{ bills: Bill[] }>('GET', `/api/homes/${homeId}/bills`)
    expect(billsRes.status).toBe(200)
    expect(billsRes.body.bills.map((b) => b.id)).toEqual([second.body.id, first.body.id])
    expect(billsRes.body.bills[0]?.shares.map((s) => s.amountCents)).toEqual([67, 67, 66])
    expect(billsRes.body.bills[1]?.shares.map((s) => s.amountCents)).toEqual([34, 33, 33])
  })
})
