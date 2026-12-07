// Admin → B2B partners: approve or suspend travel-agent logins, choose which properties and prices
// each partner sees, and record monthly subscription payments (₹2,000/month by default) that extend access.

import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { page } from '../views/layout'
import { Empty, Field, Select, Stat, Table } from '../views/components'
import { hashPassword, requirePerm } from '../lib/auth'
import { all, first, insertId, logActivity, run } from '../lib/db'
import { fmtDate, fmtDateTime, int, isDate, money, normalizePhone, str, todayIST } from '../lib/util'
import {
  ACCESS_LABELS, accessState, AGENT_COLUMNS, B2B_MONTHLY_FEE, endAgentSessions, PAYMENT_METHODS, RATE_TIER_LABELS, subscriptionPeriod,
  type AccessState, type B2bAgent, type B2bStatus, type RateTier,
} from '../lib/b2b'
import { form, redirectMsg, type Form } from './helpers'

export const adminB2bRoutes = new Hono<AppEnv>()
const guard = requirePerm('manage_b2b')
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const STATUSES: B2bStatus[] = ['pending', 'active', 'suspended']
const TIERS = Object.keys(RATE_TIER_LABELS) as RateTier[]
const PILL: Record<AccessState, string> = { ok: 'live', pending: 'pending', suspended: 'disabled', unpaid: 'unpaid', expired: 'expired' }

const AccessPill = ({ a }: { a: Pick<B2bAgent, 'status' | 'paid_until'> }) => {
  const st = accessState(a)
  return <span class={`pill pill-${PILL[st]}`}>{ACCESS_LABELS[st]}</span>
}

async function agentById(env: AppEnv['Bindings'], id: number) {
  return first<B2bAgent>(env, `SELECT ${AGENT_COLUMNS} FROM b2b_agents WHERE id = ?`, id)
}

async function liveProperties(env: AppEnv['Bindings']) {
  return all<{ id: number; name: string; destination: string }>(env, "SELECT id, name, destination FROM properties WHERE status = 'live' ORDER BY destination, name")
}

// ---- List ----

adminB2bRoutes.get('/admin/b2b', guard, async (c) => {
  const filter = str(c.req.query('show'), 20) || 'all'
  const agents = await all<B2bAgent & { property_count: number }>(c.env,
    `SELECT ${AGENT_COLUMNS}, (SELECT COUNT(*) FROM b2b_agent_properties ap WHERE ap.agent_id = b2b_agents.id) AS property_count FROM b2b_agents ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, company_name`)
  const today = todayIST(), soon = todayIST(7)
  const counts = { ok: 0, pending: 0, expired: 0, unpaid: 0, suspended: 0, expiring: 0 }
  let mrr = 0
  for (const a of agents) {
    const st = accessState(a, today)
    counts[st]++
    if (st === 'ok') { mrr += a.monthly_fee; if (a.paid_until! <= soon) counts.expiring++ }
  }
  const month = today.slice(0, 7)
  const collected = (await first<{ n: number }>(c.env, 'SELECT COALESCE(SUM(amount), 0) AS n FROM b2b_payments WHERE substr(paid_on, 1, 7) = ?', month))?.n ?? 0
  const shown = agents.filter((a) => {
    const st = accessState(a, today)
    if (filter === 'expiring') return st === 'ok' && a.paid_until! <= soon
    if (filter === 'lapsed') return st === 'expired' || st === 'unpaid'
    return filter === 'all' || st === filter
  })
  const tabs: [string, string][] = [['all', `All (${agents.length})`], ['pending', `Waiting for approval (${counts.pending})`], ['ok', `Active (${counts.ok})`], ['expiring', `Expiring in 7 days (${counts.expiring})`], ['lapsed', `Unpaid / expired (${counts.expired + counts.unpaid})`], ['suspended', `Suspended (${counts.suspended})`]]
  return page(c, { title: 'B2B partners', area: 'admin', active: 'b2b' }, (
    <div class="stack">
      <div class="row-between wrap-row">
        <div><h1>B2B partners</h1><p class="muted small">Travel agents log in at <a href="/b2b/login" target="_blank">/b2b/login</a>. They see properties only while approved and paid up (default {money(B2B_MONTHLY_FEE)}/month).</p></div>
        <a class="btn" href="/admin/b2b/new">+ Add partner</a>
      </div>
      <div class="grid grid-4">
        <Stat label="Active partners" value={counts.ok} />
        <Stat label="Monthly recurring" value={money(mrr)} hint="Sum of active partners' plans" />
        <Stat label="Collected this month" value={money(collected)} />
        <Stat label="Waiting for approval" value={counts.pending} tone={counts.pending ? 'warn' : ''} href="/admin/b2b?show=pending" />
      </div>
      <nav class="tabs">{tabs.map(([k, l]) => <a href={`/admin/b2b?show=${k}`} class={k === filter ? 'active' : ''}>{l}</a>)}</nav>
      {shown.length === 0 ? <Empty>No partners here.</Empty> : (
        <Table head={['Partner', 'Contact', 'Access', 'Plan', 'Paid until', 'Properties', 'Prices', 'Last login', '']}>
          {shown.map((a) => (
            <tr>
              <td><strong>{a.company_name}</strong>{a.city && <div class="muted small">{a.city}</div>}</td>
              <td>{a.contact_name}<div class="muted small">{a.email}{a.phone && <><br />{a.phone}</>}</div></td>
              <td><AccessPill a={a} /></td>
              <td>{money(a.monthly_fee)}/mo</td>
              <td>{fmtDate(a.paid_until)}</td>
              <td>{a.all_properties ? 'All live' : `${a.property_count} selected`}</td>
              <td class="small">{RATE_TIER_LABELS[a.rate_tier]}</td>
              <td class="small">{a.last_login_at ? fmtDateTime(a.last_login_at) : '—'}</td>
              <td><a class="btn btn-sm btn-outline" href={`/admin/b2b/${a.id}`}>Manage</a></td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  ))
})

// ---- Create / edit form ----

const AgentForm = ({ a, props, selected, isNew }: { a: Partial<B2bAgent>; props: { id: number; name: string; destination: string }[]; selected: Set<number>; isNew: boolean }) => {
  const byDest = new Map<string, typeof props>()
  for (const p of props) byDest.set(p.destination, [...(byDest.get(p.destination) ?? []), p])
  return (
    <form method="post" action={isNew ? '/admin/b2b' : `/admin/b2b/${a.id}`} class="card stack">
      <h2>{isNew ? 'New partner' : 'Partner details & access'}</h2>
      <div class="grid grid-2">
        <Field label="Company / agency name"><input name="company_name" value={a.company_name ?? ''} required maxlength={120} /></Field>
        <Field label="Contact person"><input name="contact_name" value={a.contact_name ?? ''} maxlength={80} /></Field>
        <Field label="Email (login)"><input type="email" name="email" value={a.email ?? ''} required maxlength={120} /></Field>
        <Field label="Mobile / WhatsApp"><input name="phone" value={a.phone ?? ''} inputmode="tel" /></Field>
        <Field label="City"><input name="city" value={a.city ?? ''} maxlength={80} /></Field>
        <Field label="GSTIN"><input name="gstin" value={a.gstin ?? ''} maxlength={20} /></Field>
        <Field label={isNew ? 'Password' : 'Reset password (optional)'} hint={isNew ? 'At least 8 characters. Share it with the partner.' : 'Leave blank to keep the current password. Setting one logs the partner out everywhere.'}>
          <input type="password" name="password" minlength={8} maxlength={128} required={isNew} autocomplete="new-password" />
        </Field>
        <Field label="Account status"><Select name="status" value={a.status ?? 'active'} options={[['pending', 'Pending approval'], ['active', 'Active (approved)'], ['suspended', 'Suspended (cannot log in)']]} /></Field>
        <Field label="Monthly fee (₹)"><input type="number" name="monthly_fee" min={0} max={1000000} value={a.monthly_fee ?? B2B_MONTHLY_FEE} required /></Field>
        <Field label="Paid until (override)" hint="Normally set by recording a payment below. Use this for a free trial or a correction; leave as is otherwise.">
          <input type="date" name="paid_until" value={a.paid_until ?? ''} />
        </Field>
        <Field label="Prices the partner sees"><Select name="rate_tier" value={a.rate_tier ?? 'staff'} options={TIERS.map((t) => [t, RATE_TIER_LABELS[t]])} /></Field>
      </div>
      <label class="check"><input type="checkbox" name="show_contacts" value="1" checked={!!a.show_contacts} /> Show resort contact details (person, phone numbers, email)</label>
      <fieldset class="stack">
        <legend>Property access</legend>
        <label class="check"><input type="radio" name="all_properties" value="1" checked={a.all_properties !== 0} /> All live properties (including ones added later)</label>
        <label class="check"><input type="radio" name="all_properties" value="0" checked={a.all_properties === 0} /> Only the properties ticked below</label>
        <details open={a.all_properties === 0}>
          <summary>Choose properties ({selected.size} selected)</summary>
          <div class="grid grid-3">
            {[...byDest.entries()].map(([d, list]) => (
              <div class="stack">
                <strong>{d}</strong>
                {list.map((p) => <label class="check small"><input type="checkbox" name="properties" value={String(p.id)} checked={selected.has(p.id)} /> {p.name}</label>)}
              </div>
            ))}
          </div>
        </details>
      </fieldset>
      <Field label="Internal notes (not shown to the partner)"><textarea name="admin_notes" rows={3} maxlength={2000}>{a.admin_notes ?? ''}</textarea></Field>
      <div class="row wrap-row"><button class="btn">{isNew ? 'Create partner' : 'Save changes'}</button><a class="btn btn-outline" href="/admin/b2b">Cancel</a></div>
    </form>
  )
}

interface Parsed { company: string; contact: string; email: string; phone: string | null; city: string; gstin: string; status: B2bStatus; fee: number; paidUntil: string | null; tier: RateTier; contacts: number; allProps: number; props: number[]; notes: string }

async function parseAgent(env: AppEnv['Bindings'], f: Form): Promise<Parsed | string> {
  const email = str(f.email, 120).toLowerCase()
  const phone = str(f.phone) ? normalizePhone(f.phone) : null
  const out: Parsed = {
    company: str(f.company_name, 120), contact: str(f.contact_name, 80), email, phone, city: str(f.city, 80), gstin: str(f.gstin, 20).toUpperCase(),
    status: f.status as B2bStatus, fee: int(f.monthly_fee, -1), paidUntil: str(f.paid_until) || null, tier: f.rate_tier as RateTier,
    contacts: f.show_contacts === '1' ? 1 : 0, allProps: f.all_properties === '0' ? 0 : 1, props: [...new Set((f.__all.properties ?? []).map((v) => int(v)).filter((n) => n > 0))], notes: str(f.admin_notes, 2000),
  }
  if (!out.company || !EMAIL_RE.test(email)) return 'Enter the company name and a valid email.'
  if (str(f.phone) && !phone) return 'Enter a valid mobile number.'
  if (!STATUSES.includes(out.status)) return 'Choose a valid status.'
  if (!TIERS.includes(out.tier)) return 'Choose which prices the partner sees.'
  if (out.fee < 0 || out.fee > 1_000_000) return 'Enter a monthly fee between ₹0 and ₹10,00,000.'
  if (out.paidUntil && !isDate(out.paidUntil)) return 'Enter a valid paid-until date.'
  if (f.password && (f.password.length < 8 || f.password.length > 128)) return 'Password must contain 8–128 characters.'
  if (out.props.length) {
    const live = new Set((await liveProperties(env)).map((p) => p.id))
    out.props = out.props.filter((id) => live.has(id))
  }
  if (!out.allProps && !out.props.length) return 'Tick at least one property, or choose "All live properties".'
  return out
}

function propertyStatements(env: AppEnv['Bindings'], agentId: number, p: Parsed) {
  return [
    env.DB.prepare('DELETE FROM b2b_agent_properties WHERE agent_id = ?').bind(agentId),
    ...(p.allProps ? [] : p.props.map((pid) => env.DB.prepare('INSERT INTO b2b_agent_properties (agent_id, property_id) VALUES (?, ?)').bind(agentId, pid))),
  ]
}

adminB2bRoutes.get('/admin/b2b/new', guard, async (c) =>
  page(c, { title: 'Add B2B partner', area: 'admin', active: 'b2b' }, (
    <div class="stack">
      <p><a href="/admin/b2b">← B2B partners</a></p>
      <AgentForm a={{ status: 'active', monthly_fee: B2B_MONTHLY_FEE, rate_tier: 'staff', all_properties: 1 }} props={await liveProperties(c.env)} selected={new Set()} isNew />
    </div>
  )),
)

adminB2bRoutes.post('/admin/b2b', guard, async (c) => {
  const f = await form(c)
  const p = await parseAgent(c.env, f)
  if (typeof p === 'string') return redirectMsg(c, '/admin/b2b/new', { err: p })
  if (!f.password) return redirectMsg(c, '/admin/b2b/new', { err: 'Set a password for the partner.' })
  if (await first(c.env, 'SELECT 1 FROM b2b_agents WHERE email = ?', p.email)) return redirectMsg(c, '/admin/b2b/new', { err: 'A partner with this email already exists.' })
  const me = c.get('user')!
  const id = await insertId(c.env,
    `INSERT INTO b2b_agents (company_name, contact_name, email, phone, city, gstin, password_hash, status, all_properties, rate_tier, show_contacts, monthly_fee, paid_until, admin_notes, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    p.company, p.contact, p.email, p.phone, p.city, p.gstin, await hashPassword(f.password), p.status, p.allProps, p.tier, p.contacts, p.fee, p.paidUntil, p.notes, me.id)
  await c.env.DB.batch(propertyStatements(c.env, id, p))
  await logActivity(c.env, me.id, 'b2b.created', 'b2b_agent', id, { company: p.company, email: p.email, status: p.status, rate_tier: p.tier })
  return redirectMsg(c, `/admin/b2b/${id}`, { ok: `${p.company} added. Record a payment below to open their access.` })
})

// ---- Manage one partner ----

adminB2bRoutes.get('/admin/b2b/:id', guard, async (c) => {
  const a = await agentById(c.env, int(c.req.param('id')))
  if (!a) return c.notFound()
  const [props, sel, payments] = await Promise.all([
    liveProperties(c.env),
    all<{ property_id: number }>(c.env, 'SELECT property_id FROM b2b_agent_properties WHERE agent_id = ?', a.id),
    all<{ id: number; amount: number; months: number; period_from: string; period_to: string; prev_paid_until: string | null; method: string; reference: string; paid_on: string; recorded_by_name: string | null }>(c.env,
      'SELECT p.id, p.prev_paid_until, p.amount, p.months, p.period_from, p.period_to, p.method, p.reference, p.paid_on, u.name AS recorded_by_name FROM b2b_payments p LEFT JOIN users u ON u.id = p.recorded_by WHERE p.agent_id = ? ORDER BY p.id DESC', a.id),
  ])
  const next = subscriptionPeriod(a.paid_until, 1)
  return page(c, { title: a.company_name, area: 'admin', active: 'b2b' }, (
    <div class="stack">
      <p><a href="/admin/b2b">← B2B partners</a></p>
      <div class="row-between wrap-row">
        <div><h1 style="margin:0">{a.company_name}</h1><p class="muted small">Signed up {fmtDateTime(a.created_at)} · Last login {a.last_login_at ? fmtDateTime(a.last_login_at) : 'never'}</p></div>
        <div class="row"><AccessPill a={a} /> <span class="muted small">Paid until {fmtDate(a.paid_until)}</span></div>
      </div>
      {a.status === 'pending' && (
        <form method="post" action={`/admin/b2b/${a.id}/approve`} class="card row-between wrap-row">
          <p style="margin:0">This partner signed up and is waiting for approval.</p>
          <button class="btn">Approve</button>
        </form>
      )}
      <form method="post" action={`/admin/b2b/${a.id}/payment`} class="card stack">
        <h2>Record subscription payment</h2>
        <p class="muted small">Recording a payment extends access. The next month runs {fmtDate(next.from)} – {fmtDate(next.to)}{a.paid_until && a.paid_until >= todayIST() ? ' (continues from the current paid-until date)' : ''}.</p>
        <div class="grid grid-3">
          <Field label="Months"><input type="number" name="months" min={1} max={24} value="1" required /></Field>
          <Field label="Amount received (₹)" hint={`Blank = ${money(a.monthly_fee)} × months`}><input type="number" name="amount" min={0} max={10000000} /></Field>
          <Field label="Paid on"><input type="date" name="paid_on" value={todayIST()} max={todayIST()} required /></Field>
          <Field label="Method"><Select name="method" value="upi" options={Object.entries(PAYMENT_METHODS)} /></Field>
          <Field label="Reference (UTR / txn id)"><input name="reference" maxlength={80} /></Field>
        </div>
        <div><button class="btn">Record payment &amp; extend access</button></div>
      </form>
      <div class="card stack">
        <h2>Payment history</h2>
        {payments.length === 0 ? <Empty>No payments yet.</Empty> : (
          <Table head={['Paid on', 'Amount', 'Covers', 'Method', 'Reference', 'Recorded by', '']}>
            {payments.map((p, i) => (
              <tr>
                <td>{fmtDate(p.paid_on)}</td><td>{money(p.amount)}</td><td>{fmtDate(p.period_from)} – {fmtDate(p.period_to)} ({p.months} mo)</td>
                <td>{PAYMENT_METHODS[p.method] ?? p.method}</td><td>{p.reference || '—'}</td><td>{p.recorded_by_name ?? '—'}</td>
                <td>{i === 0 && (
                  <form method="post" action={`/admin/b2b/${a.id}/payment/${p.id}/delete`} data-confirm={`Remove the ${money(p.amount)} payment of ${fmtDate(p.paid_on)}? Paid until goes back to ${fmtDate(p.prev_paid_until)}.`}>
                    <button class="linklike small">Undo</button>
                  </form>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
      </div>
      <AgentForm a={a} props={props} selected={new Set(sel.map((s) => s.property_id))} isNew={false} />
      <form method="post" action={`/admin/b2b/${a.id}/logout-everywhere`} class="card stack" data-confirm={`Log ${a.company_name} out on every device?`}>
        <h2>Shared or leaked password?</h2>
        <p class="muted small">Ends all of this partner's login sessions straight away. Suspending the account also blocks them immediately.</p>
        <div><button class="btn btn-outline btn-danger">Log out of all devices</button></div>
      </form>
      <form method="post" action={`/admin/b2b/${a.id}/delete`} class="card stack" data-confirm={`Delete ${a.company_name} and its payment history? This cannot be undone.`}>
        <h2>Delete partner</h2>
        <p class="muted small">Removes the login, property access and payment history. To keep the records, suspend the account instead.</p>
        <div><button class="btn btn-outline btn-danger">Delete partner</button></div>
      </form>
    </div>
  ))
})

adminB2bRoutes.post('/admin/b2b/:id', guard, async (c) => {
  const id = int(c.req.param('id'))
  const before = await agentById(c.env, id)
  if (!before) return c.notFound()
  const back = `/admin/b2b/${id}`
  const f = await form(c)
  const p = await parseAgent(c.env, f)
  if (typeof p === 'string') return redirectMsg(c, back, { err: p })
  if (await first(c.env, 'SELECT 1 FROM b2b_agents WHERE email = ? AND id != ?', p.email, id)) return redirectMsg(c, back, { err: 'Another partner uses this email.' })
  const hash = f.password ? await hashPassword(f.password) : null
  // A new password, or a suspension, ends the partner's open sessions.
  const endSessions = hash || (p.status === 'suspended' && before.status !== 'suspended') ? 1 : 0
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE b2b_agents SET company_name = ?, contact_name = ?, email = ?, phone = ?, city = ?, gstin = ?, status = ?, all_properties = ?, rate_tier = ?, show_contacts = ?,
      monthly_fee = ?, paid_until = ?, admin_notes = ?, password_hash = COALESCE(?, password_hash), session_version = session_version + ?, updated_at = ? WHERE id = ?`)
      .bind(p.company, p.contact, p.email, p.phone, p.city, p.gstin, p.status, p.allProps, p.tier, p.contacts, p.fee, p.paidUntil, p.notes, hash, endSessions, new Date().toISOString(), id),
    ...propertyStatements(c.env, id, p),
  ])
  await logActivity(c.env, c.get('user')!.id, 'b2b.updated', 'b2b_agent', id, {
    before: { status: before.status, rate_tier: before.rate_tier, monthly_fee: before.monthly_fee, paid_until: before.paid_until, all_properties: before.all_properties, show_contacts: before.show_contacts },
    after: { status: p.status, rate_tier: p.tier, monthly_fee: p.fee, paid_until: p.paidUntil, all_properties: p.allProps, show_contacts: p.contacts, properties: p.allProps ? 'all' : p.props.length },
    password_reset: !!hash,
  })
  return redirectMsg(c, back, { ok: 'Partner saved.' })
})

adminB2bRoutes.post('/admin/b2b/:id/approve', guard, async (c) => {
  const a = await agentById(c.env, int(c.req.param('id')))
  if (!a) return c.notFound()
  await run(c.env, "UPDATE b2b_agents SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending'", new Date().toISOString(), a.id)
  await logActivity(c.env, c.get('user')!.id, 'b2b.approved', 'b2b_agent', a.id)
  return redirectMsg(c, `/admin/b2b/${a.id}`, { ok: `${a.company_name} approved. Record their first payment to open property access.` })
})

adminB2bRoutes.post('/admin/b2b/:id/payment', guard, async (c) => {
  const a = await agentById(c.env, int(c.req.param('id')))
  if (!a) return c.notFound()
  const back = `/admin/b2b/${a.id}`
  const f = await form(c)
  const months = int(f.months)
  const paidOn = str(f.paid_on)
  if (months < 1 || months > 24) return redirectMsg(c, back, { err: 'Months must be between 1 and 24.' })
  if (!isDate(paidOn) || paidOn > todayIST()) return redirectMsg(c, back, { err: 'Enter the date the payment was received (not in the future).' })
  const amount = str(f.amount) ? int(f.amount, -1) : a.monthly_fee * months
  if (amount < 0 || amount > 10_000_000) return redirectMsg(c, back, { err: 'Enter a valid amount.' })
  const method = PAYMENT_METHODS[f.method] ? f.method : 'other'
  const period = subscriptionPeriod(a.paid_until, months, paidOn)
  const me = c.get('user')!
  // Only extend if paid_until is still what we read, so two clicks can't both extend from the same date.
  const res = await c.env.DB.batch([
    c.env.DB.prepare('UPDATE b2b_agents SET paid_until = ?, updated_at = ? WHERE id = ? AND paid_until IS ?').bind(period.to, new Date().toISOString(), a.id, a.paid_until),
    c.env.DB.prepare('INSERT INTO b2b_payments (agent_id, amount, months, period_from, period_to, prev_paid_until, method, reference, paid_on, recorded_by) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1')
      .bind(a.id, amount, months, period.from, period.to, a.paid_until, method, str(f.reference, 80), paidOn, me.id),
  ])
  if (!res[0].meta.changes) return redirectMsg(c, back, { err: 'The subscription was just changed by someone else. Check the history and try again.' })
  await logActivity(c.env, me.id, 'b2b.payment_recorded', 'b2b_agent', a.id, { amount, months, period, method })
  const note = a.status === 'active' ? '' : ' The account is not active yet — approve it to open access.'
  return redirectMsg(c, back, { ok: `${money(amount)} recorded. Access paid until ${fmtDate(period.to)}.${note}` })
})

adminB2bRoutes.post('/admin/b2b/:id/payment/:pid/delete', guard, async (c) => {
  const a = await agentById(c.env, int(c.req.param('id')))
  if (!a) return c.notFound()
  const back = `/admin/b2b/${a.id}`
  const latest = await first<{ id: number; amount: number; period_from: string; period_to: string; prev_paid_until: string | null }>(c.env, 'SELECT id, amount, period_from, period_to, prev_paid_until FROM b2b_payments WHERE agent_id = ? ORDER BY id DESC LIMIT 1', a.id)
  if (!latest || latest.id !== int(c.req.param('pid'))) return redirectMsg(c, back, { err: 'Only the latest payment can be undone.' })
  // Put paid-until back to what it was before this payment.
  const restored = latest.prev_paid_until
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM b2b_payments WHERE id = ? AND agent_id = ?').bind(latest.id, a.id),
    c.env.DB.prepare('UPDATE b2b_agents SET paid_until = ?, updated_at = ? WHERE id = ?').bind(restored, new Date().toISOString(), a.id),
  ])
  await logActivity(c.env, c.get('user')!.id, 'b2b.payment_removed', 'b2b_agent', a.id, { payment: latest, paid_until: restored })
  return redirectMsg(c, back, { ok: `Payment removed. Paid until is now ${fmtDate(restored)}.` })
})

adminB2bRoutes.post('/admin/b2b/:id/logout-everywhere', guard, async (c) => {
  const a = await agentById(c.env, int(c.req.param('id')))
  if (!a) return c.notFound()
  await endAgentSessions(c.env, a.id)
  await logActivity(c.env, c.get('user')!.id, 'b2b.logged_out_everywhere', 'b2b_agent', a.id)
  return redirectMsg(c, `/admin/b2b/${a.id}`, { ok: `${a.company_name} has been logged out of all devices.` })
})

adminB2bRoutes.post('/admin/b2b/:id/delete', guard, async (c) => {
  const a = await agentById(c.env, int(c.req.param('id')))
  if (!a) return c.notFound()
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM b2b_payments WHERE agent_id = ?').bind(a.id),
    c.env.DB.prepare('DELETE FROM b2b_agent_properties WHERE agent_id = ?').bind(a.id),
    c.env.DB.prepare('DELETE FROM b2b_agents WHERE id = ?').bind(a.id),
  ])
  await logActivity(c.env, c.get('user')!.id, 'b2b.deleted', 'b2b_agent', a.id, { company: a.company_name, email: a.email })
  return redirectMsg(c, '/admin/b2b', { ok: `${a.company_name} deleted.` })
})
