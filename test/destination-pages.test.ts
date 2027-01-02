// Destination landing pages (/destinations/<slug>): off until switched on, staff preview, redirects from the old
// search URL, SEO tags, sitemap, live categories, admin editing and analytics tracking.
import { describe, expect, it, vi } from 'vitest'
import { appFixture, jsonLd, metaContent, pngFile } from './helpers/app-fixture'
import { parseFaqText, stayCategories, contentBlocks } from '../src/lib/destination-pages'
import { analyticsPage, GA4_READINESS } from '../src/lib/analytics'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const SITE = 'https://gosanchari.test'

async function setup() {
  const f = appFixture()
  const admin = await f.user('admin', 'dest-admin@example.test')
  const munnar = f.db.prepare("SELECT * FROM destinations WHERE slug = 'munnar'").get() as any
  const enable = (extra: Record<string, unknown> = {}) => f.db.prepare(`UPDATE destinations SET page_enabled = 1, h1 = ?, tagline = ?, seo_title = ?, seo_description = ?, intro = ?, content = ?, faqs = ? WHERE id = ?`).run(
    extra.h1 ?? 'Discover Resorts in Munnar', 'Find your perfect hill-station getaway.', extra.seo_title ?? 'Munnar Resorts & Stays | Best Prices', 'Compare handpicked resorts in Munnar.',
    'Munnar is a hill station in Idukki.', '## When to visit\nSeptember to March is pleasant.\n\nMonsoon brings waterfalls.', JSON.stringify([{ q: 'How far is Munnar from Kochi?', a: 'About 130 km, a 4-hour drive.' }]), munnar.id)
  const liveCount = (f.db.prepare("SELECT COUNT(*) AS n FROM properties p WHERE status = 'live' AND destination LIKE '%Munnar%' AND EXISTS (SELECT 1 FROM rooms r WHERE r.property_id = p.id AND r.active = 1)").get() as any).n
  return { ...f, admin, munnar, enable, liveCount }
}

describe('destination landing pages', () => {
  it('stays off for visitors (normal search, no redirect, not in the sitemap) while staff can preview it noindex', async () => {
    const f = await setup()
    const off = await f.req('/destinations/munnar')
    expect(off.status).toBe(302)
    expect(off.headers.get('location')).toBe('/search?destination=Munnar')
    expect((await f.req('/search?destination=Munnar')).status).toBe(200)
    expect(await (await f.req('/sitemap.xml')).text()).not.toContain('/destinations/')
    const preview = await (await f.req('/destinations/munnar', { cookie: f.admin.cookie })).text()
    expect(preview).toContain('Preview: this page is off')
    expect(preview).toContain('name="robots" content="noindex')
    expect(preview).not.toContain('rel="canonical"')
    // A menu link to a place without a page goes to its search instead of breaking.
    expect((await f.req('/destinations/ooty')).headers.get('location')).toBe('/search?destination=ooty')
  })

  it('when live: own H1, editable SEO title/description, canonical, FAQs with FAQ schema, listings and WhatsApp enquiry', async () => {
    const f = await setup(); f.enable()
    const r = await f.req('/destinations/munnar')
    expect(r.status).toBe(200)
    const html = await r.text()
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1)
    expect(html).toContain('Discover Resorts in Munnar')
    expect(html).toContain('<title>Munnar Resorts &amp; Stays | Best Prices · Go Sanchari</title>')
    expect(metaContent(html, 'name', 'description')).toBe('Compare handpicked resorts in Munnar.')
    expect(html).toContain(`rel="canonical" href="${SITE}/destinations/munnar"`)
    expect(html).not.toContain('noindex')
    expect(html).toContain('<h3>When to visit</h3>')
    expect(html).toContain('How far is Munnar from Kochi?')
    const ld = jsonLd(html)
    expect(ld.find((x) => x['@type'] === 'FAQPage').mainEntity[0].name).toBe('How far is Munnar from Kochi?')
    expect(ld.find((x) => x['@type'] === 'BreadcrumbList').itemListElement[2].item).toBe(`${SITE}/destinations/munnar`)
    // Listings come from the live search: as many cards as live, priced stays in Munnar.
    expect(f.liveCount).toBeGreaterThan(0)
    expect(html).toContain(`Explore stays in Munnar <span class="muted">${f.liveCount} stay`)
    expect((html.match(/class="pcard-img"/g) ?? []).length).toBeGreaterThanOrEqual(f.liveCount)
    expect(html).toMatch(/href="https:\/\/wa\.me\/\d+\?text=[^"]*Munnar[^"]*"[^>]*data-wa="destination_page"/)
    expect(html).toContain('href="/enquiry?destination=Munnar"')
    // The quick search and filters keep using the existing search.
    expect(html).toContain('<input type="hidden" name="destination" value="Munnar, Kerala"/>')
    expect(html).toContain('AI Search')
    expect(html).toContain('href="/destinations/munnar?view=map"')
  })

  it('redirects the old destination search URL (with or without filters) and keeps filtered views out of the index', async () => {
    const f = await setup(); f.enable()
    const plain = await f.req('/search?destination=Munnar')
    expect(plain.status).toBe(301)
    expect(plain.headers.get('location')).toBe('/destinations/munnar')
    const filtered = await f.req('/search?destination=Munnar%2C+Kerala&guests=4&facility=pool')
    expect(filtered.headers.get('location')).toBe('/destinations/munnar?guests=4&facility=pool')
    const view = await (await f.req('/destinations/munnar?guests=4&facility=pool')).text()
    expect(view).toContain('name="robots" content="noindex')
    expect(view).not.toContain('rel="canonical"')
    // Another place chosen in the filters goes back through the normal search.
    expect((await f.req('/destinations/munnar?destination=Wayanad')).headers.get('location')).toBe('/search?destination=Wayanad')
    // Other destinations still use the search page.
    expect((await f.req('/search?destination=Wayanad')).status).toBe(200)
  })

  it('adds live pages to the sitemap and links them from the All stays page', async () => {
    const f = await setup(); f.enable()
    expect(await (await f.req('/sitemap.xml')).text()).toContain(`<loc>${SITE}/destinations/munnar</loc>`)
    expect(await (await f.req('/stays')).text()).toContain('href="/destinations/munnar"')
  })

  it('admin edits the page in Content → Destinations (banner upload, SEO fields, FAQs) and switches it on', async () => {
    const f = await setup()
    const list = await (await f.req('/admin/content', { cookie: f.admin.cookie })).text()
    expect(list).toContain(`href="/admin/destinations/${f.munnar.id}"`)
    expect(list).not.toContain('name="seo_title"')
    const editor = await (await f.req(`/admin/destinations/${f.munnar.id}`, { cookie: f.admin.cookie })).text()
    expect(editor).toContain('name="seo_title"')
    expect(editor).toContain('Preview page')
    const r = await f.req(`/admin/destinations/${f.munnar.id}`, { method: 'POST', cookie: f.admin.cookie, body: {
      name: 'Munnar', blurb: f.munnar.blurb, image: f.munnar.image, sort: '0', popular: '1', page_enabled: '1', banner: '', banner_upload: pngFile('banner.png'),
      h1: 'Discover Resorts in Munnar', tagline: 'Hills and tea', seo_title: 'Munnar Resorts', seo_description: 'Best Munnar stays.', intro: 'Intro', content: 'Guide',
      faqs: 'Q: Best time?\nA: September to March.\n\nQ: Empty answer\n',
    } })
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toContain(`/admin/destinations/${f.munnar.id}`)
    const row = f.db.prepare('SELECT * FROM destinations WHERE id = ?').get(f.munnar.id) as any
    expect(row.page_enabled).toBe(1)
    expect(row.banner).toMatch(/^destinations\/.+\.png$/)
    expect(f.media.has(row.banner)).toBe(true)
    expect(JSON.parse(row.faqs)).toEqual([{ q: 'Best time?', a: 'September to March.' }])
    const html = await (await f.req('/destinations/munnar')).text()
    expect(html).toContain('<title>Munnar Resorts · Go Sanchari</title>')
    expect(html).toContain(`/media/${row.banner}`)
    // The old short form (name/blurb only) does not wipe the landing page.
    await f.req(`/admin/destinations/${f.munnar.id}`, { method: 'POST', cookie: f.admin.cookie, body: { name: 'Munnar', blurb: 'x', image: '', sort: '0', popular: '1' } })
    expect((f.db.prepare('SELECT seo_title FROM destinations WHERE id = ?').get(f.munnar.id) as any).seo_title).toBe('Munnar Resorts')
  })

  it('tracks each destination page in GA4, including its filtered views', () => {
    const ready = { readiness: GA4_READINESS, policy: 'We use Google Analytics only with your consent.', origin: 'https://gosanchari.com', area: 'public', authenticated: false, status: 200 }
    expect(analyticsPage({ ...ready, path: '/destinations/munnar' })).toBe('/destinations/munnar')
    expect(analyticsPage({ ...ready, path: '/destinations/munnar', noindex: true })).toBe('/destinations/munnar')
    expect(analyticsPage({ ...ready, path: '/destinations/munnar', authenticated: true })).toBeUndefined()
  })
})

describe('destination page helpers', () => {
  it('builds stay categories from the listed stays only (never a category that is every stay or none)', () => {
    const row = (o: any) => ({ facilities: '[]', themes: '[]', type: 'resort', from_price: 6000, rating_avg: 4, photo: 'p.jpg', pet_friendly: 0, ...o })
    const cats = stayCategories([row({ facilities: '["pool"]', photo: 'pool.jpg' }), row({ themes: '["honeymoon"]', from_price: 3000 }), row({ type: 'villa' }), row({ private_pool: 1, family_friendly: 1, photo: 'pp.jpg' })] as any)
    expect(cats.map((c) => [c.key, c.count])).toEqual([['private_pool', 1], ['honeymoon', 1], ['family', 1], ['budget', 1], ['pool', 1], ['villa', 1]])
    expect(cats[0]).toMatchObject({ label: 'Private Pool Villas', query: 'private_pool=1', photo: 'pp.jpg' })
    expect(cats[3].note).toBe('under ₹4,000')
    // A stay type that is every stay is not a useful category.
    expect(stayCategories([row({}), row({}), row({})] as any).map((c) => c.key)).not.toContain('resort')
  })

  it('parses FAQ text and guide content safely', () => {
    expect(parseFaqText('Q: One?\nA: Yes.\nmore\nQ: Two?\nA: No.')).toEqual([{ q: 'One?', a: 'Yes. more' }, { q: 'Two?', a: 'No.' }])
    expect(contentBlocks('## Heading\nText <b>x</b>\n\nNext')).toEqual([{ h: 'Heading' }, { p: 'Text <b>x</b>' }, { p: 'Next' }])
  })
})

describe('destination page search wording and private pool filter', () => {
  it('filters stays with a private-pool room and never promises live availability', async () => {
    const f = appFixture()
    const room = f.db.prepare("SELECT r.id, p.id AS pid, p.destination FROM rooms r JOIN properties p ON p.id = r.property_id WHERE p.status = 'live' AND r.active = 1 ORDER BY p.id LIMIT 1").get() as any
    f.db.prepare(`UPDATE rooms SET facilities = '["private_pool"]' WHERE id = ?`).run(room.id)
    const html = await (await f.req('/search?private_pool=1')).text()
    expect(html).toContain('Private pool')
    expect(html).toContain('>1 stay · ')
    f.db.prepare("UPDATE destinations SET page_enabled = 1 WHERE slug = 'munnar'").run()
    const all = await (await f.req('/destinations/munnar')).text()
    expect(all).toContain('to check rates and request availability')
    expect(all).not.toContain('free rooms')
  })
})

describe('simplified filter panel', () => {
  it('renders the panel sections and turns its simple choices into clean filter URLs', async () => {
    const f = appFixture()
    const html = await (await f.req('/search')).text()
    for (const s of ['Budget per night', 'Stay type', 'Travelling with', '>Pool<', 'More filters', 'Show matching stays', 'form="search-form"']) expect(html).toContain(s)
    const r = await f.req('/search?destination=&checkIn=&checkOut=&guests=2&rooms=&priceMin=&priceMax=6000&type=&with=couple&pool=private&kw=&meal=&rating=')
    expect(r.status).toBe(302)
    expect(r.headers.get('location')).toBe('/search?guests=2&priceMax=6000&theme=honeymoon&private_pool=1')
    expect((await f.req('/search?with=family&pool=shared')).headers.get('location')).toBe('/search?facility=pool&family=1')
    // The chosen options show as selected on the result page.
    const page = await (await f.req('/search?theme=honeymoon&private_pool=1')).text()
    expect(page).toMatch(/value="couple" checked/)
    expect(page).toMatch(/value="private" checked/)
  })

  it('keeps a destination page on its own URL when its filters are applied', async () => {
    const f = appFixture()
    f.db.prepare("UPDATE destinations SET page_enabled = 1 WHERE slug = 'munnar'").run()
    const r = await f.req('/search?destination=Munnar%2C+Kerala&priceMin=&priceMax=&type=villa&with=&pool=')
    expect(r.headers.get('location')).toBe('/destinations/munnar?type=villa')
  })
})

describe('destination page layout', () => {
  it('has one compact search bar, stay types with different photos, listings next, and the intro in the travel guide', async () => {
    const f = appFixture()
    f.db.prepare("UPDATE destinations SET page_enabled = 1, intro = 'A long introduction about Munnar.', content = 'Guide text.' WHERE slug = 'munnar'").run()
    const html = await (await f.req('/destinations/munnar')).text()
    expect(html.match(/class="search-bar"/g)).toHaveLength(1)
    expect(html).toContain('✨ AI Search')
    expect(html).not.toContain('class="ai-search search-top"')
    const types = html.indexOf('Explore by stay type'), list = html.indexOf('Explore stays in Munnar'), guide = html.indexOf('Munnar travel guide')
    expect(types).toBeGreaterThan(0)
    expect(list).toBeGreaterThan(types)
    // The introduction is still on the page for Google, but in the travel guide below the listings.
    const intro = html.indexOf('A long introduction about Munnar.')
    expect(intro).toBeGreaterThan(guide)
    expect(guide).toBeGreaterThan(list)
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1)
  })
})

describe('tile photos', () => {
  it('picks a fitting photo per tile and never repeats one', async () => {
    const { tilePhotos } = await import('../src/lib/destination-pages')
    const cats = [{ key: 'private_pool', ids: [1, 2] }, { key: 'honeymoon', ids: [1, 2] }, { key: 'family', ids: [1] }] as any
    const photos = [{ property_id: 1, r2_key: 'a-facade', category: 'facade' }, { property_id: 1, r2_key: 'a-pool', category: 'pool' }, { property_id: 2, r2_key: 'b-room', category: 'room' }, { property_id: 1, r2_key: 'a-common', category: 'common' }]
    expect(tilePhotos(cats, photos).map((c: any) => c.photo)).toEqual(['a-pool', 'b-room', 'a-common'])
  })
})
