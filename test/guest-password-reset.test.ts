// @ts-expect-error Local Node SQLite fixture.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Local Node filesystem fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { staffRoutes } from '../src/routes/staff'
import { authRoutes } from '../src/routes/auth'

function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  const staff = Number(db.prepare("INSERT INTO users(name,email,role) VALUES('Sales','reset-test-sales@example.test','sales')").run().lastInsertRowid)
  const guest = Number(db.prepare("INSERT INTO users(name,email,role) VALUES('Guest','reset-test-guest@example.test','guest')").run().lastInsertRowid)
  const phoneOnly = Number(db.prepare("INSERT INTO users(name,phone,role) VALUES('Phone guest','+919876500001','guest')").run().lastInsertRowid)
  const DB: any = { prepare(sql: string) {
    let args: any[] = []
    const stmt = { bind(...v: any[]) { args = v; return stmt }, async all() { return { results: db.prepare(sql).all(...args) } }, async first() { return db.prepare(sql).get(...args) ?? null }, async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } } }
    return stmt
  } }
  const kv = new Map<string, string>()
  const env: any = { DB, KV: { async get(k: string, type?: string) { const v = kv.get(k); return v ? type === 'json' ? JSON.parse(v) : v : null }, async put(k: string, v: string) { kv.set(k, v) }, async delete(k: string) { kv.delete(k) } }, SITE_URL: 'http://localhost', ENVIRONMENT: 'development' }
  const app = new Hono<any>().use('*', async (c, next) => { c.set('user', { id: staff, role: 'sales', name: 'Sales', language: 'en' }); await next() }).route('/', staffRoutes).route('/', authRoutes)
  const post = (path: string, body = new URLSearchParams()) => app.request('http://localhost' + path, { method: 'POST', body }, env)
  return { db, env, kv, app, staff, guest, phoneOnly, post }
}
const message = (r: Response) => decodeURIComponent(r.headers.get('location')!.replaceAll('+', ' '))

describe('Staff sends a customer a password reset email', () => {
  it('shows the button on the guest profile and stores a one-hour reset token for that guest', async () => {
    const f = fixture(); try {
      const html = await (await f.app.request(`http://localhost/staff/guests/${f.guest}`, {}, f.env)).text()
      expect(html).toContain(`/staff/guests/${f.guest}/send-reset`)
      expect(html).toContain('Send password reset email')
      const r = await f.post(`/staff/guests/${f.guest}/send-reset`)
      expect(message(r)).toContain('Password reset link sent to reset-test-guest@example.test')
      const keys = [...f.kv.keys()].filter((k) => k.startsWith('reset:'))
      expect(keys).toHaveLength(1)
      expect(f.kv.get(keys[0])).toBe(String(f.guest))
      expect(f.db.prepare("SELECT user_id, entity_id FROM activity_log WHERE action='guest.password_reset_sent'").get()).toMatchObject({ user_id: f.staff })
    } finally { f.db.close() }
  })
  it('refuses guests without an email, blocked guests and too many requests', async () => {
    const f = fixture(); try {
      expect(message(await f.post(`/staff/guests/${f.phoneOnly}/send-reset`))).toContain('no email address')
      f.db.prepare('UPDATE users SET blocked=1 WHERE id=?').run(f.guest)
      expect(message(await f.post(`/staff/guests/${f.guest}/send-reset`))).toContain('not active')
      f.db.prepare('UPDATE users SET blocked=0 WHERE id=?').run(f.guest)
      for (let i = 0; i < 3; i++) expect(message(await f.post(`/staff/guests/${f.guest}/send-reset`))).toContain('sent')
      expect(message(await f.post(`/staff/guests/${f.guest}/send-reset`))).toContain('several times')
      expect((await f.post(`/staff/guests/${f.staff}/send-reset`)).status).toBe(404)
    } finally { f.db.close() }
  })
})
