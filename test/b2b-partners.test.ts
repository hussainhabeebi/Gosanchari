// @ts-expect-error Local Node SQLite fixture.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Local Node filesystem fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { describe, expect, it } from 'vitest'
import { b2bRoutes } from '../src/routes/b2b'
import { adminB2bRoutes } from '../src/routes/admin-b2b'
import { accessState, addMonths, subscriptionPeriod } from '../src/lib/b2b'
import { todayIST } from '../src/lib/util'

function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  const admin = Number(db.prepare("INSERT INTO users(name,email,role) VALUES('Admin','b2b-admin@example.test','admin')").run().lastInsertRowid)
  const sales = Number(db.prepare("INSERT INTO users(name,email,role) VALUES('Sales','b2b-sales@example.test','sales')").run().lastInsertRowid)
  db.exec("UPDATE properties SET status='live' WHERE id IN (1,2)")
  db.exec('UPDATE rooms SET base_rate=5000, staff_rate=4111, net_rate=3222 WHERE property_id=1')
  const DB: any = { prepare(sql: string) {
    let args: any[] = []
    const stmt = { bind(...v: any[]) { args = v; return stmt }, async all() { return { results: db.prepare(sql).all(...args) } }, async first() { return db.prepare(sql).get(...args) ?? null }, async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } } }
    return stmt
  }, async batch(stmts: any[]) { db.exec('BEGIN'); try { const out = []; for (const st of stmts) out.push(await st.run()); db.exec('COMMIT'); return out } catch (e) { db.exec('ROLLBACK'); throw e } } }
  const kv = new Map<string, string>()
  const env: any = { DB, KV: { async get(k: string, type?: string) { const v = kv.get(k); return v ? type === 'json' ? JSON.parse(v) : v : null }, async put(k: string, v: string) { kv.set(k, v) }, async delete(k: string) { kv.delete(k) } }, SITE_URL: 'http://localhost', ENVIRONMENT: 'development', TURNSTILE_SITE_KEY: '' }
  let identity: any = { id: admin, role: 'admin', name: 'Admin', language: 'en' }
  const app = new Hono<any>().use('*', async (c, next) => { c.set('user', identity); await next() }).use('*', csrf()).route('/', b2bRoutes).route('/', adminB2bRoutes)
  let cookie = ''
  const req = async (path: string, body?: URLSearchParams) => {
    const r = await app.request('http://localhost' + path, body ? { method: 'POST', headers: { Origin: 'http://localhost', Cookie: cookie }, body } : { headers: { Cookie: cookie } }, env)
    const set = r.headers.get('set-cookie')
    if (set?.startsWith('gs_b2b=')) cookie = set.split(';')[0]
    return r
  }
  const html = async (path: string) => (await req(path)).text()
  const agent = () => db.prepare("SELECT * FROM b2b_agents WHERE email='agent@example.test'").get() as any
  const signup = () => req('/b2b/register', new URLSearchParams({ company_name: 'Coast Travels', contact_name: 'Anu', email: 'Agent@Example.test', phone: '9876500011', city: 'Kochi', password: 'partner-pass-1' }))
  return { db, env, req, html, agent, signup, admin, sales, as(u: any) { identity = u }, logout() { cookie = '' } }
}
const message = (r: Response) => decodeURIComponent(r.headers.get('location')!.replaceAll('+', ' '))

describe('subscription dates', () => {
  it('adds calendar months and clamps to month end', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2026-12-15', 2)).toBe('2027-02-15')
  })
  it('starts a new or lapsed subscription on the payment date and continues an active one', () => {
    expect(subscriptionPeriod(null, 1, '2026-12-07')).toEqual({ from: '2026-12-07', to: '2027-01-06' })
    expect(subscriptionPeriod('2026-11-01', 1, '2026-12-07')).toEqual({ from: '2026-12-07', to: '2027-01-06' })
    expect(subscriptionPeriod('2026-12-20', 3, '2026-12-07')).toEqual({ from: '2026-12-21', to: '2027-03-20' })
  })
  it('only allows approved partners paid up to today', () => {
    expect(accessState({ status: 'active', paid_until: '2026-12-07' }, '2026-12-07')).toBe('ok')
    expect(accessState({ status: 'active', paid_until: '2026-12-06' }, '2026-12-07')).toBe('expired')
    expect(accessState({ status: 'active', paid_until: null }, '2026-12-07')).toBe('unpaid')
    expect(accessState({ status: 'pending', paid_until: '2030-01-01' }, '2026-12-07')).toBe('pending')
    expect(accessState({ status: 'suspended', paid_until: '2030-01-01' }, '2026-12-07')).toBe('suspended')
  })
})

describe('B2B partner portal', () => {
  it('signs a partner up as pending with no property access until approved and paid', async () => {
    const f = fixture(); try {
      expect(message(await f.signup())).toContain('partner request has been sent')
      expect(f.agent()).toMatchObject({ company_name: 'Coast Travels', status: 'pending', monthly_fee: 2000, paid_until: null, phone: '+919876500011' })
      const page = await f.html('/b2b')
      expect(page).toContain('Waiting for approval')
      expect(page).not.toContain('Misty Tea Bungalow')
      expect((await f.req('/b2b/property/1')).status).toBe(302)
    } finally { f.db.close() }
  })

  it('opens access after admin approval and a ₹2,000 payment, showing only the chosen price tier', async () => {
    const f = fixture(); try {
      await f.signup()
      const id = f.agent().id
      expect(await f.html('/admin/b2b')).toContain('Coast Travels')
      await f.req(`/admin/b2b/${id}/approve`, new URLSearchParams())
      expect(await f.html('/b2b')).toContain('Subscription not paid')
      expect(message(await f.req(`/admin/b2b/${id}/payment`, new URLSearchParams({ months: '1', paid_on: todayIST(), method: 'upi', reference: 'UTR123' })))).toContain('₹2,000 recorded')
      const today = todayIST()
      expect(f.agent().paid_until).toBe(subscriptionPeriod(null, 1, today).to)
      expect(f.db.prepare('SELECT amount, months, reference, recorded_by FROM b2b_payments').get()).toMatchObject({ amount: 2000, months: 1, reference: 'UTR123', recorded_by: f.admin })
      const list = await f.html('/b2b')
      expect(list).toContain('Misty Tea Bungalow')
      expect(list).toContain('Cloud Nine Villa')
      const detail = await f.html('/b2b/property/1')
      expect(detail).toContain('₹4,111')
      expect(detail).not.toContain('₹3,222')
      expect(detail).not.toContain('Joseph Kurian')
      // Admin switches the partner to net rates and contact details.
      const form = new URLSearchParams({ company_name: 'Coast Travels', contact_name: 'Anu', email: 'agent@example.test', phone: '9876500011', status: 'active', monthly_fee: '2000', paid_until: f.agent().paid_until, rate_tier: 'net', show_contacts: '1', all_properties: '1' })
      expect(message(await f.req(`/admin/b2b/${id}`, form))).toContain('Partner saved')
      const net = await f.html('/b2b/property/1')
      expect(net).toContain('₹3,222')
      expect(net).toContain('Joseph Kurian')
    } finally { f.db.close() }
  })

  it('limits a partner to selected properties', async () => {
    const f = fixture(); try {
      await f.signup()
      const a = f.agent()
      const form = new URLSearchParams({ company_name: 'Coast Travels', email: 'agent@example.test', status: 'active', monthly_fee: '2000', paid_until: todayIST(30), rate_tier: 'guest', all_properties: '0', properties: '2' })
      await f.req(`/admin/b2b/${a.id}`, form)
      const list = await f.html('/b2b')
      expect(list).toContain('Cloud Nine Villa')
      expect(list).not.toContain('Misty Tea Bungalow')
      expect((await f.req('/b2b/property/1')).status).toBe(404)
      expect((await f.req('/b2b/property/2')).status).toBe(200)
      const none = new URLSearchParams(form); none.delete('properties')
      expect(message(await f.req(`/admin/b2b/${a.id}`, none))).toContain('Tick at least one property')
    } finally { f.db.close() }
  })

  it('locks expired subscriptions and logs out suspended partners', async () => {
    const f = fixture(); try {
      await f.signup()
      const id = f.agent().id
      f.db.prepare("UPDATE b2b_agents SET status='active', paid_until=? WHERE id=?").run(todayIST(-1), id)
      expect(await f.html('/b2b')).toContain('Subscription expired')
      expect((await f.req('/b2b/property/1')).status).toBe(302)
      const form = new URLSearchParams({ company_name: 'Coast Travels', email: 'agent@example.test', status: 'suspended', monthly_fee: '2000', paid_until: todayIST(30), rate_tier: 'staff', all_properties: '1' })
      await f.req(`/admin/b2b/${id}`, form)
      const r = await f.req('/b2b')
      expect(r.status).toBe(302)
      expect(r.headers.get('location')).toContain('/b2b/login')
      f.logout()
      expect(message(await f.req('/b2b/login', new URLSearchParams({ email: 'agent@example.test', password: 'partner-pass-1' })))).toContain('suspended')
    } finally { f.db.close() }
  })

  it('undoes the latest payment back to the previous paid-until date', async () => {
    const f = fixture(); try {
      await f.signup()
      const id = f.agent().id
      f.db.prepare("UPDATE b2b_agents SET status='active', paid_until=? WHERE id=?").run(todayIST(5), id)
      await f.req(`/admin/b2b/${id}/payment`, new URLSearchParams({ months: '2', paid_on: todayIST(), method: 'bank', amount: '3500' }))
      expect(f.agent().paid_until).toBe(subscriptionPeriod(todayIST(5), 2).to)
      const pid = (f.db.prepare('SELECT id FROM b2b_payments').get() as any).id
      expect(message(await f.req(`/admin/b2b/${id}/payment/${pid}/delete`, new URLSearchParams()))).toContain('Payment removed')
      expect(f.agent().paid_until).toBe(todayIST(5))
    } finally { f.db.close() }
  })

  it('keeps the admin pages to people with the B2B permission', async () => {
    const f = fixture(); try {
      f.as({ id: f.sales, role: 'sales', name: 'Sales', language: 'en' })
      expect((await f.req('/admin/b2b')).status).toBe(403)
      expect((await f.req('/admin/b2b/new')).status).toBe(403)
    } finally { f.db.close() }
  })

  it('rejects wrong passwords and lets an admin-created partner log in', async () => {
    const f = fixture(); try {
      const r = await f.req('/admin/b2b', new URLSearchParams({ company_name: 'Hill Tours', email: 'hill@example.test', password: 'hill-pass-123', status: 'active', monthly_fee: '2000', paid_until: todayIST(10), rate_tier: 'staff', all_properties: '1' }))
      expect(message(r)).toContain('Hill Tours added')
      expect(message(await f.req('/b2b/login', new URLSearchParams({ email: 'hill@example.test', password: 'wrong-pass' })))).toContain('incorrect')
      const ok = await f.req('/b2b/login', new URLSearchParams({ email: 'hill@example.test', password: 'hill-pass-123' }))
      expect(ok.headers.get('location')).toBe('/b2b')
      expect(await f.html('/b2b')).toContain('Misty Tea Bungalow')
    } finally { f.db.close() }
  })
})
