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

/** Which call failed and what PhonePe said, for the staff page and Cloudflare logs. Never includes keys or tokens. */
function fail(step: string, message: string, status?: number, code?: string): never {
  console.error('PhonePe error', JSON.stringify({ step, status, code, message }))
  throw new PhonePeError(`${step}: ${message}`, status, code)
}

async function call(step: string, url: string, init: RequestInit): Promise<any> {
  let res: Response
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })
  } catch (e) {
    fail(step, `could not reach PhonePe (${e instanceof Error ? e.name : 'network error'})`)
  }
  const text = await res.text()
  let body: any = null
  try { body = text ? JSON.parse(text) : null } catch { body = null }
  if (!res.ok) {
    let detail = [body?.code, body?.message, body?.error, body?.error_description].filter((x) => typeof x === 'string' && x).join(' – ').slice(0, 200)
    // Not JSON (e.g. a firewall "Access Denied" page): keep the start of the text and the server header, which tell
    // PhonePe support exactly what refused the request.
    if (!detail && text && body === null) detail = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)
    const server = res.headers.get('server')
    fail(step, `HTTP ${res.status}${server ? ` [server: ${server.slice(0, 40)}]` : ''}${detail ? ` ${detail}` : ''}`, res.status, typeof body?.code === 'string' ? body.code : undefined)
  }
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
  const r = await call('Sign-in (auth token)', HOSTS[mode].token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
  const token = typeof r?.access_token === 'string' ? r.access_token : ''
  if (!token) fail('Sign-in (auth token)', 'no access_token in the response')
  const expiresAt = Number(r.expires_at) || 0 // epoch seconds
  const ttl = expiresAt ? Math.floor(expiresAt - Date.now() / 1000 - 120) : 600
  if (ttl >= 60) await env.KV.put(key, token, { expirationTtl: ttl })
  return token
}

/** Calls PhonePe with the token; a 401 refreshes the token once. */
async function authed(env: Env, step: string, path: string, init: RequestInit = {}): Promise<any> {
  const url = HOSTS[phonepeEnv(env)].base + path
  const send = async (token: string) => call(step, url, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `O-Bearer ${token}`, ...(init.headers ?? {}) } })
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
  const r = await authed(env, 'Create payment', '/checkout/v2/pay', {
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
  if (!/^https:\/\//.test(redirectUrl)) fail('Create payment', 'no redirectUrl in the response')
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
  const r = await authed(env, 'Order status', `/checkout/v2/order/${encodeURIComponent(merchantOrderId)}/status?details=false`, { method: 'GET' })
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

export interface StatusProbe { label: string; path: string; status: number | null; body: string }

/**
 * Admin diagnostic: ask PhonePe for ONE order's status in a few request shapes and report which it accepts.
 * Read-only (GET status calls only): it cannot create, change or refund a payment. Never returns the token or keys.
 */
export async function diagnoseOrderStatus(env: Env, merchantOrderId: string, phonepeOrderId: string | null): Promise<{ signIn: string; probes: StatusProbe[] }> {
  let token: string
  let signIn = 'OK'
  try {
    token = await accessToken(env, true)
  } catch (e) {
    signIn = e instanceof Error ? e.message : 'sign-in failed'
    // A fresh sign-in was refused: still test the status call with the last saved sign-in, if there is one.
    const cached = await env.KV.get(`phonepe:token:${phonepeEnv(env)}:${await sha256Hex(env.PHONEPE_CLIENT_ID ?? '')}`)
    if (!cached) return { signIn: `${signIn} (no saved sign-in to test the status call with)`, probes: [] }
    token = cached
    signIn += ' — status calls below use the last saved sign-in'
  }
  const base = HOSTS[phonepeEnv(env)].base
  const id = encodeURIComponent(merchantOrderId)
  const auth = { Authorization: `O-Bearer ${token}` }
  const variants: { label: string; path: string; headers: Record<string, string> }[] = [
    { label: 'A. Current request (Content-Type JSON, ?details=false)', path: `/checkout/v2/order/${id}/status?details=false`, headers: { 'Content-Type': 'application/json', ...auth } },
    { label: 'B. Without ?details', path: `/checkout/v2/order/${id}/status`, headers: { 'Content-Type': 'application/json', ...auth } },
    { label: 'C. Accept JSON, no Content-Type', path: `/checkout/v2/order/${id}/status?details=false`, headers: { Accept: 'application/json', ...auth } },
    { label: 'D. Accept JSON, no Content-Type, without ?details', path: `/checkout/v2/order/${id}/status`, headers: { Accept: 'application/json', ...auth } },
    { label: 'E. ?details=true', path: `/checkout/v2/order/${id}/status?details=true`, headers: { 'Content-Type': 'application/json', ...auth } },
    { label: 'F. Accept JSON + User-Agent, no Content-Type', path: `/checkout/v2/order/${id}/status?details=false`, headers: { Accept: 'application/json', 'User-Agent': 'GoSanchari/1.0', ...auth } },
    ...(phonepeOrderId ? [{ label: "G. PhonePe's own order id in the path", path: `/checkout/v2/order/${encodeURIComponent(phonepeOrderId)}/status`, headers: { 'Content-Type': 'application/json', ...auth } }] : []),
  ]
  const probes: StatusProbe[] = []
  for (const v of variants) {
    try {
      const res = await fetch(base + v.path, { method: 'GET', headers: v.headers, signal: AbortSignal.timeout(15_000) })
      const text = (await res.text()).replace(/\s+/g, ' ').slice(0, 300)
      probes.push({ label: v.label, path: v.path, status: res.status, body: text.replace(token, '[token]') })
    } catch (e) {
      probes.push({ label: v.label, path: v.path, status: null, body: e instanceof Error ? e.name : 'network error' })
    }
  }
  console.log('PhonePe status diagnostic', JSON.stringify({ mode: phonepeEnv(env), merchantOrderId, results: probes.map((x) => [x.label.slice(0, 2), x.status]) }))
  return { signIn, probes }
}

