// PhonePe payment links.
//   Staff   /staff/payment-links…   create a link for a booking reference and any amount, share it on WhatsApp
//   Guest   /pay/:token…            see the amount and pay with PhonePe (no login)
//   PhonePe /webhooks/phonepe       payment updates; each one is confirmed with the Order Status API
//   Admin   /admin/payment-links…   every link, status, staff member, PhonePe transaction id, totals, CSV export
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../env'
import { page } from '../views/layout'
import { Empty, Field, Pager, Select, Stat, Table } from '../views/components'
import { permissionsFor, rateLimit, requirePerm } from '../lib/auth'
import { all, first, logActivity } from '../lib/db'
import { getSettings } from '../lib/settings'
import { fmtDate, fmtDateTime, int, isDate, money, nowIso, str, toCsv, todayIST } from '../lib/util'
import { diagnoseOrderStatus, phonepeConfigured, phonepeEnv, webhookAuthorised, webhookConfigured, PhonePeError } from '../lib/phonepe'
import {
  collectedFor, createLink, effectiveStatus, expireLinks, isTest, linkUrl, lookupBookings, payable, reconcileAttempt, reconcileLink, reconcileStale, sameMode,
  startPayment, STATUS_LABEL, VALIDITY_DAYS, type Attempt, type LinkStatus, type PaymentLink,
} from '../lib/payment-links'
import { clientIp, form, pageNum, redirectMsg } from './helpers'
import { revealProperties } from '../lib/privacy'
import { parseJson } from '../lib/util'

export const paymentLinkRoutes = new Hono<AppEnv>()

/** Which Cloudflare data centre is running this request (its calls to PhonePe leave from there) and the visitor's country. */
function servedFrom(c: Context<AppEnv>) {
  const cf = (c.req.raw as unknown as { cf?: { colo?: string; country?: string } }).cf
  return { colo: cf?.colo ?? 'unknown', country: cf?.country ?? 'unknown' }
}

const StatusPill = ({ s }: { s: LinkStatus }) => <span class={`pill paylink-${s}`}>{STATUS_LABEL[s]}</span>
/** Test Mode links are labelled everywhere so they are never taken for real money. */
const TestTag = ({ l }: { l: Pick<PaymentLink, 'mode'> }) => (isTest(l) ? <span class="pill paylink-test" title="PhonePe Test Mode: no real money">TEST</span> : null)
const waText = (l: PaymentLink, url: string, business: string) =>
  `Hi ${l.guest_name}, please use this secure PhonePe link to pay ${money(l.amount)} for your ${business} booking ${l.booking_ref}: ${url}\nThe link is valid until ${fmtDate(l.expires_at)}.`
const waHref = (l: PaymentLink, text: string) => `https://wa.me/${(l.guest_phone ?? '').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`

/** A link a staff member may see: their own, or any if they can see payments. */
async function staffLink(c: Context<AppEnv>, id: number) {
  const u = c.get('user')!
  const l = await first<PaymentLink & { staff_name: string | null }>(c.env, 'SELECT l.*, u.name AS staff_name FROM payment_links l LEFT JOIN users u ON u.id = l.created_by WHERE l.id = ?', id)
  if (!l) return null
  if (l.created_by === u.id) return l
  return (await permissionsFor(c.env, u.role)).manage_payments ? l : null
}

const NotSetUp = () => (
  <div class="flash flash-err">PhonePe is not connected yet, so links can be created but guests cannot pay. An admin adds the PhonePe keys as Cloudflare secrets (see the setup notes in the pull request).</div>
)

// ---------- Staff: list ----------
paymentLinkRoutes.get('/staff/payment-links', requirePerm('manage_bookings'), async (c) => {
  const u = c.get('user')!
  const pg = pageNum(c)
  const rows = await all<PaymentLink>(c.env, 'SELECT * FROM payment_links WHERE created_by = ? ORDER BY id DESC LIMIT 51 OFFSET ?', u.id, (pg - 1) * 50)
  return page(c, { title: 'Payment links', area: 'staff', active: 'payment-links' }, (
    <div class="stack-lg">
      <div class="row-between"><h1>Payment links</h1><a class="btn" href="/staff/payment-links/new">+ New payment link</a></div>
      {!phonepeConfigured(c.env) && <NotSetUp />}
      <p class="small muted">Links you created. Guests pay securely with PhonePe; a payment is marked paid only after PhonePe confirms it.</p>
      <Table head={['Created', 'Booking', 'Guest', 'Amount', 'Status', 'Valid until', '']}>
        {rows.slice(0, 50).map((l) => (
          <tr>
            <td class="small nowrap">{fmtDateTime(l.created_at)}</td>
            <td>{l.booking_ref} <TestTag l={l} /></td>
            <td>{l.guest_name}<div class="muted small">{l.guest_phone ?? ''}</div></td>
            <td>{money(l.amount)}</td>
            <td><StatusPill s={effectiveStatus(l)} /></td>
            <td class="small nowrap">{fmtDate(l.expires_at)}</td>
            <td><a class="btn btn-sm btn-outline" href={`/staff/payment-links/${l.id}`}>Open</a></td>
          </tr>
        ))}
      </Table>
      {rows.length === 0 && <Empty>No payment links yet.</Empty>}
      <Pager page={pg} hasMore={rows.length > 50} base="/staff/payment-links" />
    </div>
  ))
})

// ---------- Staff: booking lookup (JSON for the form) ----------
paymentLinkRoutes.get('/staff/payment-links/lookup', requirePerm('manage_bookings'), async (c) => {
  const q = str(c.req.query('q'), 60)
  if (q.length < 2) return c.json({ results: [] })
  return c.json({ results: await lookupBookings(c.env, q) })
})

// ---------- Staff: new link ----------
function newForm(c: Context<AppEnv>, v: Record<string, string>, err?: string, status = 200) {
  return page(c, { title: 'New payment link', area: 'staff', active: 'payment-links', head: <script src="/content-editor.js" defer /> }, (
    <div class="stack-lg narrow">
      <p><a href="/staff/payment-links">← Payment links</a></p>
      <h1>New payment link</h1>
      {!phonepeConfigured(c.env) && <NotSetUp />}
      {err && <div class="flash flash-err" role="alert">{err}</div>}
      <form method="post" action="/staff/payment-links" class="card stack" data-paylink-form>
        <div class="field" data-booking-lookup data-lookup-url="/staff/payment-links/lookup">
          <label class="field-label" for="paylink-find">Find booking (optional)</label>
          <input id="paylink-find" type="search" placeholder="Booking code, guest name or phone" autocomplete="off" data-lookup-input />
          <ul class="paylink-results" data-lookup-results hidden></ul>
          <span class="hint">Choose a booking to fill in the details, or type them below.</span>
        </div>
        <Field label="Booking reference *" hint="Booking code (BK-…), Booking Approval code (VC-…) or your own reference."><input name="booking_ref" value={v.booking_ref ?? ''} required maxlength={60} data-fill="ref" /></Field>
        <div class="grid grid-2">
          <Field label="Guest name *"><input name="guest_name" value={v.guest_name ?? ''} required maxlength={80} data-fill="guest_name" /></Field>
          <Field label="Guest WhatsApp number" hint="Used for the WhatsApp share button."><input name="guest_phone" value={v.guest_phone ?? ''} inputmode="tel" maxlength={20} data-fill="guest_phone" /></Field>
        </div>
        <div class="grid grid-2">
          <Field label="Amount to collect (₹) *" hint="Any amount: an advance, the balance or part of it."><input name="amount" type="number" min="1" step="1" value={v.amount ?? ''} required /></Field>
          <Field label="Link valid for"><Select name="validity_days" value={v.validity_days ?? '7'} options={VALIDITY_DAYS.map((d) => [String(d), `${d} day${d === 1 ? '' : 's'}`])} /></Field>
        </div>
        <Field label="Note for the guest (optional)"><input name="note" value={v.note ?? ''} maxlength={300} placeholder="e.g. Advance for 2 nights at Misty Hills" /></Field>
        <div><button class="btn">Generate payment link</button></div>
      </form>
    </div>
  ), status)
}

paymentLinkRoutes.get('/staff/payment-links/new', requirePerm('manage_bookings'), async (c) => {
  const ref = str(c.req.query('ref'), 60)
  const prev = ref ? await first<PaymentLink>(c.env, 'SELECT * FROM payment_links WHERE booking_ref = ? COLLATE NOCASE ORDER BY id DESC LIMIT 1', ref) : null
  return newForm(c, { booking_ref: ref, guest_name: prev?.guest_name ?? '', guest_phone: prev?.guest_phone ?? '' })
})

paymentLinkRoutes.post('/staff/payment-links', requirePerm('manage_bookings'), async (c) => {
  const f = await form(c)
  if (!(await rateLimit(c.env, `paylink-create:${c.get('user')!.id}`, 60, 3600))) return newForm(c, f, 'Too many links in the last hour. Please wait a little.', 429)
  const r = await createLink(c.env, c.get('user')!.id, { booking_ref: f.booking_ref ?? '', guest_name: f.guest_name ?? '', guest_phone: f.guest_phone ?? '', amount: f.amount ?? '', validity_days: f.validity_days ?? '7', note: f.note ?? '' })
  if ('err' in r) return newForm(c, f, r.err, 400)
  return redirectMsg(c, `/staff/payment-links/${r.link.id}`, { ok: 'Payment link created. Copy it or share it on WhatsApp.' })
})

// ---------- Staff: one link ----------
paymentLinkRoutes.get('/staff/payment-links/:id', requirePerm('manage_bookings'), async (c) => {
  const l = await staffLink(c, int(c.req.param('id')))
  if (!l) return c.notFound()
  const [attempts, receipts, total, settings, siblings] = await Promise.all([
    all<Attempt>(c.env, 'SELECT * FROM payment_link_attempts WHERE link_id = ? ORDER BY id DESC', l.id),
    all<{ amount: number; transaction_id: string | null; payment_mode: string | null; paid_at: string }>(c.env, 'SELECT amount, transaction_id, payment_mode, paid_at FROM payment_link_receipts WHERE link_id = ? ORDER BY id', l.id),
    collectedFor(c.env, l.booking_ref), getSettings(c.env),
    all<PaymentLink>(c.env, 'SELECT * FROM payment_links WHERE booking_ref = ? COLLATE NOCASE AND id != ? ORDER BY id DESC LIMIT 20', l.booking_ref, l.id),
  ])
  const url = linkUrl(c.env, l)
  const text = waText(l, url, settings.business.name)
  const st = effectiveStatus(l)
  return page(c, { title: `Payment link · ${l.booking_ref}`, area: 'staff', active: 'payment-links', head: <script src="/content-editor.js" defer /> }, (
    <div class="stack-lg">
      <p><a href="/staff/payment-links">← Payment links</a></p>
      <div class="row-between"><h1>{money(l.amount)} · {l.booking_ref}</h1><span><TestTag l={l} /> <StatusPill s={st} /></span></div>
      {!phonepeConfigured(c.env) && <NotSetUp />}
      {isTest(l) && <div class="flash">This is a <strong>Test Mode</strong> link: payments made with it are not real money and are not added to the booking.</div>}
      {!sameMode(c.env, l) && payable(l) && <div class="flash flash-err">PhonePe is now in {isTest(l) ? 'live' : 'Test'} mode, so this {isTest(l) ? 'test' : 'live'} link cannot be paid. Create a new link.</div>}
      <section class="card stack">
        <p>{l.guest_name}{l.guest_phone ? ` · ${l.guest_phone}` : ''} · valid until {fmtDateTime(l.expires_at)} · created by {l.staff_name ?? '—'} on {fmtDateTime(l.created_at)}</p>
        {l.note && <p class="small">Note: {l.note}</p>}
        {payable(l) && sameMode(c.env, l) && (
          <>
            <Field label="Payment link"><input value={url} readonly data-copy-source /></Field>
            <div class="row wrap-row">
              <button type="button" class="btn btn-outline" data-copy-text={url}>Copy link</button>
              <a class="btn btn-wa" href={waHref(l, text)} target="_blank" rel="noopener noreferrer">Share on WhatsApp</a>
            </div>
          </>
        )}
        {st === 'paid' && <p><strong>Paid {money(l.paid_amount ?? l.amount)}</strong> on {fmtDateTime(l.paid_at)} · PhonePe transaction {l.phonepe_transaction_id ?? '—'}{l.payment_mode ? ` · ${l.payment_mode}` : ''}</p>}
        <div class="row wrap-row">
          <form method="post" action={`/staff/payment-links/${l.id}/check`}><button class="btn btn-sm btn-outline">Check status with PhonePe</button></form>
          <a class="btn btn-sm btn-outline" href={`/staff/payment-links/new?ref=${encodeURIComponent(l.booking_ref)}`}>New link for this booking</a>
          {payable(l) && <form method="post" action={`/staff/payment-links/${l.id}/cancel`} data-confirm="Cancel this payment link? The guest will no longer be able to pay with it."><button class="btn btn-sm btn-outline btn-danger">Cancel link</button></form>}
        </div>
      </section>
      <section class="card stack">
        <h2>Collected online for {l.booking_ref}: {money(total?.total ?? 0)}</h2>
        <p class="small muted">{total?.n ?? 0} confirmed live PhonePe payment{total?.n === 1 ? '' : 's'} across all links for this booking. Payments at the resort are not included.</p>
        {(total?.test_n ?? 0) > 0 && <p class="small">Test Mode payments (not real money, not counted): {total!.test_n} · {money(total!.test_total)}</p>}
        {siblings.length > 0 && (
          <Table head={['Other links', 'Amount', 'Status', 'Created']}>
            {siblings.map((s) => <tr><td><a href={`/staff/payment-links/${s.id}`}>Link #{s.id}</a></td><td>{money(s.amount)}</td><td><StatusPill s={effectiveStatus(s)} /></td><td class="small">{fmtDateTime(s.created_at)}</td></tr>)}
          </Table>
        )}
      </section>
      {receipts.length > 0 && (
        <section class="card stack"><h2>Confirmed payments</h2>
          <Table head={['Paid at', 'Amount', 'PhonePe transaction', 'Mode']}>
            {receipts.map((r) => <tr><td class="small">{fmtDateTime(r.paid_at)}</td><td>{money(r.amount)}</td><td class="small">{r.transaction_id ?? '—'}</td><td class="small">{r.payment_mode ?? '—'}</td></tr>)}
          </Table>
          {receipts.length > 1 && <p class="flash flash-err">This link was paid more than once. Check with the guest and arrange a refund in PhonePe if needed.</p>}
        </section>
      )}
      {attempts.length > 0 && (
        <section class="card stack"><h2>Payment attempts</h2>
          <Table head={['Started', 'PhonePe order', 'State', 'Transaction', 'PhonePe error', 'Last checked']}>
            {attempts.map((a) => <tr><td class="small">{fmtDateTime(a.created_at)}</td><td class="small">{a.merchant_order_id}</td><td>{a.state === 'MISMATCH' ? <strong class="error">Amount mismatch — check in PhonePe</strong> : a.state}</td><td class="small">{a.transaction_id ?? '—'}</td><td class="small">{a.error_code ?? '—'}</td><td class="small">{a.last_checked_at ? fmtDateTime(a.last_checked_at) : '—'}</td></tr>)}
          </Table>
        </section>
      )}
    </div>
  ))
})

paymentLinkRoutes.post('/staff/payment-links/:id/check', requirePerm('manage_bookings'), async (c) => {
  const l = await staffLink(c, int(c.req.param('id')))
  if (!l) return c.notFound()
  if (!phonepeConfigured(c.env)) return redirectMsg(c, `/staff/payment-links/${l.id}`, { err: 'PhonePe is not connected yet.' })
  await reconcileLink(c.env, l.id)
  const w = servedFrom(c)
  return redirectMsg(c, `/staff/payment-links/${l.id}`, { ok: `Status checked with PhonePe (from Cloudflare location ${w.colo}; you are in ${w.country}).` })
})

paymentLinkRoutes.post('/staff/payment-links/:id/cancel', requirePerm('manage_bookings'), async (c) => {
  const l = await staffLink(c, int(c.req.param('id')))
  if (!l) return c.notFound()
  // A payment that is still being processed must finish first.
  if (phonepeConfigured(c.env)) await reconcileLink(c.env, l.id)
  const res = await c.env.DB.prepare("UPDATE payment_links SET status = 'cancelled', cancelled_by = ?, updated_at = ? WHERE id = ? AND status IN ('pending','failed') AND NOT EXISTS (SELECT 1 FROM payment_link_attempts a WHERE a.link_id = payment_links.id AND a.state = 'PENDING' AND a.order_expires_at > ?)")
    .bind(c.get('user')!.id, nowIso(), l.id, nowIso()).run()
  if (!res.meta.changes) return redirectMsg(c, `/staff/payment-links/${l.id}`, { err: 'This link cannot be cancelled now: it is paid, already closed, or the guest is in the middle of paying. Try again in 15 minutes.' })
  await logActivity(c.env, c.get('user')!.id, 'payment_link.cancelled', 'payment_link', l.id, { booking_ref: l.booking_ref })
  return redirectMsg(c, `/staff/payment-links/${l.id}`, { ok: 'Payment link cancelled.' })
})

// ---------- Guest ----------
function noStore(c: Context<AppEnv>) {
  c.header('Cache-Control', 'private, no-store')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Robots-Tag', 'noindex, nofollow')
}
const linkByToken = (c: Context<AppEnv>) => {
  const token = c.req.param('token') ?? ''
  return /^[A-Za-z0-9_-]{20,64}$/.test(token) ? first<PaymentLink>(c.env, 'SELECT * FROM payment_links WHERE token = ?', token) : Promise.resolve(null)
}

interface PayStay { property_id: number | null; resort: string; location: string; check_in: string; check_out: string; rooms: string }

/** The stay a payment link is for: from the booking record, or from the confirmation request. */
async function stayForLink(env: AppEnv['Bindings'], l: PaymentLink): Promise<PayStay | null> {
  if (l.booking_id) {
    const b = await first<{ property_id: number; name: string; destination: string; address: string | null; check_in: string; check_out: string; rooms: number; room_name: string | null }>(env,
      `SELECT b.property_id, p.name, p.destination, p.address, b.check_in, b.check_out, b.rooms_count AS rooms, (SELECT name FROM rooms WHERE id = b.room_id) AS room_name
       FROM bookings b JOIN properties p ON p.id = b.property_id WHERE b.id = ?`, l.booking_id)
    if (b) return { property_id: b.property_id, resort: b.name, location: b.address || b.destination, check_in: b.check_in, check_out: b.check_out, rooms: b.room_name ? `${b.rooms} × ${b.room_name}` : '' }
  }
  if (l.confirmation_request_id) {
    const r = await first<{ details: string; property_id: number | null }>(env,
      'SELECT r.details, o.property_id FROM quotation_confirmation_requests r LEFT JOIN quotation_options o ON o.id = r.option_id WHERE r.id = ?', l.confirmation_request_id)
    const d = parseJson<{ resort_name?: string; location?: string; check_in?: string; check_out?: string; rooms?: string }>(r?.details, {})
    if (r && d.resort_name) return { property_id: r.property_id, resort: d.resort_name, location: d.location ?? '', check_in: d.check_in ?? '', check_out: d.check_out ?? '', rooms: d.rooms ?? '' }
  }
  return null
}

paymentLinkRoutes.get('/pay/:token', async (c) => {
  noStore(c)
  const l = await linkByToken(c)
  if (!l) return page(c, { title: 'Payment link', noindex: true, hideJourneyBanner: true }, <div class="wrap section narrow"><h1>Payment link not found</h1><p>Please check the link, or contact Go Sanchari for a new one.</p></div>, 404)
  const settings = await getSettings(c.env)
  const st = effectiveStatus(l)
  const open = await first<Attempt>(c.env, "SELECT * FROM payment_link_attempts WHERE link_id = ? AND state IN ('CREATED','PENDING') ORDER BY id DESC LIMIT 1", l.id)
  const checking = !!open && st !== 'paid' && c.req.query('checking') === '1'
  // Final checkout: the guest is paying for this stay, so they see the resort's real name (only this resort;
  // anything else on the page stays masked, see lib/privacy.ts).
  const stay = await stayForLink(c.env, l)
  if (stay) revealProperties(c, [stay.property_id])
  return page(c, { title: 'Pay Go Sanchari', noindex: true, hideJourneyBanner: true, head: checking ? <meta http-equiv="refresh" content="6" /> : undefined }, (
    <div class="wrap section paylink-page">
      <section class="card stack paylink-card">
        <p class="eyebrow">{settings.business.name} · secure payment</p>
        {isTest(l) && <div class="flash"><strong>TEST PAYMENT</strong> — PhonePe Test Mode. No real money is charged.</div>}
        <h1>{money(l.amount)}</h1>
        <p>For booking <strong>{l.booking_ref}</strong> · {l.guest_name}</p>
        {stay && (
          <div class="paylink-stay">
            <p class="eyebrow">Your stay</p>
            <p class="paylink-resort"><strong>{stay.resort}</strong></p>
            {stay.location && <p class="small">📍 {stay.location}</p>}
            {stay.check_in && <p class="small">{fmtDate(stay.check_in)} → {fmtDate(stay.check_out)}{stay.rooms ? ` · ${stay.rooms}` : ''}</p>}
          </div>
        )}
        {l.note && <p class="muted">{l.note}</p>}
        {st === 'paid' && <div class="flash flash-ok"><strong>Payment received. Thank you!</strong>{l.phonepe_transaction_id ? ` PhonePe transaction ${l.phonepe_transaction_id}.` : ''} Our team has been notified.</div>}
        {checking && <div class="flash">We are confirming your payment with PhonePe. This page refreshes automatically; please don't pay again.</div>}
        {st === 'failed' && !checking && <div class="flash flash-err">The last payment attempt did not go through. You can try again.</div>}
        {st === 'expired' && <div class="flash flash-err">This payment link has expired. Please contact Go Sanchari for a new link.</div>}
        {st === 'cancelled' && <div class="flash flash-err">This payment link is no longer active. Please contact Go Sanchari.</div>}
        {payable(l) && !checking && (
          phonepeConfigured(c.env) && sameMode(c.env, l)
            ? <form method="post" action={`/pay/${l.token}`}><button class="btn btn-lg">Pay {money(l.amount)} with PhonePe</button></form>
            : <p class="muted">Online payment is not available yet. Please contact Go Sanchari.</p>
        )}
        {payable(l) && <p class="small muted">Valid until {fmtDateTime(l.expires_at)}. You will be taken to PhonePe to pay by UPI, card or net banking.</p>}
        <p class="small muted">Questions? WhatsApp {settings.business.whatsapp || settings.business.phone}.</p>
      </section>
    </div>
  ))
})

paymentLinkRoutes.post('/pay/:token', async (c) => {
  noStore(c)
  const l = await linkByToken(c)
  if (!l) return c.notFound()
  if (!(await rateLimit(c.env, `pay-ip:${clientIp(c)}`, 30, 3600)) || !(await rateLimit(c.env, `pay-link:${l.id}`, 15, 3600))) return redirectMsg(c, `/pay/${l.token}`, { err: 'Too many attempts. Please wait a few minutes and try again.' })
  const r = await startPayment(c.env, l)
  if ('redirect' in r) return c.redirect(r.redirect, 303)
  if ('paid' in r) return c.redirect(`/pay/${l.token}`, 303)
  return redirectMsg(c, `/pay/${l.token}`, { err: r.err })
})

/** PhonePe sends the guest back here. Nothing in the URL is trusted: the server asks PhonePe. */
paymentLinkRoutes.get('/pay/:token/return', async (c) => {
  noStore(c)
  const l = await linkByToken(c)
  if (!l) return c.notFound()
  await reconcileLink(c.env, l.id)
  const open = await first(c.env, "SELECT 1 FROM payment_link_attempts WHERE link_id = ? AND state IN ('CREATED','PENDING')", l.id)
  return c.redirect(`/pay/${l.token}${open ? '?checking=1' : ''}`, 303)
})

// ---------- PhonePe webhook ----------
paymentLinkRoutes.post('/webhooks/phonepe', async (c) => {
  if (!(await webhookAuthorised(c.env, c.req.header('authorization')))) return c.json({ error: 'unauthorised' }, 401)
  const body = await c.req.json().catch(() => null) as any
  const p = body?.payload ?? {}
  const merchantOrderId = typeof p.merchantOrderId === 'string' ? p.merchantOrderId : typeof p.originalMerchantOrderId === 'string' ? p.originalMerchantOrderId : ''
  const attempt = merchantOrderId ? await first<Attempt>(c.env, 'SELECT * FROM payment_link_attempts WHERE merchant_order_id = ?', merchantOrderId) : null
  if (!attempt) return c.json({ ok: true, ignored: true })
  try {
    // The webhook only says "look again": the Order Status API decides.
    await reconcileAttempt(c.env, attempt)
  } catch (e) {
    if (e instanceof PhonePeError) return c.json({ error: 'status check failed, retry' }, 503)
    throw e
  }
  return c.json({ ok: true })
})

// ---------- Admin: collections dashboard ----------
interface Filters { mode: string; status: string; staff: number; from: string; to: string; q: string }
function filters(c: Context<AppEnv>): Filters {
  // Live and test are never mixed unless asked for: the default is the mode PhonePe is in now.
  const mode = ['production', 'sandbox', 'all'].includes(c.req.query('mode') ?? '') ? c.req.query('mode')! : phonepeEnv(c.env)
  const status = ['all', 'pending', 'failed', 'paid', 'expired', 'cancelled'].includes(c.req.query('status') ?? '') ? c.req.query('status')! : 'all'
  const from = c.req.query('from') ?? '', to = c.req.query('to') ?? ''
  return { mode, status, staff: int(c.req.query('staff')), from: isDate(from) ? from : '', to: isDate(to) ? to : '', q: str(c.req.query('q'), 60) }
}
const EFFECTIVE = "CASE WHEN l.status IN ('pending','failed') AND l.expires_at <= ? THEN 'expired' ELSE l.status END"
function where(f: Filters, now: string) {
  const w: string[] = [], b: (string | number)[] = []
  if (f.mode !== 'all') { w.push('l.mode = ?'); b.push(f.mode) }
  if (f.status !== 'all') { w.push(`${EFFECTIVE} = ?`); b.push(now, f.status) }
  if (f.staff) { w.push('l.created_by = ?'); b.push(f.staff) }
  // Dates are India time: a day runs from 18:30 UTC the day before.
  if (f.from) { w.push('l.created_at >= ?'); b.push(new Date(`${f.from}T00:00:00+05:30`).toISOString()) }
  if (f.to) { w.push('l.created_at < ?'); b.push(new Date(new Date(`${f.to}T00:00:00+05:30`).getTime() + 86_400_000).toISOString()) }
  if (f.q) { w.push('(l.booking_ref LIKE ? OR l.guest_name LIKE ? OR l.guest_phone LIKE ? OR l.phonepe_transaction_id LIKE ?)'); b.push(...Array(4).fill(`%${f.q}%`)) }
  return { sql: w.length ? `WHERE ${w.join(' AND ')}` : '', binds: b }
}
const qs = (f: Filters) => new URLSearchParams(Object.entries({ mode: f.mode, status: f.status, staff: f.staff ? String(f.staff) : '', from: f.from, to: f.to, q: f.q }).filter(([, v]) => v)).toString()

paymentLinkRoutes.get('/admin/payment-links', requirePerm('manage_payments'), async (c) => {
  // Catch payments whose webhook was missed (best effort; never blocks the page).
  await Promise.race([reconcileStale(c.env, 10).catch(() => 0), new Promise((r) => setTimeout(r, 8000))])
  await expireLinks(c.env)
  const f = filters(c), now = nowIso(), pg = pageNum(c)
  const { sql, binds } = where(f, now)
  const [rows, sums, byRef, staff, flags, perms] = await Promise.all([
    all<PaymentLink & { staff_name: string | null; eff: LinkStatus }>(c.env, `SELECT l.*, u.name AS staff_name, ${EFFECTIVE} AS eff FROM payment_links l LEFT JOIN users u ON u.id = l.created_by ${sql} ORDER BY l.id DESC LIMIT 51 OFFSET ?`, now, ...binds, (pg - 1) * 50),
    first<{ n: number; paid: number; collected: number; pending: number; failed: number }>(c.env,
      `SELECT COUNT(*) AS n, SUM(CASE WHEN l.status = 'paid' THEN 1 ELSE 0 END) AS paid, COALESCE(SUM(CASE WHEN l.status = 'paid' THEN l.paid_amount ELSE 0 END), 0) AS collected,
         SUM(CASE WHEN ${EFFECTIVE} = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN ${EFFECTIVE} = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM payment_links l ${sql}`, now, now, ...binds),
    all<{ booking_ref: string; links: number; paid_links: number; collected: number; guest: string }>(c.env,
      `SELECT l.booking_ref, COUNT(*) AS links, SUM(CASE WHEN l.status = 'paid' THEN 1 ELSE 0 END) AS paid_links,
         COALESCE(SUM(CASE WHEN l.status = 'paid' THEN l.paid_amount ELSE 0 END), 0) AS collected, MAX(l.guest_name) AS guest
       FROM payment_links l ${sql} GROUP BY l.booking_ref COLLATE NOCASE ORDER BY collected DESC, l.booking_ref LIMIT 50`, ...binds),
    all<{ id: number; name: string }>(c.env, "SELECT DISTINCT u.id, u.name FROM users u JOIN payment_links l ON l.created_by = u.id ORDER BY u.name"),
    all<{ link_id: number; reason: string }>(c.env,
      `SELECT link_id, 'Amount mismatch' AS reason FROM payment_link_attempts WHERE state = 'MISMATCH'
       UNION ALL SELECT link_id, 'Paid more than once' AS reason FROM payment_link_receipts GROUP BY link_id HAVING COUNT(*) > 1`),
    permissionsFor(c.env, c.get('user')!.role),
  ])
  const q = qs(f)
  return page(c, { title: 'Payment collections', area: 'admin', active: 'payment-collections' }, (
    <div class="stack-lg">
      <div class="row-between">
        <h1>Payment collections</h1>
        {perms.export_data && <a class="btn btn-sm btn-outline" href={`/admin/payment-links/export?${q}`}>Export to Excel (CSV)</a>}
      </div>
      {!phonepeConfigured(c.env) ? <NotSetUp /> : <p class="small muted">PhonePe: {phonepeEnv(c.env) === 'production' ? 'live' : 'TEST MODE (sandbox) — no real money'}{webhookConfigured(c.env) ? '' : ' · webhook not set up: statuses update when guests return or when checked'}.</p>}
      {flags.length > 0 && <div class="flash flash-err">Needs attention: {flags.map((x) => <a href={`/staff/payment-links/${x.link_id}`}>link #{x.link_id} ({x.reason})</a>).reduce((a: unknown[], el, i) => (i ? [...a, ', ', el] : [el]), [])}.</div>}
      <form method="get" class="row filters-inline wrap-row">
        <Select name="mode" value={f.mode} options={[['production', 'Live payments'], ['sandbox', 'Test Mode payments'], ['all', 'Live and test']]} />
        <Select name="status" value={f.status} options={[['all', 'Any status'], ['pending', 'Pending'], ['paid', 'Paid'], ['failed', 'Failed'], ['expired', 'Expired'], ['cancelled', 'Cancelled']]} />
        <Select name="staff" value={f.staff || ''} options={[['', 'Any staff'], ...staff.map((s) => [s.id, s.name] as [number, string])]} />
        <label class="small">Created from <input type="date" name="from" value={f.from} /></label>
        <label class="small">to <input type="date" name="to" value={f.to} /></label>
        <input name="q" value={f.q} placeholder="Booking, guest, phone or transaction" />
        <button class="btn btn-sm">Filter</button>
        {q && <a class="btn btn-sm btn-outline" href="/admin/payment-links">Clear</a>}
      </form>
      <div class="stats">
        <Stat label="Links" value={sums?.n ?? 0} />
        <Stat label={f.mode === 'production' ? 'Collected (live)' : f.mode === 'sandbox' ? 'Test payments (not real)' : 'Live + test'} value={money(sums?.collected ?? 0)} hint={`${sums?.paid ?? 0} paid`} />
        <Stat label="Pending" value={sums?.pending ?? 0} />
        <Stat label="Failed" value={sums?.failed ?? 0} />
      </div>
      <Table head={['Created', 'Staff', 'Booking', 'Guest', 'Amount', 'Status', 'Paid', 'PhonePe transaction', '']}>
        {rows.slice(0, 50).map((l) => (
          <tr>
            <td class="small nowrap">{fmtDateTime(l.created_at)}</td>
            <td>{l.staff_name ?? '—'}</td>
            <td>{l.booking_ref} <TestTag l={l} /></td>
            <td>{l.guest_name}<div class="muted small">{l.guest_phone ?? ''}</div></td>
            <td>{money(l.amount)}</td>
            <td><StatusPill s={l.eff} /></td>
            <td class="small nowrap">{l.paid_at ? <>{money(l.paid_amount ?? l.amount)}<div class="muted">{fmtDateTime(l.paid_at)}</div></> : '—'}</td>
            <td class="small">{l.phonepe_transaction_id ?? '—'}</td>
            <td><a class="btn btn-sm btn-outline" href={`/staff/payment-links/${l.id}`}>Open</a></td>
          </tr>
        ))}
      </Table>
      {rows.length === 0 && <Empty>No payment links match.</Empty>}
      <Pager page={pg} hasMore={rows.length > 50} base={`/admin/payment-links?${q}`} />
      <section class="card stack">
        <h2>Collected per booking</h2>
        <p class="small muted">Confirmed PhonePe payments for the links above, per booking reference. Payments made at the resort are not included.</p>
        <Table head={['Booking', 'Guest', 'Links', 'Paid links', 'Collected online']}>
          {byRef.map((r) => <tr><td>{r.booking_ref}</td><td>{r.guest}</td><td>{r.links}</td><td>{r.paid_links}</td><td><strong>{money(r.collected)}</strong></td></tr>)}
        </Table>
      </section>
    </div>
  ))
})

paymentLinkRoutes.get('/admin/payment-links/export', requirePerm('manage_payments', 'export_data'), async (c) => {
  const f = filters(c), now = nowIso()
  const { sql, binds } = where(f, now)
  const rows = await all<Record<string, unknown>>(c.env,
    `SELECT l.id AS link_id, CASE WHEN l.mode = 'production' THEN 'live' ELSE 'TEST' END AS mode, l.created_at, u.name AS staff, l.booking_ref, l.guest_name, l.guest_phone, l.amount, ${EFFECTIVE} AS status,
       l.paid_amount, l.paid_at, l.phonepe_transaction_id, l.payment_mode, l.expires_at, l.note
     FROM payment_links l LEFT JOIN users u ON u.id = l.created_by ${sql} ORDER BY l.id`, now, ...binds)
  await logActivity(c.env, c.get('user')!.id, 'export.payment_links', 'payment_link', null, { rows: rows.length })
  return new Response('﻿' + toCsv(rows), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="payment-collections-${todayIST()}.csv"` } })
})

// ---------- Admin: read-only PhonePe status diagnostic ----------
paymentLinkRoutes.get('/admin/payment-links/diagnose', requirePerm('manage_payments'), async (c) => {
  if (c.get('user')!.role !== 'admin') return c.text('Admin only.', 403)
  const recent = await all<Attempt & { booking_ref: string }>(c.env,
    'SELECT a.*, l.booking_ref FROM payment_link_attempts a JOIN payment_links l ON l.id = a.link_id WHERE a.mode = ? ORDER BY a.id DESC LIMIT 10', phonepeEnv(c.env))
  const pick = str(c.req.query('order'), 64)
  const attempt = pick ? recent.find((a) => a.merchant_order_id === pick) ?? await first<Attempt>(c.env, 'SELECT * FROM payment_link_attempts WHERE merchant_order_id = ?', pick) : null
  let result: Awaited<ReturnType<typeof diagnoseOrderStatus>> | null = null
  let err = ''
  if (attempt) {
    if (!phonepeConfigured(c.env)) err = 'PhonePe is not connected.'
    else if (!(await rateLimit(c.env, `paylink-diagnose:${c.get('user')!.id}`, 10, 3600))) err = 'Too many diagnostics in the last hour.'
    else {
      result = await diagnoseOrderStatus(c.env, attempt.merchant_order_id, attempt.phonepe_order_id)
      await logActivity(c.env, c.get('user')!.id, 'payment_link.diagnose', 'payment_link', attempt.link_id, { merchantOrderId: attempt.merchant_order_id, results: result.probes.map((p) => [p.label.slice(0, 2), p.status]) })
    }
  } else if (pick) err = 'Order not found.'
  const here = servedFrom(c)
  console.log('PhonePe diagnostic location', JSON.stringify(here))
  return page(c, { title: 'PhonePe diagnostic', area: 'admin', active: 'payment-collections' }, (
    <div class="stack-lg">
      <p><a href="/admin/payment-links">← Payment collections</a></p>
      <h1>PhonePe status diagnostic</h1>
      <p class="small muted">Asks PhonePe for one order's status in a few request formats and shows which PhonePe accepts. Read-only: it cannot create, change or refund a payment. Mode: <strong>{phonepeEnv(c.env) === 'production' ? 'live' : 'Test Mode (sandbox)'}</strong>.</p>
      {err && <div class="flash flash-err">{err}</div>}
      <form method="get" class="card stack">
        <Field label="PhonePe order to check"><Select name="order" value={attempt?.merchant_order_id ?? recent[0]?.merchant_order_id ?? ''} options={recent.map((a) => [a.merchant_order_id, `${a.merchant_order_id} · ${a.booking_ref} · ${a.state} · ${fmtDateTime(a.created_at)}`] as [string, string])} /></Field>
        <div><button class="btn">Run diagnostic</button></div>
      </form>
      {result && (
        <section class="card stack">
          <p>This check ran in Cloudflare location <strong>{here.colo}</strong> (your country: <strong>{here.country}</strong>). PhonePe sees our requests coming from that location; codes like BOM, DEL, MAA, BLR, HYD, CCU are in India.</p>
          <p>Sign-in: <strong>{result.signIn}</strong></p>
          <Table head={['Request', 'HTTP status', 'PhonePe response (first 300 characters)']}>
            {result.probes.map((p) => <tr><td class="small">{p.label}<div class="muted">{p.path}</div></td><td><strong>{p.status ?? '—'}</strong></td><td class="small" style="word-break:break-all">{p.body || '(empty)'}</td></tr>)}
          </Table>
          <p class="small muted">Send a screenshot of this table to the developer. 200 = accepted.</p>
        </section>
      )}
    </div>
  ))
})

