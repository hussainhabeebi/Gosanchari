// @ts-expect-error Test runtime uses Node 24; app types intentionally target Workers.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Node filesystem is used only by the local test fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyNameMask, buildMasker, bustMasker, canSeeRealNames, defaultPublicName, defaultPublicSlug, nameMatchSql, roundCoord, stripJpegMetadata } from '../src/lib/privacy'
import { publicSitemap } from '../src/lib/seo'
import { publicRoutes } from '../src/routes/public'

const row = (over: Partial<Parameters<typeof buildMasker>[0][number]> = {}) => ({
  id: 14, name: 'Misty Hills Resort', slug: 'misty-hills-resort-munnar', destination: 'Munnar', type: 'resort',
  public_name: 'Munnar Resort GS-014', public_slug: 'munnar-resort-gs14', hide_terms: 'Misty Hills\nmistyhills.in', ...over,
})

describe('name masker', () => {
  const m = buildMasker([row()], ['Munnar'])

  it('replaces the real name, any case, with the alias', () => {
    expect(m.mask('Stay at Misty Hills Resort. MISTY HILLS RESORT is lovely.')).toBe('Stay at Munnar Resort GS-014. Munnar Resort GS-014 is lovely.')
  })
  it('hides the extra words and the website', () => {
    expect(m.mask('Book on mistyhills.in or ask Misty Hills')).toBe('Book on Munnar Resort GS-014 or ask Munnar Resort GS-014')
  })
  it('handles HTML-escaped and URL-encoded forms', () => {
    const amp = buildMasker([row({ name: "Joe's Tea & Stay", hide_terms: '' })])
    expect(amp.mask('<h1>Joe&#39;s Tea &amp; Stay</h1>')).toBe('<h1>Munnar Resort GS-014</h1>')
    expect(m.mask('https://wa.me/91?text=quote%20for%20Misty%20Hills%20Resort')).toBe('https://wa.me/91?text=quote%20for%20Munnar%20Resort%20GS-014')
  })
  it('rewrites stay links to the public URL', () => {
    expect(m.mask('<a href="/stay/misty-hills-resort-munnar?x=1">')).toBe('<a href="/stay/munnar-resort-gs14?x=1">')
    expect(m.mask('/stay/misty-hills-resort-munnar-2')).toBe('/stay/misty-hills-resort-munnar-2')
  })
  it('does not touch longer words or destination names', () => {
    expect(m.mask('Misty Hillsborough in Munnar')).toBe('Misty Hillsborough in Munnar')
    const dest = buildMasker([row({ name: 'Munnar', hide_terms: 'abc' })], ['Munnar'])
    expect(dest.mask('Trip to Munnar, abc')).toBe('Trip to Munnar, abc')
  })
  it('turns the alias back into the real name for form posts', () => {
    expect(m.unmask('Resort: munnar resort gs-014')).toBe('Resort: Misty Hills Resort')
  })
  it('defaults and helpers', () => {
    expect(defaultPublicName({ id: 7, destination: 'Vagamon', type: 'villa', stay_type: null })).toBe('Vagamon Villa GS-007')
    expect(defaultPublicSlug({ id: 7, destination: 'Alleppey Backwaters', type: 'houseboat', stay_type: null })).toBe('alleppey-backwaters-houseboat-gs7')
    expect(roundCoord(10.08889)).toBe(10.09)
    expect(canSeeRealNames({ role: 'admin' })).toBe(true)
    expect(canSeeRealNames({ role: 'manager' })).toBe(false)
    expect(canSeeRealNames(null)).toBe(false)
    // Non-admins search the alias (and the property code), never the real name column on its own.
    expect(nameMatchSql(false)).toMatch(/^\(COALESCE\(p\.public_name, p\.name\) \|\| .*\) LIKE \?$/)
    expect(nameMatchSql(false)).not.toMatch(/\(p\.name \|\|/)
    expect(nameMatchSql(true)).toContain("p.name || ' ' || COALESCE(p.public_name, '')")
    expect(nameMatchSql(false).match(/\?/g)).toHaveLength(1)
  })
})

describe('JPEG metadata', () => {
  it('drops EXIF/XMP and keeps the image data', () => {
    const seg = (marker: number, body: number[]) => [0xff, marker, 0, body.length + 2, ...body]
    const jpeg = new Uint8Array([0xff, 0xd8, ...seg(0xe0, [1, 2]), ...seg(0xe1, [9, 9, 9]), ...seg(0xfe, [7]), 0xff, 0xda, 5, 6, 0xff, 0xd9])
    const out = stripJpegMetadata(jpeg)
    expect([...out]).toEqual([0xff, 0xd8, ...seg(0xe0, [1, 2]), 0xff, 0xda, 5, 6, 0xff, 0xd9])
  })
  it('leaves other files alone', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    expect(stripJpegMetadata(png)).toBe(png)
  })
})

function fixture(role: string | null) {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  // Seed data runs after the migration: give every property its alias the same way the migration does.
  db.exec(readFileSync('migrations/0036_name_privacy.sql', 'utf8').replace(/ALTER TABLE[^;]+;/g, '').replace(/CREATE UNIQUE INDEX[^;]+;/g, ''))
  const property = db.prepare("SELECT * FROM properties WHERE status='live' AND lat IS NOT NULL ORDER BY id LIMIT 1").get() as { id: number; slug: string; name: string; public_name: string; public_slug: string; lat: number; address: string | null }
  const DB = { prepare(sql: string) {
    let values: any[] = []
    const statement = { bind(...v: any[]) { values = v; return statement }, async all() { return { results: db.prepare(sql).all(...values) } }, async first() { return db.prepare(sql).get(...values) ?? null }, async run() { db.prepare(sql).run(...values); return {} } }
    return statement
  } }
  const env: any = { DB, KV: { async get() { return null }, async put() {} }, SITE_URL: 'http://localhost', TURNSTILE_SITE_KEY: '', ENVIRONMENT: 'development' }
  const app = new Hono<any>()
    .use('*', async (c, next) => { c.set('user', role ? { id: 1, role, name: 'X' } : null); await next() })
    .use('*', applyNameMask)
    .get('/sitemap.xml', publicSitemap)
    .route('/', publicRoutes)
  return { property, env, app }
}

describe('stay page', () => {
  beforeEach(() => bustMasker())

  it('every property gets a unique alias and public URL', () => {
    const { property } = fixture(null)
    expect(property.public_name).toMatch(/GS-\d{3}$/)
    expect(property.public_slug).toMatch(/-gs\d+$/)
    expect(property.public_name).not.toBe(property.name)
  })

  it('guests see only the alias, the public URL and the area', async () => {
    const { property, env, app } = fixture(null)
    const res = await app.request(`/stay/${property.public_slug}`, {}, env)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain(property.public_name)
    expect(html.toLowerCase()).not.toContain(property.name.toLowerCase())
    expect(html).not.toContain(`/stay/${property.slug}`)
    expect(html).not.toContain(`data-lat="${property.lat}"`)
    expect(html).toContain('data-approx="1"')
    expect(html).not.toContain('Open in Google Maps')
  })

  it('non-admin staff are masked too; admins see the real name and exact pin', async () => {
    const staff = fixture('manager')
    const staffHtml = await (await staff.app.request(`/stay/${staff.property.slug}`, {}, staff.env)).text()
    expect(staffHtml.toLowerCase()).not.toContain(staff.property.name.toLowerCase())
    bustMasker()
    const admin = fixture('admin')
    const adminHtml = await (await admin.app.request(`/stay/${admin.property.slug}`, {}, admin.env)).text()
    expect(adminHtml).toContain(admin.property.name.replace(/&/g, '&amp;').replace(/'/g, '&#39;'))
    expect(adminHtml).toContain(`data-lat="${admin.property.lat}"`)
  })

  it('the sitemap lists public URLs only', async () => {
    const { property, env, app } = fixture(null)
    const xml = await (await app.request('/sitemap.xml', {}, env)).text()
    expect(xml).toContain(`/stay/${property.public_slug}`)
    expect(xml).not.toContain(`/stay/${property.slug}<`)
  })
})
