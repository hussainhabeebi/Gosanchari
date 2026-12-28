// @ts-expect-error Test runtime uses Node 24; app types intentionally target Workers.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Node filesystem is used only by the local test fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { adminRoutes } from '../src/routes/admin'
import { admin2Routes } from '../src/routes/admin2'
import { voucherRoutes } from '../src/routes/vouchers'
import { confirmationRoutes } from '../src/routes/confirmation-requests'

function fixture(role = 'admin') {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  const DB = { prepare(sql: string) {
    let values: any[] = []
    const statement = {
      bind(...v: any[]) { values = v; return statement },
      async all() { return { results: db.prepare(sql).all(...values) } },
      async first() { return db.prepare(sql).get(...values) ?? null },
      async run() { const r = db.prepare(sql).run(...values); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } } },
    }
    return statement
  } }
  const env: any = { DB, KV: { async get() { return null }, async put() {}, async delete() {} }, SITE_URL: 'http://localhost', TURNSTILE_SITE_KEY: '', ENVIRONMENT: 'development' }
  const app = new Hono<any>().use('*', async (c, next) => { c.set('user', { id: 1, name: 'Test', role, language: 'en' }); await next() })
    .route('/', adminRoutes).route('/', admin2Routes).route('/', voucherRoutes).route('/', confirmationRoutes)
  return { db, env, app }
}

const LISTS: [string, string, string][] = [
  ['/admin/properties', 'properties', 'Code,Property,Public name,Destination'],
  ['/admin/offers', 'offers', 'Code,Offer,Discount'],
  ['/admin/enquiries?status=all', 'enquiries', 'Code,Received,Guest,Phone'],
  ['/admin/quotes', 'quotations', 'Code,Created,Guest'],
  ['/admin/payments', 'refunds', 'Booking,Guest,Amount,Reason'],
  ['/admin/payments?tab=received', 'payments-received', 'Booking,Guest,Amount,Status'],
  ['/admin/payments?tab=due', 'payments-balance-due', 'Booking,Guest,Phone'],
  ['/admin/payments?tab=payouts', 'owner-payouts', 'Property,Booking,Amount'],
  ['/admin/staff', 'staff', 'Name,Phone,Email,Role'],
  ['/admin/reviews?status=all', 'reviews', 'Date,Property,Guest,Rating'],
  ['/admin/activity', 'activity-log', 'When,Who,Role,What'],
  ['/admin/vouchers', 'vouchers-pending', 'Booking,Guest,Property'],
  ['/admin/booking-approvals', 'booking-approvals', 'Request,Quotation,Guest,Resort'],
]

describe('Export CSV on admin lists', () => {
  it.each(LISTS)('%s shows the button and downloads its CSV', async (path, name, header) => {
    const f = fixture()
    const html = await (await f.app.request('http://localhost' + path, {}, f.env)).text()
    expect(html).toContain('Export CSV')
    const url = path + (path.includes('?') ? '&' : '?') + 'format=csv'
    expect(html).toContain('href="' + url.replace(/&/g, '&amp;') + '"')
    const res = await f.app.request('http://localhost' + url, {}, f.env)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/csv')
    expect(res.headers.get('content-disposition')).toMatch(new RegExp(`filename="${name}-\\d{4}-\\d{2}-\\d{2}\\.csv"`))
    const csv = await res.text()
    if (csv.length > 1) expect(csv.replace(/^\ufeff/, '').split('\r\n')[0]).toContain(header)
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action LIKE 'export.%'").get().n).toBe(1)
  })

  it('exports every row with the filters on screen, not just the first page', async () => {
    const f = fixture()
    const ins = f.db.prepare("INSERT INTO enquiries (code, guest_name, phone, status, source) VALUES (?, ?, '9800000000', 'new', 'website')")
    for (let i = 0; i < 60; i++) ins.run(`GS-ENQ-T${i}`, `Bulk Guest ${i}`)
    const csv = await (await f.app.request('http://localhost/admin/enquiries?status=all&q=Bulk&format=csv', {}, f.env)).text()
    expect(csv.split('\r\n').length - 1).toBe(60)
    expect(csv).not.toContain('Ravi')
  })

  it('hides the button and refuses the download when the role lacks Export data', async () => {
    const f = fixture('manager')
    f.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('role_permissions', ?)").run(JSON.stringify({ manager: { export_data: false } }))
    const html = await (await f.app.request('http://localhost/admin/properties', {}, f.env)).text()
    expect(html).toContain('Properties')
    expect(html).not.toContain('Export CSV')
    const res = await f.app.request('http://localhost/admin/properties?format=csv', {}, f.env)
    expect(res.status).toBe(403)
  })
})
