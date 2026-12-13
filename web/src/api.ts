export type Member = { id: string; homeId: string; name: string }
export type HomeSummary = { id: string; name: string }
export type Home = { id: string; name: string; members: Member[] }
export type Share = { id: string; memberId: string; amountCents: number; paidAt: string | null }
export type Bill = {
  id: string
  homeId: string
  title: string
  totalCents: number
  shares: Share[]
}
export type Balance = { memberId: string; name: string; outstandingCents: number }

export class ApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

const REQUEST_TIMEOUT_MS = 15_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

function parseMember(value: unknown): Member {
  if (!isRecord(value) || !isString(value.id) || !isString(value.homeId) || !isString(value.name)) {
    throw new Error('Server returned invalid member data')
  }
  return { id: value.id, homeId: value.homeId, name: value.name }
}

function parseShare(value: unknown): Share {
  if (
    !isRecord(value) ||
    !isString(value.id) ||
    !isString(value.memberId) ||
    !isSafeInt(value.amountCents) ||
    (value.paidAt !== null && !isString(value.paidAt))
  ) {
    throw new Error('Server returned invalid share data')
  }
  return {
    id: value.id,
    memberId: value.memberId,
    amountCents: value.amountCents,
    paidAt: value.paidAt,
  }
}

function parseBill(value: unknown): Bill {
  if (
    !isRecord(value) ||
    !isString(value.id) ||
    !isString(value.homeId) ||
    !isString(value.title) ||
    !isSafeInt(value.totalCents) ||
    !Array.isArray(value.shares)
  ) {
    throw new Error('Server returned invalid bill data')
  }
  return {
    id: value.id,
    homeId: value.homeId,
    title: value.title,
    totalCents: value.totalCents,
    shares: value.shares.map(parseShare),
  }
}

function parseBalance(value: unknown): Balance {
  if (
    !isRecord(value) ||
    !isString(value.memberId) ||
    !isString(value.name) ||
    !isSafeInt(value.outstandingCents)
  ) {
    throw new Error('Server returned invalid balance data')
  }
  return {
    memberId: value.memberId,
    name: value.name,
    outstandingCents: value.outstandingCents,
  }
}

async function requestJson(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<unknown> {
  const { timeoutMs = REQUEST_TIMEOUT_MS, signal: externalSignal, ...fetchInit } = init
  const controller = new AbortController()
  let timedOut = false

  const timer = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const onExternalAbort = () => controller.abort()
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timer)
      controller.abort()
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  try {
    const response = await fetch(url, {
      ...fetchInit,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...fetchInit.headers },
    })
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const message =
        isRecord(data) && isString(data.error)
          ? data.error
          : `Request failed (HTTP ${response.status})`
      throw new ApiError(message, response.status)
    }
    if (data === null || typeof data !== 'object') {
      throw new Error('Unexpected server response')
    }
    return data
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      if (timedOut) {
        throw new Error('Request timed out. The server took too long to respond.')
      }
      throw error
    }
    throw error
  } finally {
    window.clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

export async function fetchHome(homeId: string, signal?: AbortSignal): Promise<Home> {
  const data = await requestJson(`/api/homes/${encodeURIComponent(homeId)}`, { signal })
  if (
    !isRecord(data) ||
    !isString(data.id) ||
    !isString(data.name) ||
    !Array.isArray(data.members)
  ) {
    throw new Error('Server returned invalid home data')
  }
  return {
    id: data.id,
    name: data.name,
    members: data.members.map(parseMember),
  }
}

export async function fetchBills(homeId: string, signal?: AbortSignal): Promise<Bill[]> {
  const data = await requestJson(`/api/homes/${encodeURIComponent(homeId)}/bills`, { signal })
  if (!isRecord(data) || !Array.isArray(data.bills)) {
    throw new Error('Server returned invalid bills data')
  }
  return data.bills.map(parseBill)
}

export async function fetchBalances(homeId: string, signal?: AbortSignal): Promise<Balance[]> {
  const data = await requestJson(`/api/homes/${encodeURIComponent(homeId)}/balances`, { signal })
  if (!isRecord(data) || !Array.isArray(data.balances)) {
    throw new Error('Server returned invalid balances data')
  }
  return data.balances.map(parseBalance)
}

export async function createHomeApi(name: string): Promise<HomeSummary> {
  const data = await requestJson('/api/homes', {
    method: 'POST',
    body: JSON.stringify({ name }),
  })
  if (!isRecord(data) || !isString(data.id) || !isString(data.name)) {
    throw new Error('Server returned invalid home data')
  }
  return { id: data.id, name: data.name }
}

export async function addMemberApi(homeId: string, name: string): Promise<Member> {
  const data = await requestJson(`/api/homes/${encodeURIComponent(homeId)}/members`, {
    method: 'POST',
    body: JSON.stringify({ name }),
  })
  return parseMember(data)
}

export async function createBillApi(
  homeId: string,
  title: string,
  totalCents: number,
): Promise<Bill> {
  const data = await requestJson(`/api/homes/${encodeURIComponent(homeId)}/bills`, {
    method: 'POST',
    body: JSON.stringify({ title, totalCents }),
  })
  return parseBill(data)
}

export async function payShareApi(
  billId: string,
  shareId: string,
  idempotencyKey: string,
): Promise<Share> {
  const data = await requestJson(
    `/api/bills/${encodeURIComponent(billId)}/shares/${encodeURIComponent(shareId)}/pay`,
    {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
    },
  )
  return parseShare(data)
}

/** Parses a positive USD string like "10", "10.5", or "10.50" into exact integer cents. */
export function parseDollarsToCents(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return null
  const [wholePart = '0', fracPart = ''] = trimmed.split('.')
  const whole = Number(wholePart)
  const frac = Number(fracPart.padEnd(2, '0'))
  const cents = whole * 100 + frac
  if (!Number.isSafeInteger(cents) || cents <= 0) return null
  return cents
}

export function readStorage(storage: 'local' | 'session', key: string): string | null {
  try {
    return (storage === 'local' ? window.localStorage : window.sessionStorage).getItem(key)
  } catch {
    return null
  }
}

export function writeStorage(storage: 'local' | 'session', key: string, value: string): void {
  try {
    ;(storage === 'local' ? window.localStorage : window.sessionStorage).setItem(key, value)
  } catch {
    // Ignore storage quota or privacy-mode restrictions.
  }
}

export function removeStorage(storage: 'local' | 'session', key: string): void {
  try {
    ;(storage === 'local' ? window.localStorage : window.sessionStorage).removeItem(key)
  } catch {
    // Ignore storage quota or privacy-mode restrictions.
  }
}
