// PhonePe payment links: creation, payment attempts and confirmation.
//
// Rules
// - Staff choose any amount for any booking reference; several links per booking are allowed.
// - A guest opens /pay/<token> and presses Pay; each press creates one short-lived PhonePe order (an "attempt").
// - A payment is successful ONLY when PhonePe's Order Status API says COMPLETED for that order and the amount
//   matches. Browser redirects and webhooks only trigger that server-side check.
// - Each completed PhonePe order is recorded once (unique merchant_order_id in payment_link_receipts); for booking
//   records it is also added to the booking's amount paid once (applyOnlinePayment).
// - Test Mode (PHONEPE_ENV=sandbox) and live are kept apart: every row carries its mode, a link can only be paid and
//   checked in the mode it was made in, and test payments never reach bookings, the payments table or live totals.
import type { Env } from '../env'
import { all, first, insertId, logActivity, run } from './db'
import { applyOnlinePayment } from './bookings'
import { createOrder, orderStatus, PhonePeError, phonepeConfigured, phonepeEnv, type PhonePeEnv } from './phonepe'
import { normalizePhone, nowIso, randomToken } from './util'

export type LinkStatus = 'pending' | 'failed' | 'paid' | 'expired' | 'cancelled'

export interface PaymentLink {
  id: number
  token: string
  booking_ref: string
  booking_id: number | null
  confirmation_request_id: number | null
  guest_name: string
  guest_phone: string | null
  amount: number
  note: string
  mode: PhonePeEnv
  status: LinkStatus
  expires_at: string
  paid_at: string | null
  paid_amount: number | null
  phonepe_transaction_id: string | null
  payment_mode: string | null
  payment_id: number | null
  created_by: number | null
  cancelled_by: number | null
  created_at: string
  updated_at: string
}

export interface Attempt {
  id: number
  link_id: number
  merchant_order_id: string
  mode: PhonePeEnv
  phonepe_order_id: string | null
  redirect_url: string | null
  order_expires_at: string | null
  state: 'CREATED' | 'PENDING' | 'COMPLETED' | 'FAILED' | 'EXPIRED' | 'MISMATCH'
  transaction_id: string | null
  payment_mode: string | null
  error_code: string | null
  recorded: number
  last_checked_at: string | null
  created_at: string
}

export const MIN_AMOUNT = 1
export const MAX_AMOUNT = 10_00_000 // ₹10 lakh per link
export const VALIDITY_DAYS = [1, 3, 7, 15, 30] as const
/** How long one PhonePe order stays open after the guest presses Pay. */
export const ORDER_WINDOW_SEC = 900

export const STATUS_LABEL: Record<LinkStatus, string> = { pending: 'Pending', failed: 'Failed (can retry)', paid: 'Paid', expired: 'Expired', cancelled: 'Cancelled' }

/** Expired is derived from the clock, so a link never looks payable after its date. */
export function effectiveStatus(l: Pick<PaymentLink, 'status' | 'expires_at'>, now = nowIso()): LinkStatus {
  if ((l.status === 'pending' || l.status === 'failed') && l.expires_at <= now) return 'expired'
  return l.status
}
export const payable = (l: Pick<PaymentLink, 'status' | 'expires_at'>) => ['pending', 'failed'].includes(effectiveStatus(l))

/** A link can only be paid (and its payments checked) with the PhonePe keys of the mode it was made in. */
export const sameMode = (env: Env, l: Pick<PaymentLink, 'mode'>) => l.mode === phonepeEnv(env)
export const isTest = (l: Pick<PaymentLink, 'mode'>) => l.mode !== 'production'

export const linkUrl = (env: Env, l: Pick<PaymentLink, 'token'>) => new URL(`/pay/${l.token}`, env.SITE_URL).href

/** Booking references staff can pick: booking records and approved Booking Approvals. */
export async function lookupBookings(env: Env, q: string) {
  const like = `%${q.trim()}%`
  const [bookings, requests] = await Promise.all([
    all<{ id: number; code: string; guest_name: string; guest_phone: string; property: string; check_in: string }>(
      env,
      `SELECT b.id, b.code, b.guest_name, b.guest_phone, p.name AS property, b.check_in FROM bookings b JOIN properties p ON p.id = b.property_id
       WHERE b.status != 'cancelled' AND (b.code LIKE ? OR b.guest_name LIKE ? OR b.guest_phone LIKE ?) ORDER BY b.id DESC LIMIT 8`, like, like, like,
    ),
    all<{ id: number; code: string; guest_name: string | null; guest_phone: string | null; property: string | null; check_in: string | null }>(
      env,
      `SELECT r.id, r.code, json_extract(r.details,'$.guest_name') AS guest_name, json_extract(r.details,'$.guest_phone') AS guest_phone,
         json_extract(r.details,'$.resort_name') AS property, json_extract(r.details,'$.check_in') AS check_in
       FROM quotation_confirmation_requests r WHERE r.status = 'approved'
         AND (r.code LIKE ? OR json_extract(r.details,'$.guest_name') LIKE ? OR json_extract(r.details,'$.guest_phone') LIKE ?) ORDER BY r.id DESC LIMIT 8`, like, like, like,
    ),
  ])
  return [
    ...bookings.map((b) => ({ kind: 'booking' as const, id: b.id, ref: b.code, guest_name: b.guest_name, guest_phone: b.guest_phone, property: b.property, check_in: b.check_in })),
    ...requests.map((r) => ({ kind: 'request' as const, id: r.id, ref: r.code, guest_name: r.guest_name ?? '', guest_phone: r.guest_phone ?? '', property: r.property ?? '', check_in: r.check_in ?? '' })),
  ]
}

/** Match a typed reference to a booking record or an approved Booking Approval (exact code). */
async function resolveRef(env: Env, ref: string) {
  const b = await first<{ id: number }>(env, 'SELECT id FROM bookings WHERE code = ? COLLATE NOCASE', ref)
  if (b) return { booking_id: b.id, confirmation_request_id: null }
  const r = await first<{ id: number }>(env, "SELECT id FROM quotation_confirmation_requests WHERE code = ? COLLATE NOCASE AND status = 'approved'", ref)
  return { booking_id: null, confirmation_request_id: r?.id ?? null }
}

export async function createLink(env: Env, userId: number, input: { booking_ref: string; guest_name: string; guest_phone: string; amount: string; validity_days: string; note: string }): Promise<{ link: PaymentLink } | { err: string }> {
  const ref = input.booking_ref.trim().slice(0, 60)
  const name = input.guest_name.trim().slice(0, 80)
  const phoneRaw = input.guest_phone.trim()
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null
  const amount = /^\d+$/.test(input.amount.trim()) ? Number(input.amount.trim()) : NaN
  const days = Number(input.validity_days)
  if (!ref) return { err: 'Enter or choose a booking reference.' }
  if (!name) return { err: 'Enter the guest name.' }
  if (phoneRaw && !phone) return { err: 'Enter a valid guest phone number, or leave it blank.' }
  if (!Number.isSafeInteger(amount) || amount < MIN_AMOUNT || amount > MAX_AMOUNT) return { err: `Enter a whole-rupee amount from ₹${MIN_AMOUNT} to ₹${MAX_AMOUNT.toLocaleString('en-IN')}.` }
  if (!(VALIDITY_DAYS as readonly number[]).includes(days)) return { err: 'Choose how long the link stays valid.' }
  const { booking_id, confirmation_request_id } = await resolveRef(env, ref)
  const expires = new Date(Date.now() + days * 86_400_000).toISOString()
  const id = await insertId(
    env,
    `INSERT INTO payment_links (token, booking_ref, booking_id, confirmation_request_id, guest_name, guest_phone, amount, note, mode, expires_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    randomToken(24), ref, booking_id, confirmation_request_id, name, phone, amount, input.note.trim().slice(0, 300), phonepeEnv(env), expires, userId,
  )
  await logActivity(env, userId, 'payment_link.created', 'payment_link', id, { booking_ref: ref, amount, mode: phonepeEnv(env) })
  return { link: (await first<PaymentLink>(env, 'SELECT * FROM payment_links WHERE id = ?', id))! }
}

const latestAttempt = (env: Env, linkId: number) => first<Attempt>(env, 'SELECT * FROM payment_link_attempts WHERE link_id = ? ORDER BY id DESC LIMIT 1', linkId)

/** Ask PhonePe about one attempt and apply the answer. Safe to call any number of times, from anywhere. */
export async function reconcileAttempt(env: Env, attempt: Attempt): Promise<Attempt['state']> {
  if (attempt.recorded || ['COMPLETED', 'MISMATCH'].includes(attempt.state)) return attempt.state
  // A Test Mode order cannot be looked up with live keys (or the other way round): leave it as it is.
  if (attempt.mode !== phonepeEnv(env)) return attempt.state
  const link = await first<PaymentLink>(env, 'SELECT * FROM payment_links WHERE id = ?', attempt.link_id)
  if (!link) return attempt.state
  let st: Awaited<ReturnType<typeof orderStatus>>
  try {
    st = await orderStatus(env, attempt.merchant_order_id)
  } catch (e) {
    // Keep the reason on the attempt so staff see it (the attempt stays open and is checked again later).
    if (e instanceof PhonePeError) await run(env, 'UPDATE payment_link_attempts SET error_code = ?, last_checked_at = ?, updated_at = ? WHERE id = ? AND recorded = 0', e.message.slice(0, 250), nowIso(), nowIso(), attempt.id)
    throw e
  }
  const now = nowIso()
  if (st.state === 'COMPLETED') {
    if (st.amountPaise !== link.amount * 100) {
      // Never count an amount we did not ask for; flag it for the team instead.
      await run(env, "UPDATE payment_link_attempts SET state = 'MISMATCH', transaction_id = ?, payment_mode = ?, last_checked_at = ?, updated_at = ? WHERE id = ? AND recorded = 0", st.transactionId, st.paymentMode, now, now, attempt.id)
      await logActivity(env, null, 'payment_link.amount_mismatch', 'payment_link', link.id, { merchantOrderId: attempt.merchant_order_id, expected: link.amount * 100, got: st.amountPaise })
      return 'MISMATCH'
    }
    await recordCompleted(env, link, attempt, st.transactionId, st.paymentMode, now)
    return 'COMPLETED'
  }
  if (st.state === 'FAILED') {
    await run(env, "UPDATE payment_link_attempts SET state = 'FAILED', transaction_id = COALESCE(?, transaction_id), payment_mode = COALESCE(?, payment_mode), error_code = ?, last_checked_at = ?, updated_at = ? WHERE id = ? AND recorded = 0", st.transactionId, st.paymentMode, st.errorCode, now, now, attempt.id)
    await run(env, "UPDATE payment_links SET status = 'failed', updated_at = ? WHERE id = ? AND status IN ('pending','failed')", now, link.id)
    return 'FAILED'
  }
  const lapsed = attempt.order_expires_at ? attempt.order_expires_at < new Date(Date.now() - 30 * 60_000).toISOString() : false
  await run(env, 'UPDATE payment_link_attempts SET state = ?, last_checked_at = ?, updated_at = ? WHERE id = ? AND recorded = 0', lapsed ? 'EXPIRED' : 'PENDING', now, now, attempt.id)
  return lapsed ? 'EXPIRED' : 'PENDING'
}

/** Count a completed PhonePe order exactly once (each step is idempotent, so a retry after a crash completes it). */
async function recordCompleted(env: Env, link: PaymentLink, attempt: Attempt, transactionId: string | null, paymentMode: string | null, now: string) {
  const fresh = await env.DB.prepare(
    `INSERT INTO payment_link_receipts (link_id, attempt_id, merchant_order_id, booking_ref, mode, amount, transaction_id, payment_mode, paid_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(merchant_order_id) DO NOTHING`,
  ).bind(link.id, attempt.id, attempt.merchant_order_id, link.booking_ref, attempt.mode, link.amount, transactionId, paymentMode, now).run()
  // Test Mode payments are not real money: they never reach the booking or the payments table.
  const paymentId = link.booking_id && attempt.mode === 'production' ? await applyOnlinePayment(env, link.booking_id, link.amount, attempt.merchant_order_id, transactionId) : null
  await env.DB.batch([
    env.DB.prepare("UPDATE payment_link_attempts SET state = 'COMPLETED', recorded = 1, transaction_id = ?, payment_mode = ?, last_checked_at = ?, updated_at = ? WHERE id = ?")
      .bind(transactionId, paymentMode, now, now, attempt.id),
    env.DB.prepare(`UPDATE payment_links SET status = 'paid',
       paid_amount = (SELECT SUM(amount) FROM payment_link_receipts WHERE link_id = ?),
       paid_at = COALESCE(paid_at, (SELECT MIN(paid_at) FROM payment_link_receipts WHERE link_id = ?)),
       phonepe_transaction_id = COALESCE(phonepe_transaction_id, ?), payment_mode = COALESCE(payment_mode, ?),
       payment_id = COALESCE(payment_id, ?), updated_at = ? WHERE id = ?`)
      .bind(link.id, link.id, transactionId, paymentMode, paymentId, now, link.id),
  ])
  if ((fresh.meta?.changes ?? 0) > 0) await logActivity(env, null, 'payment_link.paid', 'payment_link', link.id, { booking_ref: link.booking_ref, amount: link.amount, transactionId, merchantOrderId: attempt.merchant_order_id })
}

/** Re-check every open attempt of a link with PhonePe (staff "Check status", the return page, the daily job). */
export async function reconcileLink(env: Env, linkId: number) {
  if (!phonepeConfigured(env)) return
  const open = await all<Attempt>(env, "SELECT * FROM payment_link_attempts WHERE link_id = ? AND mode = ? AND state IN ('CREATED','PENDING') AND recorded = 0 ORDER BY id", linkId, phonepeEnv(env))
  for (const a of open) {
    try { await reconcileAttempt(env, a) } catch (e) { if (!(e instanceof PhonePeError)) throw e }
  }
}

/** Open attempts not checked for a while (missed webhooks): used by the dashboard and the daily job. */
export async function reconcileStale(env: Env, limit = 10) {
  if (!phonepeConfigured(env)) return 0
  const cutoff = new Date(Date.now() - 3 * 60_000).toISOString()
  const stale = await all<Attempt>(
    env,
    "SELECT * FROM payment_link_attempts WHERE mode = ? AND state IN ('CREATED','PENDING') AND recorded = 0 AND created_at < ? AND (last_checked_at IS NULL OR last_checked_at < ?) ORDER BY id LIMIT ?",
    phonepeEnv(env), cutoff, cutoff, limit,
  )
  for (const a of stale) {
    try { await reconcileAttempt(env, a) } catch (e) { if (!(e instanceof PhonePeError)) throw e }
  }
  return stale.length
}

export async function expireLinks(env: Env) {
  const now = nowIso()
  await run(env, "UPDATE payment_links SET status = 'expired', updated_at = ? WHERE status IN ('pending','failed') AND expires_at <= ? AND NOT EXISTS (SELECT 1 FROM payment_link_attempts a WHERE a.link_id = payment_links.id AND a.state IN ('CREATED','PENDING'))", now, now)
}

/**
 * The guest pressed Pay: reuse an open PhonePe order, or create a new one. Returns where to send the guest.
 * An open order is checked with PhonePe first, so a payment that already went through is never charged twice.
 */
export async function startPayment(env: Env, link: PaymentLink): Promise<{ redirect: string } | { paid: true } | { err: string }> {
  if (!phonepeConfigured(env)) return { err: 'Online payment is not available yet. Please contact Go Sanchari.' }
  if (!payable(link)) return { err: 'This payment link is no longer active. Please ask Go Sanchari for a new link.' }
  if (!sameMode(env, link)) return { err: isTest(link) ? 'This was a test payment link and cannot be paid. Please ask Go Sanchari for a new link.' : 'Online payment is temporarily unavailable. Please contact Go Sanchari.' }
  const last = await latestAttempt(env, link.id)
  if (last && ['CREATED', 'PENDING'].includes(last.state)) {
    try {
      const state = await reconcileAttempt(env, last)
      if (state === 'COMPLETED') return { paid: true }
      if (state === 'PENDING' && last.redirect_url && last.order_expires_at && last.order_expires_at > new Date(Date.now() + 60_000).toISOString()) return { redirect: last.redirect_url }
    } catch (e) {
      if (!(e instanceof PhonePeError)) throw e
      return { err: 'We could not reach PhonePe just now. Please try again in a minute.' }
    }
  }
  const count = (await first<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM payment_link_attempts WHERE link_id = ?', link.id))?.n ?? 0
  if (count >= 20) return { err: 'Too many payment attempts on this link. Please ask Go Sanchari for a new link.' }
  // Letters and digits only, well under PhonePe's length limit.
  const merchantOrderId = `GSPL${link.id}N${count + 1}${randomToken(6).replace(/[^A-Za-z0-9]/g, '').slice(0, 6)}`
  const attemptId = await insertId(env, 'INSERT INTO payment_link_attempts (link_id, merchant_order_id, mode) VALUES (?, ?, ?)', link.id, merchantOrderId, link.mode)
  try {
    const order = await createOrder(env, {
      merchantOrderId, amountRupees: link.amount, expireAfterSec: ORDER_WINDOW_SEC,
      redirectUrl: new URL(`/pay/${link.token}/return`, env.SITE_URL).href,
      message: `Go Sanchari booking ${link.booking_ref}`, udf: [link.booking_ref, String(link.id)],
    })
    const expires = order.expireAt ?? new Date(Date.now() + ORDER_WINDOW_SEC * 1000).toISOString()
    await run(env, "UPDATE payment_link_attempts SET state = 'PENDING', phonepe_order_id = ?, redirect_url = ?, order_expires_at = ?, updated_at = ? WHERE id = ?", order.orderId, order.redirectUrl, expires, nowIso(), attemptId)
    await run(env, "UPDATE payment_links SET status = 'pending', updated_at = ? WHERE id = ? AND status = 'failed'", nowIso(), link.id)
    return { redirect: order.redirectUrl }
  } catch (e) {
    if (!(e instanceof PhonePeError)) throw e
    await run(env, "UPDATE payment_link_attempts SET state = 'FAILED', error_code = ?, updated_at = ? WHERE id = ?", e.message.slice(0, 250), nowIso(), attemptId)
    return { err: 'We could not start the payment with PhonePe. Please try again in a minute.' }
  }
}

/** Total confirmed online collection for a booking reference (live payments only; test payments are counted apart). */
export const collectedFor = (env: Env, ref: string) =>
  first<{ total: number; n: number; test_total: number; test_n: number }>(env,
    `SELECT COALESCE(SUM(CASE WHEN mode = 'production' THEN amount END), 0) AS total, COUNT(CASE WHEN mode = 'production' THEN 1 END) AS n,
       COALESCE(SUM(CASE WHEN mode != 'production' THEN amount END), 0) AS test_total, COUNT(CASE WHEN mode != 'production' THEN 1 END) AS test_n
     FROM payment_link_receipts WHERE booking_ref = ? COLLATE NOCASE`, ref)
