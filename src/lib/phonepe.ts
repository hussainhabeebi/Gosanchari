// PhonePe Payment Gateway, Standard Checkout (v2 / OAuth). The only module that talks to PhonePe.
//
// Credentials come from Cloudflare Worker secrets, never from code or the database:
//   PHONEPE_CLIENT_ID, PHONEPE_CLIENT_SECRET, PHONEPE_CLIENT_VERSION      (Developer Settings → API Keys)
//   PHONEPE_WEBHOOK_USERNAME, PHONEPE_WEBHOOK_PASSWORD                    (Developer Settings → Webhooks)
//   PHONEPE_ENV = "sandbox" (Test Mode keys) or "production" (live keys); anything else is treated as sandbox.
//
// VERIFY BEFORE GOING LIVE: the endpoint paths and field names below follow PhonePe's Standard Checkout v2 API as
// known when this was written; they could not be re-checked against developer.phonepe.com from the build
// environment. Run the full flow in PhonePe Test Mode first. Correctness does not depend on the webhook body:
// every payment is confirmed with the Order Status API before it is recorded.
import type { Env } from '../env'
import { sha256Hex, timingSafeEqual } from './util'

export type PhonePeEnv = 'sandbox' | 'production'
const HOSTS: Record<PhonePeEnv, { token: string; base: string }> = {
  sandbox: { token: 'https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token', base: 'https://api-preprod.phonepe.com/apis/pg-sandbox' },
  production: { token: 'https://api.phonepe.com/apis/identity-manager/v1/oauth/token', base: 'https://api.phonepe.com/apis/pg' },
}

export const phonepeEnv = (env: Env): PhonePeEnv => (env.PHONEPE_ENV === 'production' ? 'production' : 'sandbox')
export const phonepeConfigured = (env: Env) => !!(env.PHONEPE_CLIENT_ID && env.PHONEPE_CLIENT_SECRET && env.PHONEPE_CLIENT_VERSION)
export const webhookConfigured = (env: Env) => !!(env.PHONEPE_WEBHOOK_USERNAME && env.PHONEPE_WEBHOOK_PASSWORD)

export class PhonePeError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) { super(message) }
}

async function call(url: string, init: RequestInit): Promise<any> {
  let res: Response
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })
  } catch {
    throw new PhonePeError('Could not reach PhonePe. Please try again.')
  }
  const text = await res.text()
  let body: any = null
  try { body = text ? JSON.parse(text) : null } catch { body = null }
  if (!res.ok) throw new PhonePeError(`PhonePe returned ${res.status}${body?.code ? ` (${body.code})` : ''}.`, res.status, body?.code)
  return body
}

/** OAuth access token, cached in KV until shortly before it expires. */
export async function accessToken(env: Env, force = false): Promise<string> {
  if (!phonepeConfigured(env)) throw new PhonePeError('PhonePe is not set up yet.')
  const mode = phonepeEnv(env)
  const key = `phonepe:token:${mode}:${await sha256Hex(env.PHONEPE_CLIENT_ID!)}`
  if (!force) {
    const cached = await env.KV.get(key)
    if (cached) return cached
  }
  const body = new URLSearchParams({
    client_id: env.PHONEPE_CLIENT_ID!, client_version: String(env.PHONEPE_CLIENT_VERSION!), client_secret: env.PHONEPE_CLIENT_SECRET!, grant_type: 'client_credentials',
  })
  const r = await call(HOSTS[mode].token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
  const token = typeof r?.access_token === 'string' ? r.access_token : ''
  if (!token) throw new PhonePeError('PhonePe did not return an access token.')
  const expiresAt = Number(r.expires_at) || 0 // epoch seconds
  const ttl = expiresAt ? Math.floor(expiresAt - Date.now() / 1000 - 120) : 600
  if (ttl >= 60) await env.KV.put(key, token, { expirationTtl: ttl })
  return token
}

/** Calls PhonePe with the token; a 401 refreshes the token once. */
async function authed(env: Env, path: string, init: RequestInit = {}): Promise<any> {
  const url = HOSTS[phonepeEnv(env)].base + path
  const send = async (token: string) => call(url, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `O-Bearer ${token}`, ...(init.headers ?? {}) } })
  try {
    return await send(await accessToken(env))
  } catch (e) {
    if (e instanceof PhonePeError && e.status === 401) return send(await accessToken(env, true))
    throw e
  }
}

export interface CreatedOrder { orderId: string | null; redirectUrl: string; expireAt: string | null; state: string | null }

/** Create a Standard Checkout order. amount in rupees (sent as paise). */
export async function createOrder(env: Env, o: { merchantOrderId: string; amountRupees: number; redirectUrl: string; expireAfterSec: number; message: string; udf: string[] }): Promise<CreatedOrder> {
  const r = await authed(env, '/checkout/v2/pay', {
    method: 'POST',
    body: JSON.stringify({
      merchantOrderId: o.merchantOrderId,
      amount: Math.round(o.amountRupees * 100),
      expireAfter: o.expireAfterSec,
      metaInfo: Object.fromEntries(o.udf.slice(0, 5).map((v, i) => [`udf${i + 1}`, v.slice(0, 250)])),
      paymentFlow: { type: 'PG_CHECKOUT', message: o.message.slice(0, 100), merchantUrls: { redirectUrl: o.redirectUrl } },
    }),
  })
  const redirectUrl = typeof r?.redirectUrl === 'string' ? r.redirectUrl : ''
  if (!/^https:\/\//.test(redirectUrl)) throw new PhonePeError('PhonePe did not return a checkout page.')
  return { orderId: r.orderId ?? null, redirectUrl, expireAt: r.expireAt ? new Date(Number(r.expireAt)).toISOString() : null, state: r.state ?? null }
}

export interface OrderStatus {
  state: 'PENDING' | 'COMPLETED' | 'FAILED' | string
  amountPaise: number | null
  orderId: string | null
  transactionId: string | null
  paymentMode: string | null
  errorCode: string | null
}

/** The authoritative state of an order, straight from PhonePe. */
export async function orderStatus(env: Env, merchantOrderId: string): Promise<OrderStatus> {
  const r = await authed(env, `/checkout/v2/order/${encodeURIComponent(merchantOrderId)}/status?details=false`, { method: 'GET' })
  const details: any[] = Array.isArray(r?.paymentDetails) ? r.paymentDetails : []
  const done = details.find((d) => d?.state === 'COMPLETED') ?? details[details.length - 1] ?? null
  return {
    state: String(r?.state ?? 'PENDING').toUpperCase(),
    amountPaise: Number.isFinite(Number(r?.amount)) ? Number(r.amount) : null,
    orderId: r?.orderId ?? null,
    transactionId: done?.transactionId ?? null,
    paymentMode: done?.paymentMode ?? null,
    errorCode: done?.errorCode ?? r?.errorCode ?? null,
  }
}

/**
 * Webhook authenticity: PhonePe sends Authorization = SHA256("username:password") (hex) for the username and
 * password set on the webhook in the dashboard. Compared in constant time; an optional "SHA256 " prefix is allowed.
 */
export async function webhookAuthorised(env: Env, header: string | null | undefined): Promise<boolean> {
  if (!webhookConfigured(env) || !header) return false
  const given = header.trim().replace(/^sha256\s+/i, '').toLowerCase()
  const expected = await sha256Hex(`${env.PHONEPE_WEBHOOK_USERNAME}:${env.PHONEPE_WEBHOOK_PASSWORD}`)
  return timingSafeEqual(given, expected.toLowerCase())
}
