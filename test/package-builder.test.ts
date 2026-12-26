// @ts-expect-error Local Node fixture only.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Local Node fixture only.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { packageBuilderRoutes } from '../src/routes/package-builder'
import { publicRoutes } from '../src/routes/public'
import { bestOrder, DEFAULT_CABS, estimatePackage, memberPrice, parseCabLines, cabLines, premiumActive, roadKm, routeKm, splitNights, spotsFor } from '../src/lib/package-builder'

function fixture() {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  const DB = { prepare(sql: string) {
    let args: any[] = []
    const statement = { bind(...v: any[]) { args = v; return statement }, async all() { return { results: db.prepare(sql).all(...args) } }, async first() { return db.prepare(sql).get(...args) ?? null }, async run() { const r = db.prepare(sql).run(...args); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } } } }
    return statement
  } }
  const kv = new Map<string, string>()
  const sent: any[] = []
  const env: any = { DB, KV: { async get(k: string, t?: string) { const v = kv.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v }, async put(k: string, v: string) { kv.set(k, v) } }, JOBS: { async send(m: any) { sent.push(m) } }, SITE_URL: 'http://localhost', TURNSTILE_SITE_KEY: '', ENVIRONMENT: 'development' }
  const app = new Hono().route('/', packageBuilderRoutes).route('/', publicRoutes)
  return { db, env, app, sent }
}

describe('package builder maths', () => {
  it('splits nights evenly with extra nights to earlier stops', () => {
    expect(splitNights(3, 2)).toEqual([2, 1])
    expect(splitNights(6, 3)).toEqual([2, 2, 2])
    expect(splitNights(5, 0)).toEqual([])
  })
  it('estimates stay × nights × rooms plus the cab (per day or per km + bata)', () => {
    const sedan = DEFAULT_CABS[0]
    const stays = [{ nights: 2, rate: 5000 }, { nights: 1, rate: 4200 }]
    expect(estimatePackage({ stays, rooms: 1, cab: sedan, cabMode: 'day', days: 4, km: 300 })).toEqual({ stay: 14200, cab: 10000, total: 24200 })
    expect(estimatePackage({ stays, rooms: 2, cab: null, cabMode: 'day', days: 4, km: 0 }).total).toBe(28400)
    expect(estimatePackage({ stays: [], rooms: 1, cab: sedan, cabMode: 'km', days: 2, km: 100 }).cab).toBe(100 * sedan.per_km + 2 * sedan.bata)
  })
  it('gives road distances in a believable range and finds a shorter stop order', () => {
    const kochi: [number, number] = [9.9816, 76.2999], munnar: [number, number] = [10.0889, 77.0595], vagamon: [number, number] = [9.6862, 76.9052], thekkady: [number, number] = [9.6031, 77.1615]
    expect(roadKm(kochi, munnar)).toBeGreaterThan(100)
    expect(roadKm(kochi, munnar)).toBeLessThan(150)
    const order = bestOrder(kochi, [vagamon, munnar, thekkady], kochi)
    const km = (o: number[]) => routeKm([kochi, ...o.map((i) => [vagamon, munnar, thekkady][i]), kochi])
    expect(km(order)).toBeLessThanOrEqual(km([0, 1, 2]))
  })
  it('reads admin cab lines back and forth', () => {
    const cabs = parseCabLines(cabLines(DEFAULT_CABS))
    expect(cabs.map((c) => [c.name, c.per_day, c.per_km, c.bata])).toEqual(DEFAULT_CABS.map((c) => [c.name, c.per_day, c.per_km, c.bata]))
    expect(parseCabLines('Bus | 30 seater | 30 | 20 | AC | 9000 | 40 | 800\n\n')[0]).toMatchObject({ key: 'bus', seats: 30, per_day: 9000 })
  })
  it('has sightseeing for the main destinations', () => {
    expect(spotsFor('Munnar').map((s) => s.name)).toContain('Eravikulam National Park')
    expect(spotsFor('Vagamon, Idukki').length).toBeGreaterThan(3)
  })
})

describe('/plan', () => {
  it('renders the builder with public rates only and links it from the home page', async () => {
    const f = fixture()
    try {
      f.db.exec("UPDATE rooms SET staff_rate = 987654, net_rate = 876543")
      const html = await (await f.app.request('http://localhost/plan?d=Munnar&d=Nowhere&adults=3', {}, f.env)).text()
      expect(html).toContain('Your <em>Dream Trip</em> Starts Here')
      expect(html).toContain('/package-builder.js')
      const data = JSON.parse(html.match(/<script type="application\/json" id="plan-data">([\s\S]*?)<\/script>/)![1])
      expect(data.prefill.dests).toEqual(['Munnar'])
      expect(data.prefill.adults).toBe(3)
      expect(data.dests.find((d: any) => d.name === 'Munnar').stays.length).toBeGreaterThan(0)
      expect(html).not.toContain('987654')
      expect(html).not.toContain('876543')
      expect(html).not.toContain('owner_phone')
      const home = await (await f.app.request('http://localhost/', {}, f.env)).text()
      expect(home).toContain('action="/plan"')
      expect(home).toContain('Build your own <em>Kerala package</em>')
    } finally { f.db.close() }
  })

  it('home strip uses a stay photo when a destination has no image, busiest destinations first', async () => {
    const f = fixture()
    try {
      f.db.exec("UPDATE destinations SET image = NULL; UPDATE properties SET thumbnail_photo_id = NULL; DELETE FROM property_photos")
      const id = Number(f.db.prepare("SELECT id FROM properties WHERE status = 'live' AND destination LIKE 'Munnar%' LIMIT 1").get().id)
      f.db.prepare("INSERT INTO property_photos(property_id, r2_key, category) VALUES (?, ?, 'facade')").run(id, 'props/munnar-cover.jpg')
      f.db.prepare("UPDATE properties SET thumbnail_photo_id = last_insert_rowid() WHERE id = ?").run(id)
      const home = await (await f.app.request('http://localhost/', {}, f.env)).text()
      const strip = home.slice(home.indexOf('home-plan-dests'), home.indexOf('home-plan-row'))
      expect(strip).toContain('/media/props/munnar-cover.jpg')
      expect(strip).not.toContain('placeholder.svg')
      const names = [...strip.matchAll(/name="d" value="([^"]+)"/g)].map((m) => m[1])
      expect(names[0]).toBe('Munnar')
    } finally { f.db.close() }
  })

  it('creates an enquiry priced from the database, not from the browser', async () => {
    const f = fixture()
    try {
      const munnar = f.db.prepare("SELECT p.id, (SELECT MIN(base_rate) FROM rooms r WHERE r.property_id = p.id AND r.active = 1 AND r.base_rate > 0) AS price FROM properties p WHERE p.status = 'live' AND p.destination LIKE 'Munnar%' ORDER BY p.featured DESC, p.rating_avg DESC, p.id DESC LIMIT 1").get()
      const res = await f.app.request('http://localhost/plan/enquiry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Asha', phone: '9876543210', plan: { checkIn: '2027-03-12', adults: 2, rooms: 1, pickup: 'Kochi Airport (COK)', stops: [{ name: 'Munnar', nights: 2, stay: munnar.id, spots: [['Tea Museum'], [], []] }], cab: 'sedan', cabMode: 'day', price: 1 } }),
      }, f.env)
      const j: any = await res.json()
      expect(j.ok).toBe(true)
      expect(j.redirect).toBe(`/enquiry/thanks/${j.code}`)
      const e = f.db.prepare('SELECT * FROM enquiries WHERE code = ?').get(j.code)
      expect(e.destination).toBe('Munnar')
      expect(e.property_id).toBe(munnar.id)
      expect(e.check_out).toBe('2027-03-14')
      const total = munnar.price * 2 + 2500 * 3
      expect(e.budget).toBe(total)
      expect(e.message).toContain('Package Builder request')
      expect(e.message).toContain('Munnar day 1: Tea Museum')
      expect(f.sent.some((m) => m.type === 'enquiry_ai')).toBe(true)
      // Attribution: Package Builder channel, GA ids only with analytics consent (none here).
      expect(f.db.prepare("SELECT channel, ga_client_id FROM lead_attribution WHERE kind = 'enquiry' AND ref_id = ?").get(e.id)).toEqual({ channel: 'package_builder', ga_client_id: null })
      const bad = await f.app.request('http://localhost/plan/enquiry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'A', phone: '9876543210', plan: { stops: [{ name: 'Atlantis' }] } }) }, f.env)
      expect(bad.status).toBe(400)
    } finally { f.db.close() }
  })

  it('keeps the premium offer off until a discount is set, then adds a ₹99 payment link', async () => {
    expect(premiumActive({ fee: 99, discount_pct: 0 })).toBe(false)
    expect(premiumActive({ fee: 99, discount_pct: 10 })).toBe(true)
    expect(memberPrice(41400, 10)).toBe(37200)
    const f = fixture()
    try {
      const off = await (await f.app.request('http://localhost/plan', {}, f.env)).text()
      expect(off).toContain('"premium":null')
      f.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('package_builder', ?, 'now')").run(JSON.stringify({ premium: { fee: 99, discount_pct: 10 } }))
      await f.env.KV.put('cache:settings:v1', JSON.stringify({ package_builder: { premium: { fee: 99, discount_pct: 10 } } }))
      Object.assign(f.env, { PHONEPE_CLIENT_ID: 'x', PHONEPE_CLIENT_SECRET: 'y', PHONEPE_CLIENT_VERSION: '1' })
      const on = await (await f.app.request('http://localhost/plan', {}, f.env)).text()
      expect(on).toContain('"premium":{"fee":99,"pct":10,"online":true}')
      const res = await f.app.request('http://localhost/plan/enquiry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Asha', phone: '9876543210', premium: true, plan: { checkIn: '2027-03-12', adults: 2, stops: [{ name: 'Munnar', nights: 2 }], cab: 'sedan' } }),
      }, f.env)
      const j: any = await res.json()
      expect(j.ok).toBe(true)
      expect(j.pay).toMatch(/^http:\/\/localhost\/pay\/[\w-]{20,}$/)
      const link = f.db.prepare('SELECT * FROM payment_links WHERE booking_ref = ?').get(j.code)
      expect(link.amount).toBe(99)
      expect(link.status).toBe('pending')
      const e = f.db.prepare('SELECT message FROM enquiries WHERE code = ?').get(j.code)
      expect(e.message).toContain('Premium membership requested')
    } finally { f.db.close() }
  })
})
