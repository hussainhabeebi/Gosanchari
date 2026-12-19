// B2B partner portal: travel-agent accounts, their sessions, property access and monthly subscription.
// Partners live in their own table (b2b_agents) with their own cookie, so a partner login never
// becomes a staff or guest session.

import type { Context, MiddlewareHandler } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import type { AppEnv, Env } from '../env'
import { all, first } from './db'
import { randomToken, sha256Hex, todayIST } from './util'

export const B2B_MONTHLY_FEE = 2000
const COOKIE = 'gs_b2b'
const SESSION_TTL = 7 * 86400

export type B2bStatus = 'pending' | 'active' | 'suspended'
export type RateTier = 'none' | 'guest' | 'staff' | 'net'

export const RATE_TIER_LABELS: Record<RateTier, string> = {
  none: 'No prices (property details only)',
  guest: 'Website (guest) rates',
  staff: 'Agent rates (staff rate)',
  net: 'Net / B2B contract rates',
}

export const PAYMENT_METHODS: Record<string, string> = { upi: 'UPI', bank: 'Bank transfer', cash: 'Cash', cheque: 'Cheque', other: 'Other' }

export interface B2bAgent {
  id: number
  company_name: string
  contact_name: string
  email: string
  phone: string | null
  city: string
  gstin: string
  status: B2bStatus
  all_properties: number
  rate_tier: RateTier
  show_contacts: number
  monthly_fee: number
  paid_until: string | null
  admin_notes: string
  last_login_at: string | null
  created_at: string
}

export const AGENT_COLUMNS = 'id, company_name, contact_name, email, phone, city, gstin, status, all_properties, rate_tier, show_contacts, monthly_fee, paid_until, admin_notes, last_login_at, created_at'

export type AccessState = 'ok' | 'pending' | 'suspended' | 'unpaid' | 'expired'

/** Whether a partner may see properties today: approved and paid up to (and including) today. */
export function accessState(a: Pick<B2bAgent, 'status' | 'paid_until'>, today = todayIST()): AccessState {
  if (a.status === 'pending') return 'pending'
  if (a.status === 'suspended') return 'suspended'
  if (!a.paid_until) return 'unpaid'
  return a.paid_until >= today ? 'ok' : 'expired'
}

export const ACCESS_LABELS: Record<AccessState, string> = {
  ok: 'Active',
  pending: 'Waiting for approval',
  suspended: 'Suspended',
  unpaid: 'Subscription not paid',
  expired: 'Subscription expired',
}

/** Same day-of-month N months later, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const target = new Date(Date.UTC(y, m - 1 + n, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(d, last))
  return target.toISOString().slice(0, 10)
}

/**
 * The period a payment of N months covers. A renewal before expiry continues from the day after the
 * current paid-until date; a lapsed or first subscription starts from the payment date.
 */
export function subscriptionPeriod(paidUntil: string | null, months: number, startFrom = todayIST()): { from: string; to: string } {
  let from = startFrom
  if (paidUntil && paidUntil >= startFrom) {
    const d = new Date(paidUntil + 'T00:00:00Z')
    d.setUTCDate(d.getUTCDate() + 1)
    from = d.toISOString().slice(0, 10)
  }
  const end = new Date(addMonths(from, months) + 'T00:00:00Z')
  end.setUTCDate(end.getUTCDate() - 1)
  return { from, to: end.toISOString().slice(0, 10) }
}

// ---- Sessions ----

export async function createB2bSession(c: Context<AppEnv>, agentId: number): Promise<void> {
  const token = randomToken(32)
  const v = (await first<{ session_version: number }>(c.env, 'SELECT session_version FROM b2b_agents WHERE id = ?', agentId))?.session_version ?? 0
  await c.env.KV.put(`b2bsess:${await sha256Hex(token)}`, JSON.stringify({ agentId, v }), { expirationTtl: SESSION_TTL })
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: c.env.ENVIRONMENT === 'production' || new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL,
  })
}

export async function destroyB2bSession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, COOKIE)
  if (token) await c.env.KV.delete(`b2bsess:${await sha256Hex(token)}`)
  deleteCookie(c, COOKIE, { path: '/' })
}

/** The logged-in partner, or null. Suspended partners and ended sessions (session_version raised) are logged out. */
export async function currentAgent(c: Context<AppEnv>): Promise<B2bAgent | null> {
  const token = getCookie(c, COOKIE)
  if (!token) return null
  const s = await c.env.KV.get<{ agentId: number; v: number }>(`b2bsess:${await sha256Hex(token)}`, 'json')
  if (!s) return null
  const a = await first<B2bAgent & { session_version: number }>(c.env, `SELECT ${AGENT_COLUMNS}, session_version FROM b2b_agents WHERE id = ?`, s.agentId)
  if (!a || a.session_version !== s.v || a.status === 'suspended') return null
  const { session_version: _, ...agent } = a
  return agent
}

/** Partner pages: must be logged in as a partner. Subscription state is checked per page. */
export const requireAgent: MiddlewareHandler<AppEnv> = async (c, next) => {
  const a = await currentAgent(c)
  if (!a) {
    const url = new URL(c.req.url)
    return c.redirect('/b2b/login?next=' + encodeURIComponent(url.pathname + url.search))
  }
  c.set('agent', a)
  await next()
}

export async function endAgentSessions(env: Env, agentId: number) {
  await env.DB.prepare('UPDATE b2b_agents SET session_version = session_version + 1 WHERE id = ?').bind(agentId).run()
}

// ---- Property access ----

/** Live property ids this partner may open, or 'all'. */
export async function allowedPropertyIds(env: Env, a: Pick<B2bAgent, 'id' | 'all_properties'>): Promise<'all' | Set<number>> {
  if (a.all_properties) return 'all'
  const rows = await all<{ property_id: number }>(env, 'SELECT property_id FROM b2b_agent_properties WHERE agent_id = ?', a.id)
  return new Set(rows.map((r) => r.property_id))
}

export function canSeeProperty(allowed: 'all' | Set<number>, id: number): boolean {
  return allowed === 'all' || allowed.has(id)
}

// ---- Prices by tier ----

export interface RoomRateRow {
  base_rate: number | null
  weekend_rate: number | null
  staff_rate: number | null
  net_rate: number | null
  extra_adult_rate: number | null
  extra_child_rate: number | null
  net_extra_adult_rate: number | null
  net_extra_child_rate: number | null
}

/** Weekday / weekend / extra-person prices a partner sees for a room. null = not set (shown as "On request"). */
export function roomRatesFor(tier: RateTier, r: RoomRateRow): { weekday: number | null; weekend: number | null; extraAdult: number | null; extraChild: number | null } | null {
  if (tier === 'none') return null
  if (tier === 'net') return { weekday: r.net_rate, weekend: null, extraAdult: r.net_extra_adult_rate, extraChild: r.net_extra_child_rate }
  if (tier === 'staff') return { weekday: r.staff_rate, weekend: null, extraAdult: r.extra_adult_rate, extraChild: r.extra_child_rate }
  return { weekday: r.base_rate, weekend: r.weekend_rate ?? r.base_rate, extraAdult: r.extra_adult_rate, extraChild: r.extra_child_rate }
}

export interface SeasonRateRow {
  rate: number | null
  weekend_rate: number | null
  staff_rate: number | null
  staff_weekend_rate: number | null
  net_rate: number | null
  net_weekend_rate: number | null
  supplement: number | null
  net_supplement: number | null
}

export function seasonRatesFor(tier: RateTier, s: SeasonRateRow): { weekday: number | null; weekend: number | null; supplement: number | null } | null {
  if (tier === 'none') return null
  if (tier === 'net') return { weekday: s.net_rate, weekend: s.net_weekend_rate, supplement: s.net_supplement }
  if (tier === 'staff') return { weekday: s.staff_rate, weekend: s.staff_weekend_rate, supplement: s.supplement }
  return { weekday: s.rate, weekend: s.weekend_rate, supplement: s.supplement }
}
