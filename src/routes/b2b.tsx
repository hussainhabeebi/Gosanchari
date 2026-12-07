// B2B partner portal (/b2b): travel agents log in, and while their monthly subscription is paid
// they browse the properties an admin has given them, with the price tier the admin chose.

import { Hono } from 'hono'
import type { Child } from 'hono/jsx'
import type { AppEnv } from '../env'
import { page } from '../views/layout'
import { Empty, Field, Turnstile } from '../views/components'
import { hashPassword, rateLimit, verifyPassword } from '../lib/auth'
import { all, first, inBackground, insertId, logActivity, run } from '../lib/db'
import { mediaUrl, sendEmail, verifyTurnstile } from '../lib/integrations'
import { getSettings } from '../lib/settings'
import { COVER_PHOTO_SQL, contact as readContact, policies as readPolicies, POLICY_FIELDS, stayTypeLabel, CONTACT_FIELDS } from '../lib/catalog'
import { fmtDate, int, money, normalizePhone, parseJson, randomToken, sha256Hex, str, todayIST } from '../lib/util'
import {
  ACCESS_LABELS, accessState, allowedPropertyIds, B2B_MONTHLY_FEE, canSeeProperty, createB2bSession, currentAgent, destroyB2bSession,
  PAYMENT_METHODS, RATE_TIER_LABELS, requireAgent, roomRatesFor, seasonRatesFor, type B2bAgent, type RoomRateRow, type SeasonRateRow,
} from '../lib/b2b'
import { clientIp, form, redirectMsg, safeNext } from './helpers'

export const b2bRoutes = new Hono<AppEnv>()

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const priceOr = (n: number | null | undefined) => (n == null ? 'On request' : money(n))

const B2bNav = ({ agent, active }: { agent: B2bAgent; active: 'properties' | 'account' }) => (
  <div class="row-between wrap-row b2b-nav">
    <div>
      <span class="eyebrow">B2B partner portal</span>
      <h1 style="margin:0">{agent.company_name}</h1>
    </div>
    <nav class="tabs">
      <a href="/b2b" class={active === 'properties' ? 'active' : ''}>Properties</a>
      <a href="/b2b/account" class={active === 'account' ? 'active' : ''}>Account &amp; subscription</a>
      <form method="post" action="/b2b/logout" class="inline"><button class="linklike">Log out</button></form>
    </nav>
  </div>
)

const shell = (agent: B2bAgent, active: 'properties' | 'account', body: Child) => (
  <div class="wrap section stack">
    <B2bNav agent={agent} active={active} />
    {body}
  </div>
)

/** Shown instead of properties while the partner is pending, unpaid or expired. */
async function SubscriptionNotice({ agent, env }: { agent: B2bAgent; env: AppEnv['Bindings'] }) {
  const s = await getSettings(env)
  const state = accessState(agent)
  return (
    <div class="card stack">
      <h2>{ACCESS_LABELS[state]}</h2>
      {state === 'pending' && <p>Thanks for signing up. Our team will check your details and switch on your account. We'll contact you on {agent.phone || agent.email}.</p>}
      {(state === 'unpaid' || state === 'expired') && (
        <>
          <p>
            Property access costs <strong>{money(agent.monthly_fee)} per month</strong>.
            {state === 'expired' && <> Your subscription ended on <strong>{fmtDate(agent.paid_until)}</strong>.</>}
          </p>
          <p>Pay by UPI or bank transfer to {s.business.legal_name || s.business.name}, then send the payment reference on WhatsApp to <a href={`https://wa.me/${s.business.whatsapp.replace(/\D/g, '')}`} target="_blank" rel="noopener">{s.business.whatsapp}</a> or email <a href={`mailto:${s.business.email}`}>{s.business.email}</a>. Access opens as soon as our team records the payment.</p>
        </>
      )}
      {state === 'suspended' && <p>Your account has been suspended. Please contact us on {s.business.whatsapp}.</p>}
    </div>
  )
}

// ---- Login / sign-up ----

b2bRoutes.get('/b2b/login', async (c) => {
  if (await currentAgent(c)) return c.redirect(safeNext(c.req.query('next'), '/b2b'))
  const next = safeNext(c.req.query('next'), '')
  return page(c, { title: 'B2B partner login', noindex: true }, (
    <div class="wrap narrow section">
      <form method="post" action="/b2b/login" class="card auth-card stack">
        <h1>B2B partner login</h1>
        <p class="muted small">For travel agents with a Go Sanchari partner subscription ({money(B2B_MONTHLY_FEE)}/month).</p>
        <Field label="Email"><input type="email" name="email" required autocomplete="email" /></Field>
        <Field label="Password"><input type="password" name="password" required autocomplete="current-password" /></Field>
        <input type="hidden" name="next" value={next} />
        <Turnstile siteKey={c.env.TURNSTILE_SITE_KEY} />
        <button class="btn btn-lg">Log in</button>
        <div class="row-between small"><a href="/b2b/forgot">Forgot password?</a><a href="/b2b/register">Become a partner</a></div>
      </form>
    </div>
  ))
})

b2bRoutes.post('/b2b/login', async (c) => {
  const f = await form(c)
  const next = safeNext(f.next, '/b2b')
  const back = `/b2b/login?next=${encodeURIComponent(next)}`
  if (!(await verifyTurnstile(c.env, f['cf-turnstile-response'], clientIp(c)))) return redirectMsg(c, back, { err: 'Please complete the bot check.' })
  const email = str(f.email, 120).toLowerCase()
  if (!(await rateLimit(c.env, `b2bpw:${email}`, 10, 900))) return redirectMsg(c, back, { err: 'Too many attempts. Try again in 15 minutes.' })
  const a = await first<{ id: number; status: string; password_hash: string | null }>(c.env, 'SELECT id, status, password_hash FROM b2b_agents WHERE email = ?', email)
  if (!a || !(await verifyPassword(f.password ?? '', a.password_hash))) return redirectMsg(c, back, { err: 'Email or password is incorrect.' })
  if (a.status === 'suspended') return redirectMsg(c, back, { err: 'This partner account is suspended. Please contact us.' })
  await createB2bSession(c, a.id)
  await run(c.env, 'UPDATE b2b_agents SET last_login_at = ? WHERE id = ?', new Date().toISOString(), a.id)
  inBackground(c, logActivity(c.env, null, 'b2b.login', 'b2b_agent', a.id))
  return c.redirect(next, 303)
})

b2bRoutes.post('/b2b/logout', async (c) => {
  await destroyB2bSession(c)
  return c.redirect('/b2b/login', 303)
})

b2bRoutes.get('/b2b/register', (c) =>
  page(c, { title: 'Become a B2B partner', noindex: true }, (
    <div class="wrap narrow section">
      <form method="post" action="/b2b/register" class="card auth-card stack">
        <h1>Become a B2B partner</h1>
        <p class="muted small">Get access to our Kerala property collection with partner rates for {money(B2B_MONTHLY_FEE)} per month. Our team approves each account.</p>
        <Field label="Company / agency name"><input name="company_name" required maxlength={120} autocomplete="organization" /></Field>
        <Field label="Your name"><input name="contact_name" required maxlength={80} autocomplete="name" /></Field>
        <Field label="Email (you log in with this)"><input type="email" name="email" required maxlength={120} autocomplete="email" /></Field>
        <Field label="Mobile / WhatsApp"><input name="phone" required inputmode="tel" autocomplete="tel" /></Field>
        <Field label="City"><input name="city" maxlength={80} /></Field>
        <Field label="GSTIN (optional)"><input name="gstin" maxlength={20} /></Field>
        <Field label="Password" hint="At least 8 characters."><input type="password" name="password" minlength={8} maxlength={128} required autocomplete="new-password" /></Field>
        <Turnstile siteKey={c.env.TURNSTILE_SITE_KEY} />
        <button class="btn btn-lg">Request partner access</button>
        <p class="small muted">Already a partner? <a href="/b2b/login">Log in</a></p>
      </form>
    </div>
  )),
)

b2bRoutes.post('/b2b/register', async (c) => {
  const f = await form(c)
  if (!(await verifyTurnstile(c.env, f['cf-turnstile-response'], clientIp(c)))) return redirectMsg(c, '/b2b/register', { err: 'Please complete the bot check.' })
  if (!(await rateLimit(c.env, `b2breg:${clientIp(c)}`, 5, 3600))) return redirectMsg(c, '/b2b/register', { err: 'Too many sign-ups from this network. Try again later.' })
  const company = str(f.company_name, 120), name = str(f.contact_name, 80), email = str(f.email, 120).toLowerCase(), phone = normalizePhone(f.phone)
  const password = f.password ?? ''
  if (!company || !name || !EMAIL_RE.test(email) || !phone) return redirectMsg(c, '/b2b/register', { err: 'Enter your company, name, a valid email and mobile number.' })
  if (password.length < 8 || password.length > 128) return redirectMsg(c, '/b2b/register', { err: 'Use a password of 8–128 characters.' })
  if (await first(c.env, 'SELECT 1 FROM b2b_agents WHERE email = ?', email)) return redirectMsg(c, '/b2b/login', { err: 'A partner account with this email exists. Please log in.' })
  const id = await insertId(c.env,
    "INSERT INTO b2b_agents (company_name, contact_name, email, phone, city, gstin, password_hash, status, monthly_fee) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
    company, name, email, phone, str(f.city, 80), str(f.gstin, 20).toUpperCase(), await hashPassword(password), B2B_MONTHLY_FEE)
  inBackground(c, logActivity(c.env, null, 'b2b.signup', 'b2b_agent', id, { company, email }))
  await createB2bSession(c, id)
  return redirectMsg(c, '/b2b', { ok: 'Thanks! Your partner request has been sent. We will switch on your access after approval and payment.' })
})

// ---- Forgot / reset password ----

b2bRoutes.get('/b2b/forgot', (c) =>
  page(c, { title: 'Partner password reset', noindex: true }, (
    <div class="wrap narrow section">
      <form method="post" action="/b2b/forgot" class="card auth-card stack">
        <h1>Reset your partner password</h1>
        <Field label="Email"><input type="email" name="email" required /></Field>
        <Turnstile siteKey={c.env.TURNSTILE_SITE_KEY} />
        <button class="btn">Send reset link</button>
      </form>
    </div>
  )),
)

b2bRoutes.post('/b2b/forgot', async (c) => {
  const f = await form(c)
  if (!(await verifyTurnstile(c.env, f['cf-turnstile-response'], clientIp(c)))) return redirectMsg(c, '/b2b/forgot', { err: 'Please complete the bot check.' })
  const email = str(f.email, 120).toLowerCase()
  const a = await first<{ id: number }>(c.env, "SELECT id FROM b2b_agents WHERE email = ? AND status != 'suspended'", email)
  if (a && (await rateLimit(c.env, `b2bforgot:${email}`, 3, 3600))) {
    const token = randomToken(32)
    await c.env.KV.put(`b2breset:${await sha256Hex(token)}`, String(a.id), { expirationTtl: 3600 })
    await sendEmail(c.env, email, 'Reset your Go Sanchari partner password', `<p>Click to set a new password (valid for 1 hour):</p><p><a href="${c.env.SITE_URL}/b2b/reset/${token}">Reset password</a></p><p>If you did not ask for this, you can ignore this email.</p>`)
  }
  return redirectMsg(c, '/b2b/login', { ok: 'If that email has a partner account, a reset link is on its way.' })
})

b2bRoutes.get('/b2b/reset/:token', (c) =>
  page(c, { title: 'Set new password', noindex: true }, (
    <div class="wrap narrow section">
      <form method="post" action={`/b2b/reset/${encodeURIComponent(c.req.param('token'))}`} class="card auth-card stack">
        <h1>Set a new password</h1>
        <Field label="New password"><input type="password" name="password" minlength={8} maxlength={128} required autocomplete="new-password" /></Field>
        <button class="btn">Save password</button>
      </form>
    </div>
  )),
)

b2bRoutes.post('/b2b/reset/:token', async (c) => {
  const key = `b2breset:${await sha256Hex(c.req.param('token'))}`
  const id = await c.env.KV.get(key)
  if (!id) return redirectMsg(c, '/b2b/forgot', { err: 'This link has expired.' })
  const f = await form(c)
  if ((f.password ?? '').length < 8 || f.password.length > 128) return redirectMsg(c, `/b2b/reset/${encodeURIComponent(c.req.param('token'))}`, { err: 'Use 8–128 characters.' })
  await run(c.env, 'UPDATE b2b_agents SET password_hash = ?, session_version = session_version + 1 WHERE id = ?', await hashPassword(f.password), Number(id))
  await c.env.KV.delete(key)
  await logActivity(c.env, null, 'b2b.password_reset', 'b2b_agent', id)
  return redirectMsg(c, '/b2b/login', { ok: 'Password updated. Please log in.' })
})

// ---- Properties ----

interface ListRow { id: number; name: string; destination: string; type: string; stay_type: string | null; star_category: number | null; photo: string | null; from_rate: number | null }

b2bRoutes.get('/b2b', requireAgent, async (c) => {
  const agent = c.get('agent')
  if (accessState(agent) !== 'ok') return page(c, { title: 'B2B partner portal', noindex: true, hideJourneyBanner: true }, shell(agent, 'properties', <SubscriptionNotice agent={agent} env={c.env} />))
  const q = str(c.req.query('q'), 80)
  const dest = str(c.req.query('destination'), 80)
  const allowed = await allowedPropertyIds(c.env, agent)
  const rateCol = agent.rate_tier === 'net' ? 'net_rate' : agent.rate_tier === 'staff' ? 'staff_rate' : 'base_rate'
  const rows = (await all<ListRow>(c.env,
    `SELECT p.id, p.name, p.destination, p.type, p.stay_type, p.star_category, ${COVER_PHOTO_SQL} AS photo,
       (SELECT MIN(r.${rateCol}) FROM rooms r WHERE r.property_id = p.id AND r.active = 1) AS from_rate
     FROM properties p WHERE p.status = 'live'
       AND (? = '' OR p.destination = ?)
       AND (? = '' OR lower(p.name) LIKE ? OR lower(p.destination) LIKE ?)
     ORDER BY p.destination, p.name`,
    dest, dest, q, `%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`)).filter((p) => canSeeProperty(allowed, p.id))
  const dests = [...new Set((await all<{ id: number; destination: string }>(c.env, "SELECT id, destination FROM properties WHERE status = 'live' ORDER BY destination"))
    .filter((p) => canSeeProperty(allowed, p.id)).map((p) => p.destination))]
  const s = await getSettings(c.env)
  return page(c, { title: 'B2B partner portal', noindex: true, hideJourneyBanner: true }, shell(agent, 'properties', (
    <>
      <p class="muted small">Subscription active until <strong>{fmtDate(agent.paid_until)}</strong> · Prices shown: {RATE_TIER_LABELS[agent.rate_tier]}</p>
      <form method="get" action="/b2b" class="row wrap-row">
        <input name="q" value={q} placeholder="Search property or place" aria-label="Search" />
        <select name="destination" aria-label="Destination">
          <option value="">All destinations</option>
          {dests.map((d) => <option value={d} selected={d === dest}>{d}</option>)}
        </select>
        <button class="btn btn-sm">Search</button>
      </form>
      {rows.length === 0 ? <Empty>No properties match. Clear the search or ask us to add more properties to your account.</Empty> : (
        <div class="grid grid-3">
          {rows.map((p) => (
            <a class="card stack" href={`/b2b/property/${p.id}`} style="text-decoration:none;color:inherit">
              <img src={mediaUrl(p.photo, 600, s.images_transform)} alt="" loading="lazy" style="width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:8px" />
              <strong>{p.name}</strong>
              <span class="muted small">{stayTypeLabel(p)} · {p.destination}{p.star_category ? ` · ${p.star_category}★` : ''}</span>
              {agent.rate_tier !== 'none' && <span class="small">From <strong>{priceOr(p.from_rate)}</strong> / night</span>}
            </a>
          ))}
        </div>
      )}
    </>
  )))
})

interface PropRow {
  id: number; name: string; destination: string; type: string; stay_type: string | null; star_category: number | null; address: string | null; map_url: string | null
  description: string; highlights: string; checkin_time: string; checkout_time: string; cancellation_policy: string; house_rules: string; how_to_reach: string | null
  best_time: string | null; policies: string; contact: string; owner_name: string | null; owner_phone: string | null; owner_email: string | null
  rate_meal_plan: string | null; b2b_terms: string; b2b_valid_from: string | null; b2b_valid_to: string | null; status: string
}
interface RoomRow extends RoomRateRow { id: number; name: string; capacity: number; bed_type: string | null; room_view: string | null; units: number; inclusions: string }
interface SeasonRow extends SeasonRateRow { pct_adjust: number | null; name: string; kind: string | null; start_date: string; end_date: string; room_id: number | null }

b2bRoutes.get('/b2b/property/:id', requireAgent, async (c) => {
  const agent = c.get('agent')
  if (accessState(agent) !== 'ok') return c.redirect('/b2b')
  const id = int(c.req.param('id'))
  const allowed = await allowedPropertyIds(c.env, agent)
  const p = await first<PropRow>(c.env,
    `SELECT id, name, destination, type, stay_type, star_category, address, map_url, description, highlights, checkin_time, checkout_time, cancellation_policy, house_rules,
       how_to_reach, best_time, policies, contact, owner_name, owner_phone, owner_email, rate_meal_plan, b2b_terms, b2b_valid_from, b2b_valid_to, status
     FROM properties WHERE id = ? AND status = 'live'`, id)
  if (!p || !canSeeProperty(allowed, p.id)) return c.notFound()
  const [rooms, seasons, photos] = await Promise.all([
    all<RoomRow>(c.env, 'SELECT id, name, capacity, bed_type, room_view, units, inclusions, base_rate, weekend_rate, staff_rate, net_rate, extra_adult_rate, extra_child_rate, net_extra_adult_rate, net_extra_child_rate FROM rooms WHERE property_id = ? AND active = 1 ORDER BY base_rate', p.id),
    all<SeasonRow>(c.env, 'SELECT name, kind, start_date, end_date, room_id, pct_adjust, rate, weekend_rate, staff_rate, staff_weekend_rate, net_rate, net_weekend_rate, supplement, net_supplement FROM season_rates WHERE property_id = ? AND end_date >= ? ORDER BY start_date, name', p.id, todayIST()),
    all<{ r2_key: string; caption: string | null }>(c.env, "SELECT r2_key, caption FROM property_photos WHERE property_id = ? AND media_type = 'image' AND r2_key != '' ORDER BY sort, id LIMIT 12", p.id),
  ])
  const s = await getSettings(c.env)
  const tier = agent.rate_tier
  const roomName = new Map(rooms.map((r) => [r.id, r.name]))
  const pol = readPolicies(p.policies)
  const con = readContact(p.contact)
  const contactRows: [string, string][] = agent.show_contacts
    ? ([['Contact person', con.person ?? p.owner_name ?? ''], ['Phone', con.phone ?? p.owner_phone ?? ''], ['Email', con.email ?? p.owner_email ?? ''],
       ...CONTACT_FIELDS.filter(([k]) => ['phone2', 'phone3', 'email2', 'others'].includes(k)).map(([k, l]) => [l, con[k] ?? ''])] as [string, string][]).filter(([, v]) => v)
    : []
  inBackground(c, logActivity(c.env, null, 'b2b.property_viewed', 'b2b_agent', agent.id, { property_id: p.id }))
  return page(c, { title: p.name, noindex: true, hideJourneyBanner: true }, shell(agent, 'properties', (
    <>
      <p><a href="/b2b">← All properties</a></p>
      <div class="card stack">
        <h2 style="margin:0">{p.name}</h2>
        <p class="muted">{stayTypeLabel(p)} · {p.destination}{p.star_category ? ` · ${p.star_category}★` : ''}</p>
        {p.address && <p>{p.address}{p.map_url && <> · <a href={p.map_url} target="_blank" rel="noopener">Map</a></>}</p>}
        {photos.length > 0 && (
          <div class="grid grid-4">
            {photos.map((ph) => <a href={mediaUrl(ph.r2_key, 1600, s.images_transform)} target="_blank" rel="noopener"><img src={mediaUrl(ph.r2_key, 400, s.images_transform)} alt={ph.caption ?? ''} loading="lazy" style="width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:8px" /></a>)}
          </div>
        )}
        {p.description && <p style="white-space:pre-line">{p.description}</p>}
        {parseJson<string[]>(p.highlights, []).length > 0 && <ul>{parseJson<string[]>(p.highlights, []).map((h) => <li>{h}</li>)}</ul>}
      </div>

      <div class="card stack">
        <h3>Rooms{tier !== 'none' && <span class="muted small"> · {RATE_TIER_LABELS[tier]}, per room per night{p.rate_meal_plan ? `, ${p.rate_meal_plan}` : ''}</span>}</h3>
        {rooms.length === 0 ? <Empty>Room details are on request.</Empty> : (
          <div class="table-wrap"><table class="table">
            <thead><tr><th>Room</th><th>Sleeps</th><th>Rooms</th>{tier !== 'none' && <><th>Weekday</th><th>Weekend</th><th>Extra adult</th><th>Extra child</th></>}</tr></thead>
            <tbody>
              {rooms.map((r) => {
                const rr = roomRatesFor(tier, r)
                return (
                  <tr>
                    <td><strong>{r.name}</strong>{(r.bed_type || r.room_view) && <div class="muted small">{[r.bed_type, r.room_view && `${r.room_view} view`].filter(Boolean).join(' · ')}</div>}{r.inclusions && <div class="small">{r.inclusions}</div>}</td>
                    <td>{r.capacity}</td>
                    <td>{r.units}</td>
                    {rr && <><td>{priceOr(rr.weekday)}</td><td>{rr.weekend == null ? '—' : priceOr(rr.weekend)}</td><td>{priceOr(rr.extraAdult)}</td><td>{priceOr(rr.extraChild)}</td></>}
                  </tr>
                )
              })}
            </tbody>
          </table></div>
        )}
      </div>

      {tier !== 'none' && seasons.length > 0 && (
        <div class="card stack">
          <h3>Seasons &amp; special dates</h3>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>Season</th><th>Dates</th><th>Room</th><th>Weekday</th><th>Weekend</th><th>Supplement</th></tr></thead>
            <tbody>
              {seasons.map((se) => {
                const sr = seasonRatesFor(tier, se)!
                return <tr><td>{se.name}</td><td>{fmtDate(se.start_date)} – {fmtDate(se.end_date)}</td><td>{se.room_id ? roomName.get(se.room_id) ?? '—' : 'All rooms'}</td><td>{sr.weekday == null && se.pct_adjust ? `${se.pct_adjust > 0 ? '+' : ''}${se.pct_adjust}% on room rate` : priceOr(sr.weekday)}</td><td>{sr.weekend == null ? '—' : money(sr.weekend)}</td><td>{sr.supplement ? `+${money(sr.supplement)}` : '—'}</td></tr>
              })}
            </tbody>
          </table></div>
        </div>
      )}

      <div class="card stack">
        <h3>Policies</h3>
        <p>Check-in {p.checkin_time} · Check-out {p.checkout_time}</p>
        {POLICY_FIELDS.filter(([k]) => pol[k]).map(([k, label]) => <p><strong>{label}:</strong> {pol[k]}</p>)}
        {p.cancellation_policy && <p><strong>Cancellation:</strong> {p.cancellation_policy}</p>}
        {p.house_rules && <p><strong>House rules:</strong> {p.house_rules}</p>}
        {p.how_to_reach && <p><strong>How to reach:</strong> {p.how_to_reach}</p>}
        {p.best_time && <p><strong>Best time to visit:</strong> {p.best_time}</p>}
        {tier === 'net' && p.b2b_terms && <p><strong>B2B terms{p.b2b_valid_to ? ` (valid ${fmtDate(p.b2b_valid_from)} – ${fmtDate(p.b2b_valid_to)})` : ''}:</strong> <span style="white-space:pre-line">{p.b2b_terms}</span></p>}
      </div>

      {contactRows.length > 0 && (
        <div class="card stack">
          <h3>Property contacts</h3>
          {contactRows.map(([l, v]) => <p><strong>{l}:</strong> <span style="white-space:pre-line">{v}</span></p>)}
        </div>
      )}
      <p class="muted small">To book, WhatsApp us on <a href={`https://wa.me/${s.business.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`B2B enquiry from ${agent.company_name}: ${p.name}`)}`} target="_blank" rel="noopener">{s.business.whatsapp}</a>. Prices are subject to availability.</p>
    </>
  )))
})

// ---- Account ----

b2bRoutes.get('/b2b/account', requireAgent, async (c) => {
  const agent = c.get('agent')
  const payments = await all<{ amount: number; months: number; period_from: string; period_to: string; method: string; reference: string; paid_on: string }>(c.env,
    'SELECT amount, months, period_from, period_to, method, reference, paid_on FROM b2b_payments WHERE agent_id = ? ORDER BY id DESC LIMIT 24', agent.id)
  const state = accessState(agent)
  return page(c, { title: 'Partner account', noindex: true, hideJourneyBanner: true }, shell(agent, 'account', (
    <>
      {state !== 'ok' && <SubscriptionNotice agent={agent} env={c.env} />}
      <div class="card stack">
        <h2>Subscription</h2>
        <p>Status: <strong>{ACCESS_LABELS[state]}</strong></p>
        <p>Plan: <strong>{money(agent.monthly_fee)} / month</strong></p>
        <p>Paid until: <strong>{fmtDate(agent.paid_until)}</strong></p>
        <p>Price view: {RATE_TIER_LABELS[agent.rate_tier]}</p>
      </div>
      <div class="card stack">
        <h2>Payments</h2>
        {payments.length === 0 ? <Empty>No payments recorded yet.</Empty> : (
          <div class="table-wrap"><table class="table">
            <thead><tr><th>Paid on</th><th>Amount</th><th>Covers</th><th>Method</th><th>Reference</th></tr></thead>
            <tbody>{payments.map((p) => <tr><td>{fmtDate(p.paid_on)}</td><td>{money(p.amount)}</td><td>{fmtDate(p.period_from)} – {fmtDate(p.period_to)} ({p.months} mo)</td><td>{PAYMENT_METHODS[p.method] ?? p.method}</td><td>{p.reference || '—'}</td></tr>)}</tbody>
          </table></div>
        )}
      </div>
      <form method="post" action="/b2b/account/password" class="card stack">
        <h2>Change password</h2>
        <Field label="Current password"><input type="password" name="current" required autocomplete="current-password" /></Field>
        <Field label="New password" hint="At least 8 characters. You stay logged in here; other devices are logged out."><input type="password" name="password" minlength={8} maxlength={128} required autocomplete="new-password" /></Field>
        <div><button class="btn">Change password</button></div>
      </form>
      <div class="card stack">
        <h2>Company details</h2>
        <p>{agent.company_name} · {agent.contact_name}</p>
        <p>{agent.email}{agent.phone && ` · ${agent.phone}`}{agent.city && ` · ${agent.city}`}</p>
        {agent.gstin && <p>GSTIN {agent.gstin}</p>}
        <p class="muted small">To change these details, contact our team.</p>
      </div>
    </>
  )))
})

b2bRoutes.post('/b2b/account/password', requireAgent, async (c) => {
  const agent = c.get('agent')
  const f = await form(c)
  if (!(await rateLimit(c.env, `b2bpwchange:${agent.id}`, 10, 900))) return redirectMsg(c, '/b2b/account', { err: 'Too many attempts. Try again in 15 minutes.' })
  const row = await first<{ password_hash: string | null }>(c.env, 'SELECT password_hash FROM b2b_agents WHERE id = ?', agent.id)
  if (!(await verifyPassword(f.current ?? '', row?.password_hash ?? null))) return redirectMsg(c, '/b2b/account', { err: 'Your current password is not right.' })
  if ((f.password ?? '').length < 8 || f.password.length > 128) return redirectMsg(c, '/b2b/account', { err: 'Use a new password of 8–128 characters.' })
  await run(c.env, 'UPDATE b2b_agents SET password_hash = ?, session_version = session_version + 1 WHERE id = ?', await hashPassword(f.password), agent.id)
  await createB2bSession(c, agent.id)
  await logActivity(c.env, null, 'b2b.password_changed', 'b2b_agent', agent.id)
  return redirectMsg(c, '/b2b/account', { ok: 'Password changed.' })
})
