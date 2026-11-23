// @ts-expect-error Node-only local SQLite fixture.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Node-only local filesystem fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { wizardRoutes } from '../src/routes/admin-wizard'

function fixture() {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  const user = db.prepare("SELECT * FROM users WHERE role='admin' LIMIT 1").get()
  const id = Number(db.prepare("INSERT INTO properties(slug,name,type,destination,status,weekend_nights) VALUES('remove-period','Remove period','resort','Munnar','live','5,6')").run().lastInsertRowid)
  const roomId = Number(db.prepare("INSERT INTO rooms(property_id,name,base_rate) VALUES(?,'Deluxe',4000)").run(id).lastInsertRowid)
  const DB = { prepare(sql: string) { let args: any[] = []; const st = { bind(...v: any[]) { args = v; return st }, async all() { return { results: db.prepare(sql).all(...args) } }, async first() { return db.prepare(sql).get(...args) ?? null }, async run() { const r = db.prepare(sql).run(...args); return { meta: { last_row_id: Number(r.lastInsertRowid) } } } }; return st }, async batch(stmts: any[]) { db.exec('BEGIN'); try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); return out } catch (e) { db.exec('ROLLBACK'); throw e } } }
  const env: any = { DB, KV: { async get() { return null }, async put() {}, async delete() {} }, JOBS: { async send() {} }, SITE_URL: 'http://localhost', ENVIRONMENT: 'development' }
  const app = new Hono<any>().use('*', async (c, next) => { c.set('user', user); await next() }).route('/', wizardRoutes)
  const save = (body: URLSearchParams) => app.request(`http://localhost/admin/properties/${id}/setup/3`, { method: 'POST', body }, env)
  return { db, id, roomId, save }
}

/** One room's Room Rates form: each period with its date ranges (empty dates = the last range was removed) and CP rates. */
function form(roomId: number, periods: Record<'off' | 'sea', { from: string; to: string; direct: string; staff?: string } | null>) {
  const body = new URLSearchParams()
  for (const pk of ['off', 'sea'] as const) {
    const p = periods[pk]
    body.append(`r${roomId}_${pk}_from`, p?.from ?? ''); body.append(`r${roomId}_${pk}_to`, p?.to ?? ''); body.append(`r${roomId}_${pk}_days`, '')
    for (const dk of ['wk', 'we']) for (const plan of ['CP', 'MAP', 'AP', 'EP']) {
      body.append(`r${roomId}_${pk}_${dk}_${plan}_b2b`, '')
      body.append(`r${roomId}_${pk}_${dk}_${plan}_staff`, plan === 'CP' && p ? p.staff ?? '' : '')
      body.append(`r${roomId}_${pk}_${dk}_${plan}_direct`, plan === 'CP' && p ? p.direct : '')
    }
  }
  return body
}

describe('removing a whole rate period in the Room Rates step', () => {
  it('deletes the period when its last date range is removed, keeping the other period', async () => {
    const { db, id, roomId, save } = fixture()
    const off = { from: '2026-12-10', to: '2027-01-05', direct: '10000', staff: '9000' }
    const sea = { from: '2027-04-01', to: '2027-06-30', direct: '12000' }
    await save(form(roomId, { off, sea }))
    const kinds = () => (db.prepare("SELECT kind, rate FROM season_rates WHERE property_id = ? AND source = 'wizard' ORDER BY kind").all(id) as any[])
    expect(kinds()).toEqual([{ kind: 'off_season', rate: 10000 }, { kind: 'season', rate: 12000 }])
    // The × on the only off-season date range empties its dates; the rates are still in the boxes.
    const res = await save(form(roomId, { off: { from: '', to: '', direct: '10000', staff: '9000' }, sea }))
    expect(res.headers.get('location')).toContain('/setup/4')
    expect(kinds()).toEqual([{ kind: 'season', rate: 12000 }])
    expect((db.prepare('SELECT base_rate FROM rooms WHERE id = ?').get(roomId) as any).base_rate).toBe(12000)
  })

  it('clears the room\'s copied public and staff price when every period is removed', async () => {
    const { db, id, roomId, save } = fixture()
    await save(form(roomId, { off: { from: '2026-12-10', to: '2027-01-05', direct: '10000', staff: '9000' }, sea: null }))
    expect(db.prepare('SELECT base_rate, staff_rate FROM rooms WHERE id = ?').get(roomId)).toEqual({ base_rate: 10000, staff_rate: 9000 })
    await save(form(roomId, { off: null, sea: null }))
    expect(db.prepare("SELECT COUNT(*) AS n FROM season_rates WHERE property_id = ? AND source = 'wizard' AND supplement IS NULL").get(id)).toEqual({ n: 0 })
    expect(db.prepare('SELECT base_rate, weekend_rate, staff_rate FROM rooms WHERE id = ?').get(roomId)).toEqual({ base_rate: 0, weekend_rate: null, staff_rate: null })
  })

  it('never touches a room whose period fields were not on the submitted form', async () => {
    const { db, id, roomId, save } = fixture()
    await save(form(roomId, { off: { from: '2026-12-10', to: '2027-01-05', direct: '10000' }, sea: null }))
    const before = JSON.stringify(db.prepare('SELECT * FROM season_rates WHERE property_id = ? ORDER BY id').all(id))
    await save(new URLSearchParams({ go: '1' }))
    expect(JSON.stringify(db.prepare('SELECT * FROM season_rates WHERE property_id = ? ORDER BY id').all(id))).toBe(before)
    expect((db.prepare('SELECT base_rate FROM rooms WHERE id = ?').get(roomId) as any).base_rate).toBe(10000)
  })

  it('leaves rooms that never had wizard rates with their own price', async () => {
    const { db, roomId, save } = fixture()
    await save(form(roomId, { off: null, sea: null }))
    expect((db.prepare('SELECT base_rate FROM rooms WHERE id = ?').get(roomId) as any).base_rate).toBe(4000)
  })
})
