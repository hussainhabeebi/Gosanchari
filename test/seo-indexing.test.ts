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
import { savePrivacy } from '../src/routes/admin-properties'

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

describe('Search with dates on a large catalogue (Search Console 5xx)', () => {
  it('works with more than 100 priced stays (D1 allows at most 100 bound values per query)', async () => {
    const f = fixture()
    const inner = f.env.DB
    f.env.DB = { prepare(sql: string) {
      const st = inner.prepare(sql); const bind = st.bind
      st.bind = (...v: any[]) => { if (v.length > 100) throw new Error(`D1_ERROR: too many SQL variables (${v.length})`); return bind(...v) }
      return st
    } }
    const addP = f.db.prepare("INSERT INTO properties (slug, name, type, destination, status, weekend_nights) VALUES (?, ?, 'resort', 'Munnar', 'live', '5,6')")
    const addR = f.db.prepare("INSERT INTO rooms (property_id, name, base_rate, capacity, units, active) VALUES (?, 'Deluxe', 4000, 3, 2, 1)")
    for (let i = 0; i < 130; i++) addR.run(Number(addP.run(`bulk-${i}`, `Bulk Resort ${i}`).lastInsertRowid))
    for (const q of ['checkIn=2030-01-10&checkOut=2030-01-12&facility=pool&sort=recommended', 'checkIn=2030-01-10&checkOut=2030-01-11&guests=2&sort=recommended&view=map', 'checkIn=2020-01-10&checkOut=2020-01-11']) {
      const res = await f.app.request('http://localhost/search?' + q, {}, f.env)
      expect(res.status, q).toBe(200)
    }
  })
})

describe('Old stay addresses (Search Console 404s)', () => {
  it('sends an old public URL and admin-listed old addresses to the stay with a 301', async () => {
    const f = fixture()
    const p = f.live[0]
    f.db.prepare("UPDATE properties SET public_slug = 'tea-hill-stay-gs1' WHERE id = ?").run(p.id)
    f.db.prepare("INSERT INTO stay_redirects (old_slug, property_id) VALUES ('the-gramere-resort-vagamon', ?)").run(p.id)
    for (const old of ['the-gramere-resort-vagamon', defaultPublicSlug(p), 'anything-else-gs' + p.id]) {
      const res = await f.app.request(`http://localhost/stay/${old}?guests=2`, { redirect: 'manual' }, f.env)
      expect(res.status, old).toBe(301)
      expect(res.headers.get('location')).toBe('/stay/tea-hill-stay-gs1?guests=2')
    }
    expect((await f.app.request('http://localhost/stay/never-existed-vagamon', { redirect: 'manual' }, f.env)).status).toBe(404)
  })

  it('records the previous public URL when it changes, and saves the admin old web addresses', async () => {
    const f = fixture()
    const p = f.live[0]
    const c: any = { env: f.env, get: (k: string) => (k === 'user' ? { id: 1, role: 'admin' } : undefined) }
    const row = () => f.db.prepare('SELECT * FROM properties WHERE id = ?').get(p.id) as any
    await savePrivacy(c, { public_name: 'Tea Hill Stay', public_slug: 'tea-hill-stay', hide_terms: '' } as any, row())
    await savePrivacy(c, { public_name: 'Tea Hill Stay', public_slug: 'tea-hill-retreat', hide_terms: '',
      old_urls: 'https://gosanchari.com/stay/the-gramere-resort-vagamon?guests=2\nhttp://gosanchari.com/stay/le-crown-vagamon/\n' + p.slug } as any, row())
    const olds = (f.db.prepare('SELECT old_slug FROM stay_redirects WHERE property_id = ? ORDER BY old_slug').all(p.id) as any[]).map((r) => r.old_slug)
    expect(olds).toEqual(['le-crown-vagamon', 'tea-hill-stay', 'the-gramere-resort-vagamon'])
    const res = await f.app.request('http://localhost/stay/tea-hill-stay', { redirect: 'manual' }, f.env)
    expect(res.headers.get('location')).toBe('/stay/tea-hill-retreat')
  })

  it('also hides the name a resort was first added with (kept in its internal URL)', () => {
    const m = buildMasker([{ id: 146, name: 'Golden Rock Retreat', slug: 'goldenrocks-resort-kakkadampoyilkozhikode', destination: 'Kakkadampoyil,Kozhikode', type: 'resort', stay_type: null, public_name: 'Kakkadampoyil Resort GS-146', public_slug: 'kakkadampoyil-resort-gs146', hide_terms: '' } as any], ['Kakkadampoyil,Kozhikode'])
    expect(m.mask('Where is Goldenrocks located?')).toBe('Where is Kakkadampoyil Resort GS-146 located?')
    expect(nameCores('Goldenrocks Resort Kakkadampoyil', new Set(['kakkadampoyil,kozhikode']))).toEqual(['Goldenrocks'])
  })
})
