// @ts-expect-error Test runtime uses Node 24; app types intentionally target Workers.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Node filesystem is used only by the local test fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { publicSitemap } from '../src/lib/seo'
import { buildMasker, defaultPublicSlug, nameCores } from '../src/lib/privacy'
import { publicRoutes } from '../src/routes/public'
import { similarProperties } from '../src/lib/properties'

function fixture() {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  const DB = { prepare(sql: string) {
    let values: any[] = []
    const statement = { bind(...v: any[]) { values = v; return statement }, async all() { return { results: db.prepare(sql).all(...values) } }, async first() { return db.prepare(sql).get(...values) ?? null }, async run() { db.prepare(sql).run(...values); return { meta: {} } } }
    return statement
  } }
  const env: any = { DB, KV: { async get() { return null }, async put() {} }, SITE_URL: 'http://localhost', TURNSTILE_SITE_KEY: '', ENVIRONMENT: 'development' }
  const app = new Hono<any>().get('/sitemap.xml', publicSitemap).route('/', publicRoutes)
  const live = db.prepare("SELECT * FROM properties WHERE status = 'live' ORDER BY id").all() as any[]
  return { db, env, app, live }
}

describe('Search Console indexing fixes', () => {
  it('moves an old real-name stay URL permanently (301) to the public code URL, keeping the query', async () => {
    const f = fixture()
    const p = f.live[0]
    const res = await f.app.request(`http://localhost/stay/${p.slug}?checkIn=2030-01-01`, { redirect: 'manual' }, f.env)
    expect(res.status).toBe(301)
    expect(res.headers.get('location')).toBe(`/stay/${defaultPublicSlug(p)}?checkIn=2030-01-01`)
    const ok = await f.app.request(`http://localhost/stay/${defaultPublicSlug(p)}`, { redirect: 'manual' }, f.env)
    expect(ok.status).toBe(200)
    // A saved alias URL wins over the default one.
    f.db.prepare("UPDATE properties SET public_slug = 'tea-hill-stay-munnar' WHERE id = ?").run(p.id)
    const old = await f.app.request(`http://localhost/stay/${defaultPublicSlug(p)}`, { redirect: 'manual' }, f.env)
    expect(old.status === 404 || old.headers.get('location') === '/stay/tea-hill-stay-munnar').toBe(true)
    expect((await f.app.request('http://localhost/stay/' + p.slug, { redirect: 'manual' }, f.env)).headers.get('location')).toBe('/stay/tea-hill-stay-munnar')
  })

  it('lists every live stay in the sitemap by its public URL (with lastmod and photos), never a real slug', async () => {
    const f = fixture()
    f.db.prepare("UPDATE properties SET public_slug = '' WHERE id = ?").run(f.live[0].id) // empty alias used to drop the stay
    f.db.prepare("INSERT INTO property_photos(property_id, r2_key, category, sort) VALUES (?, 'properties/x/front.avif', 'facade', 0)").run(f.live[0].id)
    const xml = await (await f.app.request('http://localhost/sitemap.xml', {}, f.env)).text()
    expect(xml).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"')
    for (const p of f.live) {
      expect(xml).toContain(`<loc>http://localhost/stay/${defaultPublicSlug(p)}</loc>`)
      expect(xml).not.toContain(`/stay/${p.slug}<`)
    }
    expect(xml).toContain('<image:loc>http://localhost/media/properties/x/front.avif</image:loc>')
    expect(xml).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/)
    expect(xml).toContain('<loc>http://localhost/stays</loc>')
  })

  it('has an All stays page linking every live stay, and the footer links to it', async () => {
    const f = fixture()
    const html = await (await f.app.request('http://localhost/stays', {}, f.env)).text()
    expect(html).toContain('<h1>All stays by destination</h1>')
    for (const p of f.live) expect(html).toContain(`href="/stay/${defaultPublicSlug(p)}"`)
    expect(html).toContain('rel="canonical" href="http://localhost/stays"')
    expect(html).toContain('href="/stays">All stays by destination</a>')
  })

  it('spreads "Similar properties" links: each stay links to the next stays in its destination', async () => {
    const f = fixture()
    const dest = f.live[0].destination
    const same = f.live.filter((p) => p.destination === dest).map((p) => p.id)
    if (same.length < 2) return
    const ids = (await similarProperties(f.env, same[0], 4)).map((c) => c.id)
    expect(ids).toContain(same[1])
  })

  it('does not use a custom SEO title that names the resort another way', async () => {
    const f = fixture()
    const p = f.live[0]
    f.db.prepare("UPDATE properties SET seo_title = 'Goldenrocks Kakkadampoyil | Luxury Resorts' WHERE id = ?").run(p.id)
    const html = await (await f.app.request(`http://localhost/stay/${defaultPublicSlug(p)}`, {}, f.env)).text()
    expect(html).not.toContain('Goldenrocks')
    expect(html).toMatch(/<title>[^<]*GS-\d{3}, [^<]+ · Go Sanchari<\/title>/)
  })

  it('masks distinctive short forms of a real name, but never ordinary words', () => {
    const dests = new Set(['munnar', 'vagamon', 'kakkadampoyil'])
    expect(nameCores('Goldenrocks Resort & Spa', dests)).toEqual(['Goldenrocks'])
    expect(nameCores('Ice Hills Vagamon', dests)).toEqual(['Ice Hills'])
    expect(nameCores('The Feel Munnar Resort & Spa', dests)).toEqual([])
    expect(nameCores('Green Valley Resort', dests)).toEqual([])
    expect(nameCores('Blanket Hotel & Spa', dests)).toEqual([])
    const m = buildMasker([{ id: 146, name: 'Goldenrocks Resort & Spa', slug: 'goldenrocks', destination: 'Kakkadampoyil', type: 'resort', stay_type: null, public_name: 'Kakkadampoyil Resort GS-146', public_slug: 'kakkadampoyil-resort-gs146', hide_terms: null } as any], ['Kakkadampoyil'])
    expect(m.mask('Book Goldenrocks Resort in Kakkadampoyil. Golden rocks and a green valley.')).toBe('Book Kakkadampoyil Resort GS-146 Resort in Kakkadampoyil. Golden rocks and a green valley.')
  })

  it('keeps destination listings indexable and filtered search results out of the index', async () => {
    const f = fixture()
    const d = await (await f.app.request('http://localhost/search?destination=Munnar', {}, f.env)).text()
    expect(d).not.toContain('name="robots"')
    const q = await (await f.app.request('http://localhost/search?q=pool&sort=price_asc', {}, f.env)).text()
    expect(q).toContain('name="robots" content="noindex"')
    expect(q).toContain('href="/stays">All stays A–Z</a>')
  })
})
