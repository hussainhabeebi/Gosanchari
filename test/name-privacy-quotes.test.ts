// @ts-expect-error Test runtime uses Node 24; app types intentionally target Workers.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Node filesystem is used only by the local test fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyNameMask, bustMasker, canSeeRealNames, maskNames, propertyCode, revealProperties } from '../src/lib/privacy'
import { publicRoutes } from '../src/routes/public'

function fixture(role: string | null) {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  db.exec(readFileSync('migrations/0036_name_privacy.sql', 'utf8').replace(/ALTER TABLE[^;]+;/g, '').replace(/CREATE UNIQUE INDEX[^;]+;/g, ''))
  const property = db.prepare("SELECT * FROM properties WHERE status='live' ORDER BY id LIMIT 1").get() as { id: number; name: string; public_name: string; destination: string }
  const DB = { prepare(sql: string) {
    let values: any[] = []
    const statement = { bind(...v: any[]) { values = v; return statement }, async all() { return { results: db.prepare(sql).all(...values) } }, async first() { return db.prepare(sql).get(...values) ?? null }, async run() { db.prepare(sql).run(...values); return {} } }
    return statement
  } }
  const env: any = { DB, KV: { async get() { return null }, async put() {} }, SITE_URL: 'http://localhost', TURNSTILE_SITE_KEY: '', ENVIRONMENT: 'development' }
  const app = new Hono<any>()
    .use('*', async (c, next) => { c.set('user', role ? { id: 1, role, name: 'X' } : null); await next() })
    .use('*', applyNameMask)
    // Stand-ins for the quotation pages: a quotation (masked for everyone) and a confirmed one (real name).
    .get('/quote-doc', (c) => { maskNames(c); return c.html(`<h2>${property.name}</h2>`) })
    .get('/confirmed-doc', (c) => { maskNames(c); revealProperties(c, [property.id]); return c.html(`<h2>${property.name}</h2>`) })
    .get('/staff-page', (c) => c.html(`<h2>${property.name}</h2>`))
    .route('/', publicRoutes)
  return { property, env, app }
}

describe('resort names on quotations and confirmations', () => {
  beforeEach(() => bustMasker())

  it('Data Entry sees real names like admins; other staff do not', () => {
    expect(canSeeRealNames({ role: 'accounts' })).toBe(true)
    expect(canSeeRealNames({ role: 'admin' })).toBe(true)
    expect(canSeeRealNames({ role: 'sales' })).toBe(false)
  })

  for (const role of ['admin', 'accounts', 'sales', null]) {
    it(`a quotation shows the code, a confirmation the real name (${role ?? 'guest'})`, async () => {
      const { property, env, app } = fixture(role)
      const quote = await (await app.request('/quote-doc', {}, env)).text()
      expect(quote).toContain(property.public_name)
      expect(quote).not.toContain(property.name)
      bustMasker()
      const confirmed = await (await app.request('/confirmed-doc', {}, env)).text()
      expect(confirmed).toContain(property.name)
    })
  }

  it('Data Entry sees real names on staff pages', async () => {
    const { property, env, app } = fixture('accounts')
    expect(await (await app.request('/staff-page', {}, env)).text()).toContain(property.name)
  })
})

describe('website search by code or name', () => {
  beforeEach(() => bustMasker())

  it('admins find a resort by its code or its real name', async () => {
    const { property, env, app } = fixture('admin')
    const code = propertyCode(property.id)
    for (const q of [code, code.replace('-', '').toLowerCase(), property.name]) {
      const html = await (await app.request(`/search?destination=${encodeURIComponent(q)}`, {}, env)).text()
      expect(html, q).toContain(property.name)
    }
    const suggest = await (await app.request(`/api/public/suggest?q=${encodeURIComponent(code)}`, {}, env)).json() as { stays: { name: string }[] }
    expect(suggest.stays.map((s) => s.name)).toContain(property.name)
    const byName = await (await app.request(`/api/public/suggest?q=${encodeURIComponent(property.name)}`, {}, env)).json() as { stays: { name: string }[] }
    expect(byName.stays.map((s) => s.name)).toContain(property.name)
  })

  it('guests find a resort by its code but not by its real name', async () => {
    const { property, env, app } = fixture(null)
    const code = propertyCode(property.id)
    const byCode = await (await app.request(`/search?destination=${encodeURIComponent(code)}`, {}, env)).text()
    expect(byCode).toContain(property.public_name)
    const byName = await (await app.request(`/api/public/suggest?q=${encodeURIComponent(property.name)}`, {}, env)).json() as { stays: unknown[] }
    expect(byName.stays).toHaveLength(0)
    // Suggestions link to the public URL, never the real slug (JSON is not rewritten by the mask).
    const sug = await (await app.request(`/api/public/suggest?q=${encodeURIComponent(property.destination)}`, {}, env)).text()
    const real = (env.DB.prepare('SELECT slug FROM properties WHERE id = ?').bind(property.id))
    const { slug } = await real.first() as { slug: string }
    expect(sug).toContain('"slug":"')
    expect(sug).not.toContain(`"slug":"${slug}"`)
  })
})
