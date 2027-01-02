import { setCookie } from 'hono/cookie'
import { propertyMetaDescription, travelAgencySchema } from '../lib/seo'
import { faqSchema, photoAlt, readFaqs } from '../lib/property-seo'
import { PolicyContent } from '../views/policy-content'
import { AboutContent } from '../views/about-content'
import { DEFAULT_ABOUT } from '../lib/settings'
import { recommendedIds } from '../lib/recommended'
import { matchingDestinations, publicDestinations, type PublicDestination } from '../lib/public-destinations'
import { catalogEntryFor, destinationFaqs, tilePhotos, destinationPageBySlug, destinationPath, enabledDestinationPages, stayCategories, type DestinationPage } from '../lib/destination-pages'
import { PUBLIC_POST_SQL } from '../lib/blog'
import { LandingBottom, LandingTop, LandingTypes, type LandingExtras } from '../views/destination-page'
import { BALANCE_STATEMENT, QuotationPayment } from '../lib/quotation-payment'
import { gstLabel, quotationInclusions } from '../lib/quotation-pricing'
// Public pages (1–9) and the public quotation link (14).

import { roomNames, roomsLabel, extraRoomsOf, totalRooms } from '../lib/quote-rooms'
import { Hono, type Context } from 'hono'
import { extrasLabel, COVER_ORDER, COVER_PHOTO_SQL, dining as readDining, PHOTO_CATEGORIES, POLICY_FIELDS, policies as readPolicies, ROOM_AMENITIES, STAY_TYPES, stayTypeLabel, THEMES, videoEmbedUrl } from '../lib/catalog'
import type { AppEnv } from '../env'
import { page } from '../views/layout'
import { AiNote, AmenityList, CapacityFacts, Empty, Field, jsonScript, LeafletHead, PlanNote, PropertyCard, Select, Stars, Turnstile } from '../views/components'
import { all, first, ID_LIST, loadPricingMany, logActivity, notifyStaff, run } from '../lib/db'
import { displayRate, type DisplayRate } from '../lib/room-display-rates'
import { cardsByIds, closeMatches, destinations, featuredCards, searchProperties, similarProperties, smartSearch } from '../lib/properties'
import { FACILITIES, filtersFromQuery, filtersToParams, MEAL_PLANS, PROPERTY_TYPES, type SearchFilters } from '../lib/search'
import { getContent, getSettings } from '../lib/settings'
import { propertyQA } from '../lib/assist'
import { mediaUrl, verifyTurnstile } from '../lib/integrations'
import { rateLimit } from '../lib/auth'
import { priceStay } from '../lib/bookings'
import type { PropertyCard as PropertyCardRow, NearbyPlace, PhotoRow, PropertyRow, QuotationRow, QuoteOptionRow, ReviewRow, RoomRow } from '../lib/types'
import { fmtDate, fmtShortDate, int, isDate, money, nightsBetween, normalizePhone, nowIso, parseJson, str, todayIST } from '../lib/util'
import { clientIp, form, redirectMsg } from './helpers'
import { createEnquiry } from '../lib/enquiries'
import { homePlanDestinations } from './package-builder'
import { channelFromReferer, enquiryChannel, gaIds, metaIds, recordAttribution } from '../lib/attribution'
import { canSeeRealNames, defaultPublicName, defaultPublicSlug, idFromDefaultSlug, idFromPropertyCode, maskNames, propertyCode, roundCoord, stripJpegMetadata } from '../lib/privacy'

export const publicRoutes = new Hono<AppEnv>()

const NEARBY_ICONS: Record<string, string> = { railway: '🚆', airport: '✈️', bus: '🚌', hospital: '🏥', atm: '🏧', shopping: '🛍', restaurant: '🍽', beach: '🏖', waterfall: '💧', viewpoint: '🌄', attraction: '📍' }

async function savedIds(c: { env: AppEnv['Bindings']; get: (k: 'user') => AppEnv['Variables']['user'] }): Promise<Set<number>> {
  const u = c.get('user')
  if (!u) return new Set()
  const rows = await all<{ property_id: number }>(c.env, 'SELECT property_id FROM wishlist WHERE user_id = ?', u.id)
  return new Set(rows.map((r) => r.property_id))
}


// ---------- 1. Home ----------
// Homepage banners (1774 x 887 WebP in public/design). New file names for new banners, so cached copies are not reused.
const HOME_SLIDES = [
  { image: 'home-hero-premium-stay.webp', text: 'Escape, relax, rejuvenate — experience a premium stay at our exclusive properties' },
  { image: 'home-hero-blissful-moments.webp', text: 'Make your favourite moments more blissful' },
]

publicRoutes.get('/', async (c) => {
  const [content, settings, featured, offers, saved] = await Promise.all([
    getContent(c.env),
    getSettings(c.env),
    featuredCards(c.env, 6),
    all<{ code: string; title: string; description: string; discount_type: string; discount_value: number; valid_to: string }>(
      c.env,
      'SELECT code, title, description, discount_type, discount_value, valid_to FROM coupons WHERE active = 1 AND public = 1 AND valid_to >= ? AND valid_from <= ? ORDER BY valid_to LIMIT 3',
      todayIST(), todayIST(),
    ),
    savedIds(c),
  ])
  const planDests = settings.package_builder.enabled ? await homePlanDestinations(c.env, settings.images_transform) : []
  const recommended = await cardsByIds(c.env, recommendedIds(content.recommended_property_ids))
  const reviewIds = content.featured_review_ids
  const reviews = reviewIds.length
    ? await all<ReviewRow & { property_name: string; slug: string }>(c.env, `SELECT r.*, p.name AS property_name, p.slug FROM reviews r JOIN properties p ON p.id = r.property_id WHERE r.status = 'approved' AND r.id IN (${reviewIds.map(() => '?').join(',')})`, ...reviewIds)
    : await all<ReviewRow & { property_name: string; slug: string }>(c.env, "SELECT r.*, p.name AS property_name, p.slug FROM reviews r JOIN properties p ON p.id = r.property_id WHERE r.status = 'approved' AND r.rating >= 4 AND length(r.body) > 40 ORDER BY r.id DESC LIMIT 4")
  const today = todayIST()

  return page(c, { title: 'Kerala Stays, Resorts & Holiday Enquiries', description: 'Find stays in Munnar, Vagamon and across Kerala with Go Sanchari. Compare properties, explore rooms and send an enquiry for a personalised offer.', canonical: c.env.SITE_URL + '/', head: jsonScript('business-schema', travelAgencySchema(c.env.SITE_URL, settings.business), 'application/ld+json') }, (
    <>
      <section class="hero reference-hero home-search-hero">
        <div class="home-hero-slider" data-home-hero-slider role="region" aria-roledescription="carousel" aria-label="Go Sanchari highlights">
          <div class="home-hero-slides">
            {HOME_SLIDES.map((slide, index) => <div class={`home-hero-slide${index === 0 ? ' is-active' : ''}`} data-hero-slide aria-hidden={index !== 0} role="group" aria-roledescription="slide" aria-label={`${index + 1} of ${HOME_SLIDES.length}`}>
              <img src={`/design/${slide.image}`} alt={slide.text} width="1774" height="887" loading={index === 0 ? 'eager' : 'lazy'} fetchpriority={index === 0 ? 'high' : 'low'} decoding="async" />
            </div>)}
          </div>
          <div class="home-hero-controls">
            <button type="button" data-hero-prev aria-label="Previous banner">←</button>
            <button type="button" data-hero-next aria-label="Next banner">→</button>
          </div>
          <button type="button" class="home-hero-pause" data-hero-pause aria-pressed="false">Pause slideshow</button>
        </div>
        <div class="wrap">
          <div class="hero-copy"><span class="eyebrow">EXPLORE · STAY · UNWIND</span><h1>Discover Kerala,<em>Your Way</em></h1><p>Handpicked stays, scenic destinations and unforgettable<br /> experiences across Kerala.</p></div>
          <form class="searchbox reference-search" method="get" action="/search" data-stay-search>
            <div class="field destination-autocomplete" data-destination-autocomplete>
              <label class="field-label" for="home-destination">⌖ Resort, place or destination</label>
              <input id="home-destination" name="destination" type="text" maxlength={100} placeholder="Search resort name, place or destination" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="destination-options" aria-expanded="false" />
              <div id="destination-options" class="destination-options" role="listbox" aria-label="Destinations and stays" hidden></div>
              <span class="sr-only" role="status" data-destination-status></span>
            </div>
            <Field label="▣ Check-in"><input type="date" name="checkIn" min={today} /></Field>
            <Field label="▣ Check-out"><input type="date" name="checkOut" min={today} /></Field>
            <details class="guest-picker"><summary><span class="field-label">♙ Guests</span><strong data-guest-summary>2 Adults, 0 Kids</strong></summary><div class="guest-panel"><Field label="Adults"><input name="guests" type="number" min="1" max="40" value="2" /></Field><Field label="Children"><input name="children" type="number" min="0" max="20" value="0" /></Field></div></details>
            <button class="btn find-stay">⌕ &nbsp; Find My Stay</button>
          </form>
          <div class="trust-strip"><span>✦ <strong>Best Price Guarantee</strong><small>Unbeatable Deals</small></span><span>♧ <strong>24/7 Support</strong><small>We're always here</small></span><span>◇ <strong>Trusted Partner</strong><small>Verified Resorts</small></span><span>★ <strong>Curated Experiences</strong><small>Handpicked Stays</small></span></div>
        </div>
      </section>
      <section class="wrap section popular-stays">
        <div class="row-between"><div><h2>Popular <span>Stays</span></h2><p class="muted">Handpicked stays for your perfect getaway</p></div><a class="btn btn-outline" href="/search">View All Stays →</a></div>
        <div class="stay-carousel"><button type="button" class="carousel-arrow" data-carousel="-1" aria-label="Previous stays">←</button><div class="grid grid-4" data-stay-track>{featured.map((p) => <PropertyCard p={p} saved={saved.has(p.id)} transform={settings.images_transform} />)}</div><button type="button" class="carousel-arrow" data-carousel="1" aria-label="Next stays">→</button></div>
      </section>
      {recommended.length > 0 && <section class="wrap section popular-stays recommended-properties" aria-labelledby="recommended-heading">
        <div class="row-between"><h2 id="recommended-heading">Recommended <span>Properties</span></h2></div>
        <div class="stay-carousel">
          {recommended.length > 1 && <button type="button" class="carousel-arrow" data-carousel="-1" aria-label="Previous recommended properties" aria-controls="recommended-track">←</button>}
          <div class="grid grid-4" data-stay-track id="recommended-track" role="group" aria-label="Recommended properties" tabindex={0}>{recommended.map(p => <PropertyCard p={p} saved={saved.has(p.id)} transform={settings.images_transform} />)}</div>
          {recommended.length > 1 && <button type="button" class="carousel-arrow" data-carousel="1" aria-label="Next recommended properties" aria-controls="recommended-track">→</button>}
        </div>
      </section>}
      {planDests.length > 0 && (
        <section class="wrap home-plan" aria-labelledby="home-plan-title">
          <form class="home-plan-card" method="get" action="/plan">
            <h2 id="home-plan-title">Build your own <em>Kerala package</em></h2>
            <p>Pick destinations, stays, a cab and sightseeing — see your trip and an instant estimate in minutes.</p>
            <div class="home-plan-dests" role="group" aria-label="Choose destinations">
              {planDests.map((d) => (
                <label class="home-plan-dest"><input type="checkbox" name="d" value={d.name} /><img src={d.image} data-fallback={d.fallback} alt="" loading="lazy" width="132" height="168" /><span class="home-plan-name"><strong>{d.name}</strong><small>{d.stays} {d.stays === 1 ? 'stay' : 'stays'}</small></span></label>
              ))}
            </div>
            <div class="home-plan-row">
              <label class="home-plan-field"><span>Check-in</span><input type="date" name="in" min={today} /></label>
              <label class="home-plan-field"><span>Check-out</span><input type="date" name="out" min={today} /></label>
              <label class="home-plan-field"><span>Adults</span><select name="adults">{Array.from({ length: 20 }, (_, i) => <option value={i + 1} selected={i === 1}>{i + 1} {i ? 'Adults' : 'Adult'}</option>)}</select></label>
              <button class="btn find-stay home-plan-go">Start Building My Trip →</button>
            </div>
          </form>
        </section>
      )}
      <div class="wrap home-ai-insights">
          <div class="hero-ai-priority" id="ai-search">
            <div class="hero-ai-heading"><span class="ai-badge">AI</span><strong>AI Search</strong><span>Describe your perfect escape</span></div>
            <form class="ai-search priority-ai-form" method="get" action="/search" role="search">
              <label for="hero-ai-query" class="sr-only">Describe your stay</label><input id="hero-ai-query" name="ai" maxlength={200} required placeholder="A peaceful stay in Munnar for 2, with a pool, under ₹8,000" />
              <button class="btn find-stay">Find with AI →</button>
            </form>
            <div class="ai-example-chips" aria-label="Try a search">{['Munnar for 2 with a pool', 'Family stay in Wayanad under ₹6000', 'Alleppey houseboat for 4'].map((example) => <a href={`/search?ai=${encodeURIComponent(example)}`}>{example}</a>)}</div>
          </div>
      </div>

      {(offers.length > 0 || content.banners.length > 0) && (
        <section class="wrap section">
          <div class="offer-strip">
            {content.banners.map((b) => (
              <a class="offer" href={b.link}><strong>{b.title}</strong><span>{b.text}</span></a>
            ))}
            {offers.map((o) => (
              <a class="offer" href="/offers">
                <strong>{o.title || (o.discount_type === 'pct' ? `${o.discount_value}% off` : `${money(o.discount_value)} off`)}</strong>
                <span>Mention <code>{o.code}</code> in your enquiry · till {fmtDate(o.valid_to)}</span>
              </a>
            ))}
          </div>
        </section>
      )}

      {reviews.length > 0 && (
        <section class="wrap section">
          <h2>What guests say</h2>
          <div class="grid grid-4">
            {reviews.slice(0, 4).map((r) => (
              <blockquote class="card review-card">
                <div class="stars">{'★'.repeat(r.rating)}</div>
                <p>“{r.body.slice(0, 220)}{r.body.length > 220 ? '…' : ''}”</p>
                <footer class="muted small">— {r.guest_name}, <a href={`/stay/${r.slug}`}>{r.property_name}</a></footer>
              </blockquote>
            ))}
          </div>
        </section>
      )}
    </>
  ))
})

// Only public labels are returned, never property records or private pricing.
publicRoutes.get('/api/public/destinations', async (c) => {
  const catalog = await publicDestinations(c.env)
  return c.json(matchingDestinations(catalog, (c.req.query('q') || '').slice(0, 100)).slice(0, 8).map(d => d.label))
})

// Hero suggestions: destinations plus matching live stays (name, place and page link only; never rates or owner data).
publicRoutes.get('/api/public/suggest', async (c) => {
  const q = (c.req.query('q') || '').replace(/\s+/g, ' ').trim().slice(0, 80)
  const catalog = await publicDestinations(c.env)
  const destinationsFound = matchingDestinations(catalog, q).slice(0, q ? 5 : 8).map(d => d.label)
  let stays: { name: string; destination: string; slug: string }[] = []
  if (q.length >= 2) {
    const words = q.split(' ').slice(0, 5)
    // Public name, code and destination only: matching the real name or address would reveal which alias hides
    // it. Admins and Data Entry also match the real name.
    const real = canSeeRealNames(c.get('user'))
    const where = words.map(w => `(COALESCE(p.public_name, '') LIKE ? ESCAPE '\\' OR p.destination LIKE ? ESCAPE '\\'${idFromPropertyCode(w) ? ' OR p.id = ?' : ''}${real ? " OR p.name LIKE ? ESCAPE '\\'" : ''})`).join(' AND ')
    const binds = words.flatMap(w => { const like = `%${w.replace(/[\\%_]/g, m => '\\' + m)}%`; const id = idFromPropertyCode(w); return [like, like, ...(id ? [id] : []), ...(real ? [like] : [])] })
    const rows = await all<{ id: number; name: string; destination: string; slug: string; type: string; stay_type: string | null; public_slug: string | null }>(c.env, `SELECT p.id, p.name, p.destination, p.slug, p.type, p.stay_type, p.public_slug FROM properties p WHERE p.status = 'live' AND ${where} ORDER BY (COALESCE(p.public_name, '') LIKE ? ESCAPE '\\') DESC, p.featured DESC, p.rating_avg DESC, p.name LIMIT 6`, ...binds, `${q.replace(/[\\%_]/g, m => '\\' + m)}%`)
    // JSON slugs are not rewritten by the name mask: guests get the public URL, never the real one.
    stays = rows.map((r) => ({ name: r.name, destination: r.destination, slug: real ? r.slug : r.public_slug?.trim() || defaultPublicSlug(r) }))
  }
  c.header('Cache-Control', 'public, max-age=60')
  return c.json({ destinations: destinationsFound, stays })
})

// ---------- 2. Search results ----------
publicRoutes.get('/search', (c) => searchPage(c))

// Destination landing page: the same search with the destination fixed, plus editable SEO copy. Off until switched
// on in Admin → Content (staff can preview it, noindex); a visitor to a page that is off goes to the normal search.
publicRoutes.get('/destinations/:slug', async (c) => {
  const slug = c.req.param('slug').toLowerCase()
  const [row, catalog] = await Promise.all([destinationPageBySlug(c.env, slug), publicDestinations(c.env)])
  const user = c.get('user')
  const staff = !!user && user.role !== 'guest'
  const entry = row ? catalogEntryFor(catalog, row.name) : undefined
  if (!row || !entry || (!row.page_enabled && !staff)) {
    if (!/^[a-z0-9-]{2,60}$/.test(slug)) return c.notFound()
    // Not a page (yet): the normal search for that place, so menu links never break.
    return c.redirect(`/search?destination=${encodeURIComponent(row?.name ?? slug.replace(/-/g, ' '))}`, 302)
  }
  if (c.req.path !== destinationPath(row.slug)) return c.redirect(destinationPath(row.slug) + new URL(c.req.url).search, 301)
  // A different destination chosen in the filters: the normal search decides where it belongs.
  if (c.req.query('destination') !== undefined) return c.redirect('/search' + new URL(c.req.url).search, 302)
  return searchPage(c, { page: row, entry, preview: !row.page_enabled })
})

/** The switched-on destination page for a search destination label ("Munnar, Kerala"), if any. */
async function landingFor(env: AppEnv['Bindings'], catalog: PublicDestination[], label: string): Promise<DestinationPage | undefined> {
  return (await enabledDestinationPages(env)).find((d) => catalogEntryFor(catalog, d.name)?.label === label)
}

type Landing = { page: DestinationPage; entry: PublicDestination; preview: boolean }

/** Live data for a destination page: every live stay there (count, categories, top rated), blog posts, other pages. */
async function landingExtras(c: Context<AppEnv>, landing: Landing, f: SearchFilters, unfiltered: PropertyCardRow[] | undefined, aliases: string[], realNames: boolean): Promise<LandingExtras> {
  const name = landing.page.name
  const like = `%${name.replace(/[\\%_]/g, (m) => '\\' + m)}%`
  const [rows, posts, others, settings] = await Promise.all([
    unfiltered && unfiltered.length < 60 ? unfiltered : searchProperties(c.env, { destination: f.destination, sort: 'recommended' }, 300, false, aliases, realNames),
    all<{ title: string; slug: string }>(c.env, `SELECT b.title, b.slug FROM blog_posts b WHERE ${PUBLIC_POST_SQL} AND (b.title LIKE ? ESCAPE '\\' OR b.excerpt LIKE ? ESCAPE '\\' OR b.content_html LIKE ? ESCAPE '\\') ORDER BY b.published_at DESC, b.id DESC LIMIT 4`, todayIST(), like, like, like),
    enabledDestinationPages(c.env),
    getSettings(c.env),
  ])
  // Six stay-type tiles, each with a different photo that suits it (a pool photo for Private Pool Villas, …).
  const cats = stayCategories(rows).slice(0, 6)
  const tileIds = [...new Set(cats.flatMap((k) => (k.ids ?? []).slice(0, 12)))]
  const photos = tileIds.length ? await all<{ property_id: number; r2_key: string; category: string }>(c.env,
    `SELECT property_id, r2_key, category FROM property_photos WHERE property_id IN (${ID_LIST}) AND media_type = 'image' AND r2_key != '' ORDER BY sort, id`, JSON.stringify(tileIds)) : []
  return {
    count: rows.length,
    categories: tilePhotos(cats, photos),
    top: rows.filter((r) => r.rating_count > 0).sort((a, b) => b.rating_avg - a.rating_avg || b.rating_count - a.rating_count).slice(0, 6),
    posts,
    others: others.filter((o) => o.id !== landing.page.id),
    banner: landing.page.banner || landing.page.image,
    faqs: destinationFaqs(landing.page),
    whatsapp: settings.business.whatsapp,
    packageBuilder: !!settings.package_builder?.enabled,
    transform: !!settings.images_transform,
    site: c.env.SITE_URL,
  }
}

async function searchPage(c: Context<AppEnv>, landing?: Landing) {
  const exactLocation = canSeeRealNames(c.get('user'))
  const aiText = c.req.query('ai')?.trim().slice(0, 200)
  if (aiText && aiText !== '0') {
    if (!(await rateLimit(c.env, `ai-search:${clientIp(c)}`, 30, 3600))) return redirectMsg(c, '/search', { err: 'Too many searches, please use the filters.' })
    const { filters } = await smartSearch(c.env, aiText)
    const p = filtersToParams(filters)
    p.set('understood', aiText)
    return c.redirect('/search?' + p.toString())
  }
  const settings = await getSettings(c.env)
  const q = c.req.queries()
  const flat: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(q)) flat[k] = v.length > 1 ? v : v[0]
  const f: SearchFilters = filtersFromQuery(flat)
  f.sort ??= 'recommended'
  const catalog = await publicDestinations(c.env)
  if (landing) f.destination = landing.entry.label
  const matches = landing ? [landing.entry] : f.destination ? matchingDestinations(catalog, f.destination) : []
  // /search?destination=Munnar → its destination page (one URL for Google), keeping any other filters.
  // The filter form sends every field (empty ones too, and its simple "with"/"pool" choices): continue on a clean
  // URL with only the filters actually set.
  const raw = new URL(c.req.url).searchParams
  const clean = () => {
    const p = filtersToParams({ ...f, destination: matches.length === 1 ? matches[0].label : f.destination })
    if (p.get('sort') === 'recommended') p.delete('sort')
    for (const k of ['view', 'understood', 'children']) { const v = raw.get(k); if (v) p.set(k, v) }
    return p
  }
  if (!landing && matches.length === 1 && q.destination) {
    const target = await landingFor(c.env, catalog, matches[0].label)
    if (target) {
      const rest = clean()
      rest.delete('destination')
      return c.redirect(destinationPath(target.slug) + (rest.size ? `?${rest}` : ''), 301)
    }
  }
  if ([...raw].some(([k, v]) => v === '' || k === 'with' || k === 'pool')) {
    const p = clean()
    if (landing) p.delete('destination')
    const base = landing ? destinationPath(landing.page.slug) : '/search'
    return c.redirect(p.size ? `${base}?${p}` : base, 302)
  }
  if (matches.length === 1) f.destination = matches[0].label
  // Anything else typed in the hero box (a resort name, a place, an address) searches by keyword.
  else if (f.destination && !matches.length) { f.kw = f.destination; f.destination = undefined }
  const aliases = matches.flatMap(d => d.aliases)
  const [results, saved] = await Promise.all([searchProperties(c.env, f, 60, false, aliases, exactLocation), savedIds(c)])
  const dests = catalog.map(d => d.label)
  if (f.destination && !dests.includes(f.destination)) dests.unshift(f.destination)
  const fewer = results.length < 3 ? await closeMatches(c.env, f, results.map((r) => r.id), 4) : []
  const understood = c.req.query('understood')
  const qs = new URLSearchParams()
  if (f.checkIn) qs.set('checkIn', f.checkIn)
  if (f.checkOut) qs.set('checkOut', f.checkOut)
  if (f.guests) qs.set('guests', String(f.guests))
  if (c.req.query('children')) qs.set('children', String(Math.max(0, Math.min(20, int(c.req.query('children'))))))
  const view = c.req.query('view') === 'map' ? 'map' : 'list'
  const baseParams = filtersToParams(f)
  // On a destination page, list links stay on its URL (the destination is part of the path).
  const listBase = landing ? destinationPath(landing.page.slug) : '/search'
  const listHref = (params: URLSearchParams) => {
    const p = new URLSearchParams(params)
    if (landing) p.delete('destination')
    if (landing && p.get('sort') === 'recommended') p.delete('sort')
    return p.size ? `${listBase}?${p}` : listBase
  }
  const mapParams = new URLSearchParams(baseParams); mapParams.set('view', view === 'map' ? 'list' : 'map')
  // Each understood filter as a chip; tapping it removes just that filter.
  const without = (drop: (k: string, v: string) => boolean) => {
    const p = new URLSearchParams([...baseParams.entries()].filter(([k, v]) => !drop(k, v)))
    if (understood) p.set('understood', understood)
    return listHref(p)
  }
  const chips: [string, string][] = [
    ...(f.kw ? [[`🔎 ${f.kw}`, without((k) => k === 'kw')] as [string, string]] : []),
    ...(f.destination ? [[`📍 ${f.destination}`, without((k) => k === 'destination')] as [string, string]] : []),
    ...(f.checkIn && f.checkOut ? [[`📅 ${fmtShortDate(f.checkIn)} – ${fmtShortDate(f.checkOut)}`, without((k) => k === 'checkIn' || k === 'checkOut')] as [string, string]] : []),
    ...(f.guests ? [[`👥 ${f.guests} guest${f.guests === 1 ? '' : 's'}`, without((k) => k === 'guests')] as [string, string]] : []),
    ...(f.priceMax ? [[`Under ${money(f.priceMax)}/night`, without((k) => k === 'priceMax')] as [string, string]] : []),
    ...(f.types ?? []).map((t) => [STAY_TYPES[t] ?? t, without((k, v) => k === 'type' && v === t)] as [string, string]),
    ...(f.facilities ?? []).map((x) => [FACILITIES[x] ?? x, without((k, v) => k === 'facility' && v === x)] as [string, string]),
    ...(f.mealPlan ? [[MEAL_PLANS[f.mealPlan] ?? f.mealPlan, without((k) => k === 'meal')] as [string, string]] : []),
    ...(f.family ? [['Family-friendly', without((k) => k === 'family')] as [string, string]] : []),
    ...(f.theme ? [[THEMES[f.theme] ?? f.theme, without((k) => k === 'theme')] as [string, string]] : []),
    ...(f.privatePool ? [['Private pool', without((k) => k === 'private_pool')] as [string, string]] : []),
    ...(f.pet ? [['Pet-friendly', without((k) => k === 'pet')] as [string, string]] : []),
    // The free-text "vibe" only re-orders results; hide it when it just repeats a filter (e.g. "family").
    ...(f.q && !/^(?:(?:famil\w*|kids?|pool|budget)\s*)+$/i.test(f.q) ? [[`“${f.q}”`, without((k) => k === 'q')] as [string, string]] : []),
  ]
  // Nothing found: show which single filter to drop and how many stays that gives.
  const relax = results.length ? [] : (await Promise.all(chips.slice(0, 6).map(async ([label, href]) => {
    const p = new URL(href, 'http://x').searchParams
    const ff: Record<string, string | string[]> = {}
    for (const k of new Set(p.keys())) { const v = p.getAll(k); ff[k] = v.length > 1 ? v : v[0] }
    const n = (await searchProperties(c.env, filtersFromQuery(ff), 30)).length
    return [label, href, n] as [string, string, number]
  }))).filter(([, , n]) => n > 0).sort((a, b) => b[2] - a[2]).slice(0, 3)
  const reasonsFor = (p: (typeof results)[number]) => {
    const fac = parseJson<string[]>(p.facilities, [])
    const price = p.stay_price ?? p.from_price
    return [
      ...(f.facilities ?? []).filter((x) => fac.includes(x)).map((x) => FACILITIES[x] ?? x),
      ...(f.types?.length && f.types.includes(p.type) ? [STAY_TYPES[p.type] ?? p.type] : []),
      ...(f.priceMax && price && price <= f.priceMax ? [`Under ${money(f.priceMax)}`] : []),
      ...(f.checkIn && p.stay_price ? ['Rates for your dates'] : []),
      ...(p.rating_avg >= 4.5 ? [`Rated ${p.rating_avg.toFixed(1)}★`] : []),
    ].slice(0, 4)
  }

  // Only /search and /search?destination=X are pages for Google; keyword, date, filter and sort combinations are
  // endless near-duplicates, so they are "noindex" (their stay links are still followed).
  const filteredSearch = [...new URL(c.req.url).searchParams.keys()].some((k) => k !== 'destination')
  const canonicalSearch = new URL('/search', c.env.SITE_URL)
  if (f.destination) canonicalSearch.searchParams.set('destination', f.destination)
  // On a destination page the destination is the page itself, not a removable filter.
  const shownChips = landing ? chips.filter(([label]) => !label.startsWith('📍')) : chips
  const extra = landing ? await landingExtras(c, landing, f, filteredSearch ? undefined : results, aliases, exactLocation) : undefined
  const meta = landing && extra ? {
    title: landing.page.seo_title?.trim() || `Resorts & Stays in ${landing.page.name} – ${extra.count} Handpicked Stays`,
    description: landing.page.seo_description?.trim() || `Compare ${extra.count} resorts, villas, cottages and homestays in ${landing.page.name}, Kerala. Check prices for your dates and enquire on WhatsApp.`,
    // Filtered views and staff previews are not separate pages for Google.
    canonical: filteredSearch || landing.preview ? undefined : new URL(listBase, c.env.SITE_URL).href,
    noindex: filteredSearch || landing.preview,
    image: extra.banner ? new URL(mediaUrl(extra.banner, 1200), c.env.SITE_URL).href : undefined,
  } : { title: f.destination ? `Stays in ${f.destination}` : 'Find a stay', description: `Homestays, villas, resorts and houseboats${f.destination ? ' in ' + f.destination : ' in Kerala'}.`, canonical: filteredSearch ? undefined : canonicalSearch.href, noindex: filteredSearch }
  // One compact search bar (its fields belong to the filter form): inside the banner on destination pages.
  const searchBar = (
    <>
      <div class="search-bar" role="search">
        <label class="sb-field sb-dest"><span>Destination</span>
          <select name="destination" form="search-form">{[['', 'Anywhere in Kerala'] as [string, string], ...dests.map((d) => [d, d] as [string, string])].map(([v, l]) => <option value={v} selected={v === (f.destination ?? '')}>{l}</option>)}</select>
        </label>
        <label class="sb-field"><span>Check-in</span><input type="date" name="checkIn" form="search-form" value={f.checkIn} min={todayIST()} /></label>
        <label class="sb-field"><span>Check-out</span><input type="date" name="checkOut" form="search-form" value={f.checkOut} min={todayIST()} /></label>
        <label class="sb-field sb-small"><span>Guests</span><input type="number" name="guests" form="search-form" min="1" max="40" value={f.guests ?? ''} placeholder="2 adults" /></label>
        <button class="btn sb-go" form="search-form">Find stays</button>
        {landing && (
          <details class="sb-ai">
            <summary class="btn btn-outline">✨ AI Search</summary>
            <form class="sb-ai-form" method="get" action="/search" role="search">
              <input name="ai" maxlength={200} value={understood ?? ''} placeholder={`e.g. Pool villa in ${landing.page.name} for 4, under ₹8,000`} aria-label="Describe your stay" required />
              <button class="btn btn-sm">Search</button>
            </form>
          </details>
        )}
      </div>
    </>
  )
  return page(c, { ...meta, nav: landing ? 'stays' : undefined, hideJourneyBanner: !!landing, head: view === 'map' ? <LeafletHead /> : undefined }, (
    <>{landing && extra ? <LandingTop landing={landing} extra={extra} f={f} searchBar={searchBar} /> : <section class="destination-hero"><div class="wrap"><span class="eyebrow">DESTINATION</span><h1>{f.destination || (f.kw ? `“${f.kw}”` : 'Kerala')}</h1><p>MISTY MOUNTAINS, ENDLESS MEMORIES</p></div></section>}<div class="wrap search-page">
      {!landing && searchBar}
      {!f.checkIn && <p class="sb-hint muted small">Add your dates to check rates and request availability.</p>}
      {landing && extra && <LandingTypes landing={landing} extra={extra} />}
      <div class="results-head">
        <h2 class="landing-results-title">Explore stays in {landing ? landing.page.name : f.destination ? f.destination.replace(/, Kerala$/, '') : 'Kerala'} <span class="muted">{results.length} stay{results.length === 1 ? '' : 's'}</span></h2>
        <div class="results-tools">
          <label for="filters-toggle" class="btn btn-sm btn-outline filters-open">Filters{shownChips.length ? ` (${shownChips.length})` : ''}</label>
          <form method="get" action="/search" class="inline sort-form">
            {[...baseParams.entries()].filter(([k]) => k !== 'sort').map(([k, v]) => <input type="hidden" name={k} value={v} />)}
            <label class="sort-label"><span>Sort by</span><Select name="sort" value={f.sort} class="autosubmit" options={[['recommended', 'Recommended'], ['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low'], ['rating', 'Rating'], ['newest', 'Newest']]} /></label>
          </form>
          <a class="btn btn-sm btn-outline map-toggle" href={listHref(mapParams)}>{view === 'map' ? '☰ List view' : '📍 Map view'}</a>
        </div>
      </div>
      <input type="checkbox" id="filters-toggle" class="nav-toggle" />
      <aside class="filters filter-panel">
        <form method="get" action="/search" id="search-form">
          <div class="fp-head"><h3>Filters</h3><a href={listBase} class="small">Clear all</a><label for="filters-toggle" class="filters-close" aria-label="Close filters">✕</label></div>
          <fieldset class="fp-group"><legend>Budget per night</legend>
            <div class="fp-budget">
              <label><span>Min ₹</span><input type="number" name="priceMin" min="0" step="500" value={f.priceMin ?? ''} placeholder="1,000" /></label>
              <span aria-hidden="true">–</span>
              <label><span>Max ₹</span><input type="number" name="priceMax" min="0" step="500" value={f.priceMax ?? ''} placeholder="15,000" /></label>
            </div>
          </fieldset>
          <label class="fp-group"><span class="fp-label">Stay type</span>
            <Select name="type" value={f.types?.[0]} options={[['', 'Any stay'], ...PROPERTY_TYPES.map((t) => [t, STAY_TYPES[t]] as [string, string])]} />
          </label>
          <fieldset class="fp-group"><legend>Travelling with</legend>
            <div class="fp-chips">
              {([['', 'Any', !f.family && f.theme !== 'honeymoon' && f.theme !== 'friends'], ['couple', 'Couple', f.theme === 'honeymoon'], ['family', 'Family', !!f.family], ['friends', 'Friends', f.theme === 'friends'], ['group', 'Group', false]] as [string, string, boolean][]).map(([v, l, on]) => (
                <label class="fp-chip"><input type="radio" name="with" value={v} checked={on} /><span>{l}</span></label>
              ))}
            </div>
          </fieldset>
          <fieldset class="fp-group"><legend>Pool</legend>
            <div class="fp-chips">
              {([['', 'Any', !f.privatePool && !f.facilities?.includes('pool')], ['private', 'Private', !!f.privatePool], ['shared', 'Shared', !f.privatePool && !!f.facilities?.includes('pool')]] as [string, string, boolean][]).map(([v, l, on]) => (
                <label class="fp-chip"><input type="radio" name="pool" value={v} checked={on} /><span>{l}</span></label>
              ))}
            </div>
          </fieldset>
          <details class="fp-more" open={!!(f.kw || f.rooms || f.mealPlan || f.rating || f.pet || f.facilities?.some((x) => x !== 'pool')) || undefined}>
            <summary>More filters</summary>
            <div class="fp-more-body">
              <label class="fp-group"><span class="fp-label">Rooms</span><input type="number" name="rooms" min="1" max="20" value={f.rooms ?? ''} placeholder="Any" /></label>
              <label class="fp-group"><span class="fp-label">Resort name or code</span><input type="search" name="kw" value={f.kw ?? ''} maxlength={80} placeholder="e.g. GS-057" /></label>
              <fieldset class="fp-group"><legend>Facilities</legend>
                <div class="fp-checks">{['wifi', 'parking', 'ac', 'kitchen', 'ground_floor'].map((k) => <label class="check"><input type="checkbox" name="facility" value={k} checked={f.facilities?.includes(k)} /> {FACILITIES[k]}</label>)}</div>
              </fieldset>
              <label class="fp-group"><span class="fp-label">Meal plan</span><Select name="meal" value={f.mealPlan} options={[['', 'Any'], ...Object.entries(MEAL_PLANS)]} /></label>
              <label class="fp-group"><span class="fp-label">Guest rating</span><Select name="rating" value={f.rating} options={[['', 'Any'], [4, '4★ & above'], [3, '3★ & above']]} /></label>
              <label class="check"><input type="checkbox" name="pet" value="1" checked={f.pet} /> Pet-friendly</label>
            </div>
          </details>
          {f.theme && !['honeymoon', 'friends'].includes(f.theme) && <input type="hidden" name="theme" value={f.theme} />}
          {f.q && <input type="hidden" name="q" value={f.q} />}
          {f.sort && f.sort !== 'recommended' && <input type="hidden" name="sort" value={f.sort} />}
          {view === 'map' && <input type="hidden" name="view" value="map" />}
          <button class="btn fp-submit">Show matching stays</button>
        </form>
      </aside>

      <section class="results">
        {!landing && (
          <form class="ai-search search-top" method="get" action="/search" role="search">
            <span class="ai-badge">AI Search</span>
            <input name="ai" maxlength={200} value={understood ?? ''} placeholder="Describe your stay — place, dates, guests, budget, must-haves" aria-label="Describe your stay" required />
            <button class="btn btn-sm">Search</button>
          </form>
        )}
        {shownChips.length > 0 && (
          <div class="filter-chips" aria-label="Your search">
            {understood && <span class="muted small">We understood:</span>}
            {shownChips.map(([label, href]) => <a class="chip chip-x" href={href} title="Remove">{label} <span aria-hidden="true">✕</span></a>)}
            <a class="small" href={listBase}>Clear all</a>
          </div>
        )}
        {!landing && <p class="muted small results-count">{results.length} stay{results.length === 1 ? '' : 's'} · <a href="/stays">All stays A–Z</a></p>}

        {view === 'map' && (
          <>
            <div id="results-map" class="map map-lg"></div>
            {jsonScript('map-data', results.filter((r) => r.lat && r.lng).map((r) => ({ lat: exactLocation ? r.lat : roundCoord(r.lat), lng: exactLocation ? r.lng : roundCoord(r.lng), name: r.name, href: `/stay/${r.slug}?${qs}`, price: money(r.stay_price ?? r.from_price) })))}
          </>
        )}

        {results.length > 0 ? (
          <div class="grid grid-3">{results.map((p) => <PropertyCard p={p} saved={saved.has(p.id)} qs={qs.toString()} transform={settings.images_transform} reasons={reasonsFor(p)} />)}</div>
        ) : (
          <Empty>
            <h3>No stays match all your filters</h3>
            {relax.length > 0 && (
              <div class="relax">
                <p>Try without one of these:</p>
                {relax.map(([label, href, n]) => <a class="btn btn-sm btn-outline" href={href}>Remove {label.replace(/^[^\w“₹]+/u, '')} → {n} stay{n === 1 ? '' : 's'}</a>)}
              </div>
            )}
            <p>Or send us an enquiry and our team will find one for you.</p>
            <a class="btn" href={`/enquiry?${new URLSearchParams({ destination: f.destination ?? '', checkIn: f.checkIn ?? '', checkOut: f.checkOut ?? '', adults: String(f.guests ?? 2) })}`}>Send us an enquiry</a>
          </Empty>
        )}
        {results.length > 0 && results.length < 3 && (
          <p class="center"><a class="btn btn-outline" href={`/enquiry?destination=${encodeURIComponent(f.destination ?? '')}`}>Not quite right? Send us an enquiry</a></p>
        )}
        {fewer.length > 0 && (
          <>
            <h3 class="mt">You might also like</h3>
            <div class="grid grid-4">{fewer.map((p) => <PropertyCard p={p} saved={saved.has(p.id)} transform={settings.images_transform} />)}</div>
          </>
        )}
      </section>
    </div>{landing && extra && <LandingBottom landing={landing} extra={extra} />}</>
  ))
}

/** A property by its real slug, its public slug, or its default public slug ("…-gs14") when none is saved. */
function publicSeoTitle(p: PropertyRow): string {
  const alias = p.public_name?.trim() || defaultPublicName(p)
  const t = p.seo_title?.trim() ?? ''
  const lower = t.toLowerCase()
  // The exact real name is fine: the name mask swaps it for the alias. Shortened or other names are not.
  return t && [alias, propertyCode(p.id), p.name].some((n) => lower.includes(n.toLowerCase())) ? t : `${alias}, ${p.destination}`
}

async function findStay(env: AppEnv['Bindings'], slug: string): Promise<PropertyRow | null> {
  const p = await first<PropertyRow>(env, 'SELECT * FROM properties WHERE ? IN (slug, public_slug)', slug)
  if (p) return p
  // An old address: an earlier public URL, or one the admin listed under "Old web addresses".
  const moved = await first<PropertyRow>(env, 'SELECT p.* FROM stay_redirects r JOIN properties p ON p.id = r.property_id WHERE r.old_slug = ?', slug.toLowerCase()).catch(() => null)
  if (moved) return moved
  // The default "-gs<id>" address always reaches the stay (it redirects to the saved public URL when there is one).
  const id = idFromDefaultSlug(slug)
  if (!id) return null
  // Any "...-gs<id>" (also an older default after the destination or type changed) moves to the current URL.
  return first<PropertyRow>(env, 'SELECT * FROM properties WHERE id = ?', id)
}

// ---------- 3. Property details ----------
publicRoutes.get('/stay/:slug', async (c) => {
  const p = await findStay(c.env, c.req.param('slug'))
  const preview = c.req.query('preview') === '1'
  const user = c.get('user')
  // Only admins see the exact address and map pin; everyone else sees the area (lib/privacy.ts).
  const exactLocation = canSeeRealNames(user)
  const isStaffUser = !!user && user.role !== 'guest'
  if (!p || (p.status !== 'live' && !isStaffUser)) return page(c, { title: 'Not found', noindex: true }, <div class="wrap section"><Empty><h2>This stay is not available</h2><a href="/search">Browse stays</a></Empty></div>, 404)
  // Old links (the real-name URL from before resort codes, or any other spelling) move permanently to the one public URL,
  // so Google keeps a single page per stay. Staff keep the URL they opened (admins browse by the real slug).
  const publicUrl = p.public_slug?.trim() || defaultPublicSlug(p)
  if (!isStaffUser && c.req.param('slug') !== publicUrl) {
    const qs = new URL(c.req.url).search
    return c.redirect(`/stay/${encodeURIComponent(publicUrl)}${qs}`, 301)
  }
  const settings = await getSettings(c.env)
  const [media, rooms, reviews, similar, saved] = await Promise.all([
    all<PhotoRow>(c.env, 'SELECT * FROM property_photos WHERE property_id = ? ORDER BY sort, id', p.id),
    all<RoomRow>(c.env, 'SELECT * FROM rooms WHERE property_id = ? AND active = 1 ORDER BY base_rate', p.id),
    all<ReviewRow>(c.env, "SELECT * FROM reviews WHERE property_id = ? AND status = 'approved' ORDER BY id DESC LIMIT 20", p.id),
    similarProperties(c.env, p.id, 4),
    savedIds(c),
  ])
  const pricing = await loadPricingMany(c.env, [p.id])
  const today = todayIST()
  const rates = new Map(rooms.map((r) => { const x = pricing.get(r.id); return [r.id, x ? displayRate(x.room, x.seasons, today) : undefined] as const }))
  const fromAll = [...rates.values()].map((x) => x?.direct ?? 0).filter((v) => v > 0)
  const photos = media.filter((m) => m.media_type !== 'video' && m.r2_key).sort((a, b) => COVER_ORDER.indexOf(a.category) - COVER_ORDER.indexOf(b.category) || a.sort - b.sort)
  // Promote the existing exterior cover once; retain all other photo ordering.
  const facadeIndex = photos.findIndex((photo) => photo.category === 'facade')
  if (facadeIndex > 0) photos.unshift(...photos.splice(facadeIndex, 1))
  // The chosen thumbnail always leads the gallery.
  const thumbIndex = p.thumbnail_photo_id ? photos.findIndex((photo) => photo.id === p.thumbnail_photo_id) : -1
  if (thumbIndex > 0) photos.unshift(...photos.splice(thumbIndex, 1))
  const videos = media.filter((m) => m.media_type === 'video')
  const mediaGroups = Object.keys(PHOTO_CATEGORIES).map((k) => [k, photos.filter((m) => m.category === k)] as const).filter(([k, list]) => list.length && k !== 'room')
  const din = readDining(p.dining)
  const pol = readPolicies(p.policies)
  const themes = parseJson<string[]>(p.themes, [])
  const facilities = parseJson<string[]>(p.facilities, [])
  const meals = parseJson<string[]>(p.meal_plans, [])
  const nearby = parseJson<NearbyPlace[]>(p.nearby, [])
  const highlights = parseJson<string[]>(p.highlights, [])
  const faqs = readFaqs(p.faqs)
  const checkIn = isDate(c.req.query('checkIn')) ? c.req.query('checkIn')! : ''
  const checkOut = isDate(c.req.query('checkOut')) ? c.req.query('checkOut')! : ''
  const guests = int(c.req.query('guests'), 2)
  const gallery = photos.length ? photos : [{ id: 0, r2_key: '', caption: p.name } as PhotoRow]
  const shareUrl = new URL(`/stay/${p.slug}`, c.env.SITE_URL).href
  const ld = {
    '@context': 'https://schema.org', '@type': 'LodgingBusiness', name: p.name, url: new URL(`/stay/${p.slug}`, c.env.SITE_URL).href, description: propertyMetaDescription(p),
    address: { '@type': 'PostalAddress', addressLocality: p.destination },
    ...(p.rating_count > 0 && p.rating_avg > 0 && p.rating_avg <= 5 ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: p.rating_avg.toFixed(1), reviewCount: p.rating_count } } : {}),
    image: photos.slice(0, 3).map((ph) => new URL(mediaUrl(ph.r2_key, 1200), c.env.SITE_URL).href),
  }

  return page(c, {
    // A custom SEO title is used only when it names the stay by its public name or code; older titles written with the
    // resort's real name (or another resort's) fall back to the standard "<public name>, <destination>".
    title: publicSeoTitle(p),
    description: propertyMetaDescription(p),
    noindex: p.status !== 'live' || preview,
    image: photos[0] ? (photos[0].r2_key.startsWith('http') ? photos[0].r2_key : c.env.SITE_URL + mediaUrl(photos[0].r2_key, 1200)) : undefined,
    canonical: p.status === 'live' ? `${c.env.SITE_URL}/stay/${encodeURIComponent(publicUrl)}` : undefined,
    head: <LeafletHead />,
    hideJourneyBanner: true,
  }, (
    <div class="wrap property-page">
      {p.status !== 'live' && <div class="flash flash-err">Preview — this property is {p.status} and not visible to guests.</div>}
      {preview ? <div class="gallery stay-preview-gallery" data-gallery data-preview-gallery>
        <div class="preview-gallery-stage">
          <button type="button" class="preview-gallery-open" data-gallery-open aria-label="Open property photo viewer"><img data-gallery-main src={mediaUrl(gallery[0].r2_key, 1200, settings.images_transform)} alt={photoAlt(gallery[0], p.name)} /></button>
          {photos.length > 1 && <><button type="button" class="preview-gallery-arrow previous" data-gallery-step="-1" aria-label="Previous property photo">‹</button><button type="button" class="preview-gallery-arrow next" data-gallery-step="1" aria-label="Next property photo">›</button></>}
          <span class="preview-gallery-counter" data-gallery-counter aria-live="polite">1 / {gallery.length}</span>
        </div>
        <div class="preview-gallery-thumbnails" aria-label="Property photos">
          {gallery.map((ph, i) => <button type="button" data-gallery-index={i} data-image={mediaUrl(ph.r2_key, 1200, settings.images_transform)} data-caption={ph.caption ?? p.name} aria-label={`Show photo ${i + 1}`} aria-pressed={i === 0 ? 'true' : 'false'}><img src={mediaUrl(ph.r2_key, 200, settings.images_transform)} alt={photoAlt(ph, p.name)} loading="lazy" /></button>)}
        </div>
        {gallery.map(ph => <a href={mediaUrl(ph.r2_key, 1600, settings.images_transform)} data-full hidden></a>)}
        {photos.length > 1 && <a class="small" href="#photos">See all {photos.length} photos</a>}
      </div> : (
      <div class="gallery" data-gallery>
        {gallery.slice(0, 5).map((ph, i) => (
          <a href={mediaUrl(ph.r2_key, 1600, settings.images_transform)} class={`g-item g-${i}`} data-full>
            <img src={mediaUrl(ph.r2_key, i === 0 ? 1200 : 600, settings.images_transform)} alt={photoAlt(ph, p.name)} loading={i ? 'lazy' : 'eager'} />
          </a>
        ))}
        {gallery.slice(5).map((ph) => <a href={mediaUrl(ph.r2_key, 1600, settings.images_transform)} data-full hidden></a>)}
        {(photos.length > 5 || videos.length > 0) && <a class="btn btn-sm g-all" href="#photos">See all {photos.length} photos{videos.length ? ` & ${videos.length} video${videos.length > 1 ? 's' : ''}` : ''}</a>}
      </div>
      )}

      <h1 class="property-title">{p.name}</h1>
      <div class="prop-layout">
        <div class="prop-main">
          <div class="property-summary">
            <div class="muted">📍 {p.destination}, Kerala · {stayTypeLabel(p)}{p.star_category ? ` · ${'★'.repeat(p.star_category)}` : ''} · <Stars value={p.rating_avg} count={p.rating_count} /></div>
            <CapacityFacts class="mt-sm" rooms={rooms.reduce((n, r) => n + (r.units ?? 1), 0)} min={rooms.length ? Math.min(...rooms.map((r) => r.base_guests || r.capacity)) : null} max={rooms.reduce((n, r) => n + r.capacity * (r.units ?? 1), 0)} />
            {themes.length > 0 && <div class="chips mt-sm">{themes.map((t) => <span class="chip">{THEMES[t] ?? t}</span>)}</div>}
            <ShareButtons url={shareUrl} title={`${p.name}, ${p.destination}`} />
          </div>

          <section class="section-sm">
            <h2>About this property</h2>
            {p.review_summary && <AiNote label="AI Insights · Guest review summary">{p.review_summary}</AiNote>}
            {highlights.length > 0 && <ul class="highlights">{highlights.map((h) => <li>{h}</li>)}</ul>}
            {p.public_description?.trim() && <div class="property-description pre-line">{p.public_description.trim()}</div>}
            {p.built_year && (
              <dl class="info-list">
                <dt>Built / renovated</dt><dd>{p.built_year}</dd>
              </dl>
            )}
            {p.good_to_know && <div class="flash mt-sm"><strong>Good to know:</strong> {p.good_to_know}</div>}
          </section>

          <section class="section-sm" id="rooms">
            <h2>Room categories</h2>
            <div class="rooms">
              {rooms.map((r) => {
                const rp = photos.filter((m) => m.room_id === r.id)
                const am = parseJson<string[]>(r.facilities, [])
                return (
                  <div class="room card">
                    <div class="grow">
                      <h3>{r.name}</h3>
                      {rp.length > 0 && <div class="room-photos" data-gallery>{rp.map((m) => <a href={mediaUrl(m.r2_key, 1600, settings.images_transform)} data-full><img src={mediaUrl(m.r2_key, 300, settings.images_transform)} alt={photoAlt(m, r.name)} loading="lazy" /></a>)}</div>}
                      {preview && meals.length > 0 && <p class="small">Meal plans: {meals.map(m => MEAL_PLANS[m] ?? m).join(' · ')}</p>}
                      <div class="room-meta">
                        <span>👥 {(r.base_guests ?? r.capacity) < r.capacity ? `Rate for ${r.base_guests} guests · up to ${r.capacity}` : `Up to ${r.capacity} guests`}{r.max_adults ? ` (max ${r.max_adults} adults` + (r.max_children != null ? `, ${r.max_children} children)` : ')') : ''}</span>
                        {r.bed_type && <span>🛏 {r.bed_type}</span>}
                        {r.size_sqft && <span>📐 {r.size_sqft} sq ft</span>}
                        {r.room_view && <span>🪟 {r.room_view} view</span>}
                        <span>🏠 {r.units} room{r.units === 1 ? '' : 's'} of this type</span>
                      </div>
                      {r.description && <p class="small mt-sm">{r.description}</p>}
                      {r.inclusions && <div class="small">Includes: {r.inclusions}</div>}
                      {(r.base_guests ?? r.capacity) < r.capacity && r.extra_adult_rate ? <div class="small">Extra guest: {money(r.extra_adult_rate)}/adult{r.extra_child_rate != null && r.extra_child_rate !== r.extra_adult_rate ? `, ${r.extra_child_rate ? money(r.extra_child_rate) : 'free'}/child` : ''} per night (above {r.base_guests} guests)</div> : null}
                      <AmenityList items={am} label="Room amenities" labels={{ ...FACILITIES, ...ROOM_AMENITIES }} />
                    </div>
                    <div class="room-price" data-preview-room={preview ? r.id : undefined}>
                      {!preview ? <RoomRate rate={rates.get(r.id)} staffView={isStaffUser} /> : <p class="muted small" data-preview-room-price="">For a personalised offer, fill in your details below and enquire.</p>}
                      <PlanNote plan={p.rate_meal_plan} />
                      <button type="button" class="btn btn-sm" data-pick-room={r.id}>{preview ? 'Get Quote' : 'Book'}</button>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>

          {(mediaGroups.length > 0 || videos.length > 0) && (
            <section class="section-sm" id="photos">
              <h2>Photos & videos</h2>
              <nav class="media-tabs">
                {mediaGroups.map(([k, list]) => <a href={`#ph-${k}`}>{PHOTO_CATEGORIES[k]} ({list.length})</a>)}
                {rooms.some((r) => photos.some((m) => m.room_id === r.id)) && <a href="#rooms">Rooms</a>}
                {videos.length > 0 && <a href="#ph-videos">Videos ({videos.length})</a>}
              </nav>
              {mediaGroups.map(([k, list]) => (
                <div class="media-group" id={`ph-${k}`}>
                  <h3>{PHOTO_CATEGORIES[k]}</h3>
                  <div class="media-strip" data-gallery>
                    {list.map((m) => <a href={mediaUrl(m.r2_key, 1600, settings.images_transform)} data-full><img src={mediaUrl(m.r2_key, 400, settings.images_transform)} alt={photoAlt(m, `${p.name} — ${PHOTO_CATEGORIES[k]}`)} loading="lazy" /></a>)}
                  </div>
                </div>
              ))}
              {videos.length > 0 && (
                <div class="media-group" id="ph-videos">
                  <h3>Videos</h3>
                  <div class="grid grid-2">
                    {videos.map((v) => {
                      const embed = videoEmbedUrl(v.video_url)
                      return (
                        <div>
                          {embed
                            ? <iframe class="video-embed" src={embed} title={v.caption ?? p.name} loading="lazy" allow="accelerometer; encrypted-media; picture-in-picture" allowfullscreen></iframe>
                            : <video class="video-embed" src={mediaUrl(v.r2_key)} controls preload="metadata"></video>}
                          {v.caption && <div class="muted small">{v.caption}</div>}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </section>
          )}

          {(din.restaurant_name || din.cuisines?.length || din.breakfast || din.notes || meals.length > 0) && (
            <section class="section-sm" id="dining">
              <h2>Dining{din.restaurant_name ? ` · ${din.restaurant_name}` : ''}</h2>
              <dl class="info-list">
                {din.cuisines?.length ? <><dt>Cuisines</dt><dd>{din.cuisines.join(', ')}</dd></> : null}
                {din.menu_types?.length ? <><dt>Menu</dt><dd>{din.menu_types.join(', ')}</dd></> : null}
                {din.breakfast && <><dt>Breakfast</dt><dd>{din.breakfast}</dd></>}
                {din.lunch && <><dt>Lunch</dt><dd>{din.lunch}</dd></>}
                {din.dinner && <><dt>Dinner</dt><dd>{din.dinner}</dd></>}
                {meals.length > 0 && <><dt>Meal plans</dt><dd>{meals.map((m) => {
                  const price = m === 'CP' ? din.price_cp : m === 'MAP' ? din.price_map : m === 'AP' ? din.price_ap : undefined
                  return `${MEAL_PLANS[m] ?? m}${price ? ` (+${money(price)}/person/night)` : ''}`
                }).join(' · ')}</dd></>}
                {din.child_meal_note && <><dt>Children's meals</dt><dd>{din.child_meal_note}</dd></>}
                <dt>Also</dt><dd>{[din.in_room_dining ? 'In-room dining' : null, din.bar ? 'Bar' : null, din.outside_food ? 'Outside food allowed' : 'No outside food'].filter(Boolean).join(' · ')}</dd>
              </dl>
              {din.notes && <p class="small mt-sm">{din.notes}</p>}
            </section>
          )}

          <section class="section-sm" id="facilities">
            <h2>Facilities</h2>
            <AmenityList items={facilities} label="Property facilities" />
          </section>

          <section class="section-sm" id="policies">
            <h2>Policies</h2>
            <dl class="info-list">
              <dt>Check-in / out</dt><dd>From <strong>{p.checkin_time}</strong> · by <strong>{p.checkout_time}</strong></dd>
              <dt>ID</dt><dd>{pol.id_documents || (p.id_required ? 'Government photo ID required for all adults' : 'Not required')}</dd>
              <dt>Pets</dt><dd>{pol.pet || (p.pet_friendly ? 'Pets allowed' : 'No pets')}</dd>
              <dt>Children</dt><dd>{pol.child || (p.family_friendly ? 'Children welcome' : 'Best suited to adults')}</dd>
              {POLICY_FIELDS.filter(([k]) => !['pet', 'child', 'id_documents', 'payment'].includes(k) && pol[k]).map(([k, label]) => <><dt>{label}</dt><dd>{pol[k]}</dd></>)}
              <dt>Cancellation</dt><dd>{p.cancellation_policy || 'Standard policy'} <a href="/policies/cancellation">Full policy</a></dd>
            </dl>
            {p.house_rules && <ul class="rules mt-sm">{p.house_rules.split('\n').filter(Boolean).map((l) => <li>{l.replace(/^-\s*/, '')}</li>)}</ul>}
          </section>

          <section class="section-sm" id="location">
            <h2>Location</h2>
            {exactLocation ? <>
              {p.address && <p>📍 {p.address}</p>}
              {p.lat && p.lng && <div id="prop-map" class="map" data-lat={p.lat} data-lng={p.lng} data-name={p.name}></div>}
              {(p.map_url || (p.lat && p.lng)) && <p><a class="btn btn-sm btn-outline" target="_blank" rel="noopener" href={p.map_url || `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`}>Open in Google Maps</a></p>}
            </> : <>
              <p>📍 {p.destination}, Kerala</p>
              {p.lat && p.lng && <div id="prop-map" class="map" data-lat={roundCoord(p.lat)} data-lng={roundCoord(p.lng)} data-name={p.name} data-approx="1"></div>}
              <p class="muted small">Approximate area shown. The exact address, map pin and resort contact are shared on your booking confirmation voucher.</p>
            </>}
            {p.how_to_reach && <><h3>How to reach</h3><p style="white-space:pre-line">{p.how_to_reach}</p></>}
            {nearby.length > 0 && (
              <>
                <h3>Nearby</h3>
                <ul class="nearby">{nearby.map((n) => <li><span>{NEARBY_ICONS[n.kind] ?? '📍'} {n.name}</span><span class="muted">{n.km} km{n.time ? ` · ${n.time}` : ''}</span></li>)}</ul>
              </>
            )}
          </section>

          {faqs.length > 0 && (
            <section class="section-sm" id="faqs">
              <h2>Frequently asked questions</h2>
              {faqs.map((f) => <details class="faq"><summary>{f.q}</summary><p class="pre-line">{f.a}</p></details>)}
            </section>
          )}

          <section class="section-sm" id="ask">
            <h2>Ask about this property</h2>
            <p class="muted small">This is an AI-generated answer, please double-check it. External information may be outdated. Rates come only from Go Sanchari; confirm details with our team.</p>
            <div class="qa" data-qa={`/stay/${p.slug}/ask`}>
              <div class="qa-log" aria-live="polite">
                <div class="msg msg-ai">Hi! Ask me anything about {p.name} — breakfast, kids, parking, check-in…</div>
              </div>
              <form class="qa-form">
                <input name="q" maxlength={300} placeholder="Is breakfast included?" required autocomplete="off" />
                <button class="btn">Ask</button>
              </form>
              <form class="qa-handoff card" method="post" action="/enquiry" hidden>
                <p><strong>Let our team answer this.</strong> Leave your number and we'll reply on WhatsApp.</p>
                <input type="hidden" name="property_id" value={p.id} />
                <input type="hidden" name="message" value="" />
                <input type="hidden" name="source" value="chat" />
                <div class="row">
                  <input name="guest_name" placeholder="Your name" required />
                  <input name="phone" placeholder="WhatsApp number" required inputmode="tel" />
                </div>
                <input type="hidden" name="whatsapp_optin" value="1" />
                <Turnstile siteKey={c.env.TURNSTILE_SITE_KEY} />
                <button class="btn btn-sm">Send to team</button>
              </form>
            </div>
          </section>

          <section class="section-sm" id="reviews">
            <h2>Reviews {p.rating_count > 0 && <Stars value={p.rating_avg} count={p.rating_count} />}</h2>
            {reviews.length === 0 && <p class="muted">No reviews yet.</p>}
            {reviews.map((r) => (
              <div class="review">
                <div class="row-between"><strong>{r.guest_name}</strong><span class="stars">{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)}</span></div>
                <p>{r.body}</p>
                {parseJson<string[]>(r.photos, []).length > 0 && <div class="review-photos">{parseJson<string[]>(r.photos, []).map((k) => <img src={mediaUrl(k, 200)} alt="Guest photo" loading="lazy" />)}</div>}
                {r.reply && <div class="reply"><strong>Reply from Go Sanchari:</strong> {r.reply}</div>}
                <div class="muted small">{fmtDate(r.created_at)}</div>
              </div>
            ))}
          </section>
        </div>

        <aside class="booking-box card" id="book">
          <p class="muted">For a personalised offer, fill in your details below and enquire.</p>
          <span class="eyebrow">CHAT WITH YOUR</span><h3>Personal <span class="advisor-green">Advisor</span></h3>
          <p class="muted small">Tell us your dates — our team will confirm availability and send you a quote on WhatsApp.</p>
          {preview && <a class="btn btn-wa preview-advisor-whatsapp" href={`https://wa.me/${settings.business.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`I would like a personalised quote for ${p.name}, ${p.destination}.`)}`} target="_blank" rel="noopener" data-advisor-whatsapp>Chat on WhatsApp →</a>}
          <form method="post" action="/enquiry" class="stack" data-price-url={`/stay/${p.slug}/price`}>
            <input type="hidden" name="property_id" value={p.id} />
            <div class="row">
              <Field label="Your name"><input name="guest_name" required maxlength={80} value={user?.name && user.name !== 'Guest' ? user.name : ''} autocomplete="name" /></Field>
              <Field label="WhatsApp number"><input name="phone" required inputmode="tel" maxlength={20} value={user?.phone ?? ''} autocomplete="tel" /></Field>
            </div>
            <Field label="Room (optional)">
              <Select name="room" id="room-select" value={rooms[0]?.id} options={[['', 'Any room'], ...rooms.map((r) => [r.id, `${r.name} (${(r.base_guests ?? r.capacity) < r.capacity ? `${r.base_guests} incl., max ${r.capacity}` : `sleeps ${r.capacity}`})`] as [number, string])]} />
            </Field>
            <div class="row">
              <Field label="Check-in"><input type="date" name="check_in" value={checkIn} min={todayIST()} /></Field>
              <Field label="Check-out"><input type="date" name="check_out" value={checkOut} min={todayIST()} /></Field>
            </div>
            <div class="row">
              <Field label="Adults"><input type="number" name="adults" min="1" max="40" value={Math.max(1, guests)} /></Field>
              <Field label="Children"><input type="number" name="children" min="0" max="20" value={Math.max(0, Math.min(20, int(c.req.query('children'))))} /></Field>
              <Field label="Rooms"><input type="number" name="rooms" min="1" max="20" value="1" /></Field>
            </div>
            <div class="price-box" aria-live="polite"><span class="muted small">Pick dates to see an estimated price.</span></div>
            <Field label="Message (optional)"><textarea name="message" rows={2} maxlength={2000} placeholder="Special requests, questions…"></textarea></Field>
            <input type="hidden" name="whatsapp_optin" value="1" />
            <Turnstile siteKey={c.env.TURNSTILE_SITE_KEY} />
            <button type="button" class="btn btn-lg" data-trip-quote>Get Quote →</button><button class="btn btn-outline">Send Enquiry</button>
            <p class="muted small">No payment now. Final price is confirmed in your quote.</p>
          </form>
          <div class="why-book small">
            <strong>Why book with {settings.business.name}?</strong>
            <ul>
              <li>One advisor on WhatsApp from enquiry to check-out, 9am–9pm</li>
              <li>Help with transfers, sightseeing and changes to your plan</li>
              <li>Resort name, contact and exact location shared on your booking confirmation</li>
            </ul>
          </div>
        </aside>
      </div>

      {!preview && similar.length > 0 && (
        <section class="section">
          <h2>Similar properties</h2>
          <div class="grid grid-4">{similar.map((s) => <PropertyCard p={s} saved={saved.has(s.id)} transform={settings.images_transform} />)}</div>
        </section>
      )}
      <div class="mobile-book-bar">
        <div class="muted small">{fromAll.length ? <>From <strong>{money(Math.min(...fromAll))}</strong> per night</> : 'For a personalised offer, fill in your details below and enquire.'}</div>
        <a class="btn" href="#book">Enquire</a>
      </div>
      {jsonScript('ld', ld, 'application/ld+json')}
      {faqs.length > 0 && jsonScript('ld-faq', faqSchema(faqs), 'application/ld+json')}
    </div>
  ))
})

// Estimated price for the enquiry box (rule-based; the quote confirms the final price).
publicRoutes.post('/stay/:slug/price', async (c) => {
  const f = await form(c)
  if (!isDate(f.checkIn) || !isDate(f.checkOut)) return c.json({ errors: ['Pick your dates'] })
  let roomId = int(f.room)
  if (!roomId) {
    const r = await first<{ id: number }>(c.env, "SELECT r.id FROM rooms r WHERE r.property_id = ? AND r.active = 1 ORDER BY r.base_rate LIMIT 1", (await findStay(c.env, c.req.param('slug')))?.id ?? 0)
    roomId = r?.id ?? 0
  }
  const p = await priceStay(c.env, roomId, f.checkIn, f.checkOut, Math.max(1, int(f.rooms, 1)), null, { adults: Math.max(1, int(f.adults, 2)), children: Math.max(0, int(f.children)) })
  return c.json(p)
})

// Property Q&A chat (AI Search over this property only).
publicRoutes.post('/stay/:slug/ask', async (c) => {
  if (!(await rateLimit(c.env, `qa:${clientIp(c)}`, 40, 3600))) return c.json({ answer: 'You have asked a lot of questions — please send us an enquiry and our team will help.', handoff: true })
  const p0 = await findStay(c.env, c.req.param('slug'))
  const p = p0?.status === 'live' ? p0 : null
  if (!p) return c.json({ error: 'not found' }, 404)
  const f = await form(c)
  const q = str(f.q, 300)
  if (!q) return c.json({ error: 'empty' }, 400)
  return c.json(await propertyQA(c.env, p, q))
})

// ---------- 4. Enquiry ----------
publicRoutes.get('/enquiry', async (c) => {
  const user = c.get('user')
  const dests = await destinations(c.env)
  const props = await all<{ id: number; name: string; destination: string }>(c.env, "SELECT id, name, destination FROM properties WHERE status = 'live' ORDER BY destination, name")
  const pre = {
    destination: c.req.query('destination') ?? '',
    property: c.req.query('property') ?? '',
    checkIn: isDate(c.req.query('checkIn')) ? c.req.query('checkIn')! : '',
    checkOut: isDate(c.req.query('checkOut')) ? c.req.query('checkOut')! : '',
    adults: int(c.req.query('adults'), 2),
  }
  return page(c, { title: 'Send an enquiry', description: 'Tell us what you need and our team will find the right stay.' }, (
    <div class="wrap narrow section">
      <h1>Tell us what you're looking for</h1>
      <p class="muted">Our team replies on WhatsApp, usually within an hour (9am–9pm).</p>
      <form method="post" action="/enquiry" class="card stack">
        <div class="row">
          <Field label="Your name"><input name="guest_name" required maxlength={80} value={user?.name ?? ''} /></Field>
          <Field label="Phone (WhatsApp)"><input name="phone" required inputmode="tel" maxlength={20} value={user?.phone ?? ''} /></Field>
        </div>
        <Field label="Email (optional)"><input type="email" name="email" maxlength={120} value={user?.email ?? ''} /></Field>
        <div class="row">
          <Field label="Destination">
            <Select name="destination" value={pre.destination} options={[['', 'Not sure yet'], ...dests.map((d) => [d, d] as [string, string])]} />
          </Field>
          <Field label="Or a specific property">
            <Select name="property_id" value={pre.property} options={[['', '—'], ...props.map((p) => [p.id, `${p.name} (${p.destination})`] as [number, string])]} />
          </Field>
        </div>
        <div class="row">
          <Field label="Check-in"><input type="date" name="check_in" value={pre.checkIn} min={todayIST()} /></Field>
          <Field label="Check-out"><input type="date" name="check_out" value={pre.checkOut} min={todayIST()} /></Field>
        </div>
        <div class="row">
          <Field label="Adults"><input type="number" name="adults" min="1" max="60" value={pre.adults} /></Field>
          <Field label="Children"><input type="number" name="children" min="0" max="30" value="0" /></Field>
          <Field label="Total budget (₹)"><input type="number" name="budget" min="0" step="500" /></Field>
        </div>
        <Field label="Offer code (optional)"><input name="offer" maxlength={30} value={c.req.query('offer') ?? ''} /></Field>
        <Field label="Special requests"><textarea name="message" rows={4} maxlength={2000} placeholder="E.g. ground-floor room for elderly parents, vegetarian food, pickup from Aluva station…"></textarea></Field>
        <label class="check"><input type="checkbox" name="whatsapp_optin" value="1" checked /> Send me updates on WhatsApp</label>
        <Turnstile siteKey={c.env.TURNSTILE_SITE_KEY} />
        <button class="btn btn-lg">Send enquiry</button>
      </form>
    </div>
  ))
})

publicRoutes.post('/enquiry', async (c) => {
  const f = await form(c)
  const back = c.req.header('referer')?.includes('/stay/') ? new URL(c.req.header('referer')!).pathname : '/enquiry'
  if (!(await verifyTurnstile(c.env, f['cf-turnstile-response'], clientIp(c)))) return redirectMsg(c, back, { err: 'Please complete the bot check and try again.' })
  if (!(await rateLimit(c.env, `enq:${clientIp(c)}`, 10, 3600))) return redirectMsg(c, back, { err: 'Too many enquiries from this connection. Please WhatsApp us instead.' })
  const phone = normalizePhone(f.phone)
  const name = str(f.guest_name, 80)
  if (!name || !phone) return redirectMsg(c, back, { err: 'Please enter your name and a valid phone number.' })
  const user = c.get('user')
  const email = str(f.email, 120) || null
  const propertyId = int(f.property_id) || null
  let destination = str(f.destination, 60) || null
  if (propertyId && !destination) destination = (await first<{ destination: string }>(c.env, 'SELECT destination FROM properties WHERE id = ?', propertyId))?.destination ?? null
  const checkIn = isDate(f.check_in) ? f.check_in : null
  const checkOut = isDate(f.check_out) && checkIn && f.check_out > checkIn ? f.check_out : null
  const source = ['chat', 'website'].includes(f.source) ? f.source : 'website'
  let message = str(f.message, 2000)
  // From the property page: note which room and how many the guest is interested in.
  const room = propertyId && int(f.room) ? await first<{ name: string }>(c.env, 'SELECT name FROM rooms WHERE id = ? AND property_id = ?', int(f.room), propertyId) : null
  if (str(f.offer)) message = `Offer code: ${str(f.offer, 30).toUpperCase()}${message ? '\n' + message : ''}`
  if (room) message = `Interested in: ${room.name} × ${Math.max(1, int(f.rooms, 1))}${message ? '\n' + message : ''}`
  const { id: enquiryId, code } = await createEnquiry(c.env, {
    userId: user && user.role === 'guest' ? user.id : null, name, phone, email, destination, propertyId, checkIn, checkOut,
    adults: Math.max(1, int(f.adults, 2)), children: Math.max(0, int(f.children)), budget: int(f.budget) || null, message, source, whatsappOptin: !!f.whatsapp_optin,
  })
  await recordAttribution(c.env, 'enquiry', enquiryId, { ...channelFromReferer(c.req.header('referer'), source === 'chat' ? 'chat' : undefined), ga: gaIds(c), meta: metaIds(c) })
  setCookie(c, 'meta_conversion', 'Lead', { path: `/enquiry/thanks/${code}`, httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:', maxAge: 120 })
  if (c.req.header('accept')?.includes('application/json')) return c.json({ ok: true, code })
  return c.redirect(`/enquiry/thanks/${code}`, 303)
})

publicRoutes.get('/enquiry/thanks/:code', async (c) => {
  const s = await getSettings(c.env)
  // GA4 counts the enquiry here (generate_lead, with its channel; never the enquiry number), after cookie consent.
  const lead = (await enquiryChannel(c.env, c.req.param('code'))) ?? undefined
  return page(c, { title: 'Enquiry sent', noindex: true, analyticsLead: lead }, (
    <div class="wrap narrow section center">
      <div class="big-check">✓</div>
      <h1>Thank you! We've got your enquiry.</h1>
      <p>Your enquiry number is <strong class="code">{c.req.param('code')}</strong>.</p>
      <p class="muted">Our team will reply on WhatsApp soon. Need us faster? <a href={`https://wa.me/${s.business.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent('Hi, my enquiry number is ' + c.req.param('code'))}`}>Message us on WhatsApp</a>.</p>
      <a class="btn" href="/search">Keep browsing</a>
    </div>
  ))
})

// ---------- 8. Offers ----------
publicRoutes.get('/offers', async (c) => {
  const offers = await all<{ code: string; title: string; description: string; discount_type: string; discount_value: number; max_discount: number | null; min_amount: number; valid_from: string; valid_to: string; property_ids: string | null }>(
    c.env,
    'SELECT * FROM coupons WHERE active = 1 AND public = 1 AND valid_to >= ? AND (usage_limit IS NULL OR used_count < usage_limit) ORDER BY valid_to',
    todayIST(),
  )
  const props = await all<{ id: number; name: string; slug: string }>(c.env, "SELECT id, name, slug FROM properties WHERE status = 'live'")
  const byId = new Map(props.map((p) => [p.id, p]))
  return page(c, { title: 'Offers', description: 'Current offers and coupon codes for Kerala stays.' }, (
    <div class="wrap section">
      <h1>Current offers</h1>
      {offers.length === 0 && <Empty>No offers right now — check back soon, or <a href="/enquiry">ask us for a deal</a>.</Empty>}
      <div class="grid grid-3">
        {offers.map((o) => {
          const ids = parseJson<number[] | null>(o.property_ids, null)
          return (
            <div class="card offer-card">
              <div class="offer-amt">{o.discount_type === 'pct' ? `${o.discount_value}% off` : `${money(o.discount_value)} off`}</div>
              <h3>{o.title || o.code}</h3>
              <p>{o.description}</p>
              <p>Code: <code class="code">{o.code}</code> — mention it in your enquiry and we'll apply it to your quote.</p>
              <a class="btn btn-sm" href={`/enquiry?offer=${encodeURIComponent(o.code)}`}>Enquire with this offer</a>
              <p class="muted small">Valid {fmtDate(o.valid_from)} – {fmtDate(o.valid_to)}{o.min_amount ? ` · min booking ${money(o.min_amount)}` : ''}{o.max_discount ? ` · up to ${money(o.max_discount)}` : ''}</p>
              <p class="small">Applies to: {ids?.length ? ids.map((id) => byId.get(id)).filter(Boolean).map((p, i) => <>{i > 0 && ', '}<a href={`/stay/${p!.slug}`}>{p!.name}</a></>) : 'all properties'}</p>
            </div>
          )
        })}
      </div>
    </div>
  ))
})

// ---------- 9. About / Contact / Policies ----------
// All stays A–Z by destination: one plain link to every live stay page, so each one is reachable by browsing
// (search shows at most 60, and only stays with a published price).
publicRoutes.get('/stays', async (c) => {
  const rows = await all<PropertyRow>(c.env, "SELECT id, name, slug, destination, type, stay_type, public_name, public_slug, star_category FROM properties WHERE status = 'live' ORDER BY destination, id")
  const groups = new Map<string, PropertyRow[]>()
  for (const r of rows) groups.set(r.destination, [...(groups.get(r.destination) ?? []), r])
  // A destination with a live landing page links there; others link to the destination search.
  const [catalog, pages] = await Promise.all([publicDestinations(c.env), enabledDestinationPages(c.env)])
  const pageFor = (d: string) => pages.find((pg) => catalogEntryFor(catalog, pg.name)?.aliases.includes(d))
  const groupHref = (d: string) => { const pg = pageFor(d); return pg ? destinationPath(pg.slug) : `/search?destination=${encodeURIComponent(d)}` }
  return page(c, { title: 'All stays in Kerala by destination', description: `Browse all ${rows.length} resorts, villas, homestays and houseboats on Go Sanchari, grouped by destination.` }, (
    <div class="wrap section stays-directory">
      <h1>All stays by destination</h1>
      <p class="muted">{rows.length} stays. Open any stay for photos, rooms and a personalised offer, or <a href="/search">search by dates and budget</a>.</p>
      <nav class="filter-chips" aria-label="Destinations">{[...groups.keys()].map((d) => <a class="chip" href={`#${slugifyAnchor(d)}`}>{d} ({groups.get(d)!.length})</a>)}</nav>
      {[...groups.entries()].map(([d, list]) => (
        <section id={slugifyAnchor(d)} class="stack-sm">
          <h2><a href={groupHref(d)}>Stays in {d}</a></h2>
          <ul class="stays-directory-list">
            {list.map((p) => <li><a href={`/stay/${encodeURIComponent(p.public_slug?.trim() || defaultPublicSlug(p))}`}>{p.public_name?.trim() || defaultPublicName(p)}</a> <span class="muted small">{stayTypeLabel(p)}</span></li>)}
          </ul>
        </section>
      ))}
    </div>
  ))
})
const slugifyAnchor = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

publicRoutes.get('/about', async (c) => {
  const [content, s] = await Promise.all([getContent(c.env), getSettings(c.env)])
  return page(c, { title: 'About Our Kerala Travel Team', description: `Learn about ${s.business.name}, our Kerala-based travel team, and how to contact us for help choosing a stay and requesting a personalised offer.` }, (
    <div class="wrap section about-page">
      <header class="about-heading"><h1>About {s.business.name}</h1><img src="/brand/logo-wide.webp" alt={s.business.name} width="302" height="80" /></header>
      <article class="about-story"><AboutContent text={content.about || DEFAULT_ABOUT} /><div class="about-contact"><a class="btn" href="/contact">Contact us</a></div></article>
    </div>
  ))
})

publicRoutes.get('/contact', async (c) => {
  const s = await getSettings(c.env)
  const content = await getContent(c.env)
  return page(c, { title: 'Contact Us for Kerala Stay Enquiries', description: `Contact ${s.business.name} by phone, WhatsApp or email for help with Kerala stays. Send your travel dates and requirements to request a personalised offer.` }, (
    <div class="wrap narrow section">
      <h1>Contact us</h1>
      <div class="grid grid-2">
        <div class="card">
          <h3>Talk to us</h3>
          <p><strong>Manish C Vijayan</strong></p>
          <p>📞 <a href="tel:+918714082100">+91 87140 82100</a></p>
          <p>📞 <a href={`tel:${s.business.phone.replace(/\s/g, '')}`}>{s.business.phone}</a></p>
          <p>💬 <a href={`https://wa.me/${s.business.whatsapp.replace(/\D/g, '')}`}>WhatsApp us</a></p>
          <p>✉️ <a href={`mailto:${s.business.email}`}>{s.business.email}</a></p>
          <p>🏢 {s.business.address}</p>
        </div>
        <div class="card">
          <h3>Need help with a stay?</h3>
          <p>Send an enquiry and our team will find the right place.</p>
          <a class="btn" href="/enquiry">Send enquiry</a>
          <p class="mt-sm"><a href="/help">Chat with our assistant</a></p>
        </div>
      </div>
      {content.faqs.length > 0 && (
        <section class="section-sm">
          <h2>FAQs</h2>
          {content.faqs.map((f) => <details class="faq"><summary>{f.q}</summary><p>{f.a}</p></details>)}
        </section>
      )}
    </div>
  ))
})

publicRoutes.get('/policies/:kind', async (c) => {
  const kind = c.req.param('kind') as 'privacy' | 'cancellation' | 'terms'
  const titles = { privacy: 'Privacy policy', cancellation: 'Cancellation and refund policy', terms: 'Terms and conditions' }
  if (!(kind in titles)) return c.notFound()
  const content = await getContent(c.env)
  const text = content.policies[kind] || 'This policy is being updated. Please contact us for details.'
  return page(c, { title: titles[kind] }, (
    <div class="wrap narrow section prose policy-page">
      <h1>{titles[kind]}</h1>
      <PolicyContent text={text} />
    </div>
  ))
})

// ---------- Wishlist toggle ----------
publicRoutes.post('/saved/:id', async (c) => {
  const user = c.get('user')
  const back = c.req.header('referer') ? new URL(c.req.header('referer')!).pathname + new URL(c.req.header('referer')!).search : '/my/saved'
  if (!user) return redirectMsg(c, '/login?next=' + encodeURIComponent(back), { ok: 'Log in to save properties.' })
  const pid = int(c.req.param('id'))
  const existing = await first(c.env, 'SELECT 1 FROM wishlist WHERE user_id = ? AND property_id = ?', user.id, pid)
  if (existing) await run(c.env, 'DELETE FROM wishlist WHERE user_id = ? AND property_id = ?', user.id, pid)
  else {
    const price = await first<{ p: number }>(c.env, 'SELECT MIN(base_rate) AS p FROM rooms WHERE property_id = ? AND active = 1', pid)
    await run(c.env, 'INSERT OR IGNORE INTO wishlist (user_id, property_id, saved_price) VALUES (?, ?, ?)', user.id, pid, price?.p ?? null)
  }
  return c.redirect(back, 303)
})

// ---------- 14. Quotation view (public link from WhatsApp) ----------
// Customer quote links carry private guest/payment information and must be rechecked.
publicRoutes.use('/q/*', async (c,next)=>{ c.header('Cache-Control','private, no-store'); await next() })

async function loadQuote(env: AppEnv['Bindings'], token: string) {
  const q = await first<QuotationRow>(env, 'SELECT * FROM quotations WHERE token = ? AND archived_at IS NULL', token)
  if (!q) return null
  const options = await all<QuoteOptionRow & { property_name: string; slug: string; destination: string; room_name: string; photo: string | null; description: string }>(
    env,
    `SELECT o.*, p.name AS property_name, p.slug, p.destination, p.description, r.name AS room_name,
       ${COVER_PHOTO_SQL} AS photo
     FROM quotation_options o JOIN properties p ON p.id = o.property_id JOIN rooms r ON r.id = o.room_id WHERE o.quotation_id = ? ORDER BY o.id`,
    q.id,
  )
  return { q, options }
}

publicRoutes.get('/q/:token', async (c) => {
  const data = await loadQuote(c.env, c.req.param('token'))
  if (!data || data.q.status === 'draft' || data.q.status === 'pending_approval') return page(c, { title: 'Quote not found', noindex: true }, <div class="wrap section"><Empty><h2>This quote link is not valid.</h2></Empty></div>, 404)
  const { q, options } = data
  // The guest's quotation: resort codes/aliases for every viewer, admins included (lib/privacy.ts).
  maskNames(c)
  const user = c.get('user')
  const viewerIsStaff = user && user.role !== 'guest'
  if (!viewerIsStaff) {
    await run(c.env, "UPDATE quotations SET view_count = view_count + 1, last_viewed_at = ?, status = CASE WHEN status = 'sent' THEN 'viewed' ELSE status END WHERE id = ?", nowIso(), q.id)
  }
  const expired = q.status === 'expired' || (q.valid_till != null && q.valid_till < todayIST())
  const closed = expired || ['accepted', 'declined'].includes(q.status)
  const names = await roomNames(c.env, options)
  const photos = await all<{ property_id: number; r2_key: string }>(c.env, `SELECT property_id, r2_key FROM property_photos WHERE media_type = 'image' AND r2_key != '' AND property_id IN (${options.map(() => '?').join(',') || 'NULL'}) ORDER BY (category = 'facade') DESC, sort LIMIT 40`, ...options.map((o) => o.property_id))
  const settings = await getSettings(c.env)
  const wa = settings.business.whatsapp.replace(/\D/g, '')
  const waLink = (text: string) => `https://wa.me/${wa}?text=${encodeURIComponent(text)}`
  const daysLeft = q.valid_till && !expired ? Math.round((Date.parse(q.valid_till) - Date.parse(todayIST())) / 86400000) : null
  const state = q.status === 'accepted' ? { cls: 'ok', label: 'Accepted' } : q.status === 'declined' ? { cls: 'off', label: 'Declined' } : expired ? { cls: 'off', label: 'Expired' } : { cls: 'live', label: daysLeft === 0 ? 'Valid today' : daysLeft != null && daysLeft <= 14 ? `Valid ${daysLeft} more day${daysLeft === 1 ? '' : 's'}` : 'Open' }
  const firstOpt = options[0]
  const multi = options.length > 1
  const firstName = (q.guest_name || '').trim().split(/\s+/)[0]

  return page(c, { title: `Your quote ${q.code}`, noindex: true, hideJourneyBanner: true }, (
    <div class="qapp" data-qapp>
      <header class="qapp-head">
        <div class="qapp-head-row"><span class="qapp-code">Quote {q.code}</span><span class={`qchip qchip-${state.cls}`}>{state.label}</span></div>
        <h1>{firstName ? `Hi ${firstName}, here’s your stay` : 'Your stay quote'}</h1>
        <p class="qapp-sub">Quote {q.code} for {q.guest_name}. This quotation is an offer, not a confirmed booking.</p>
        {q.valid_till && <p class={`qapp-valid${expired ? ' error' : ''}`}>{expired ? 'This quote has expired' : `Valid till ${fmtDate(q.valid_till)}`}</p>}
      </header>
      {q.status === 'accepted' && <div class="flash flash-ok qapp-card">Thank you — you accepted this quote. Our team will confirm your booking and share payment details on WhatsApp.</div>}
      {q.explainer && <AiNote label="In short">{q.explainer}</AiNote>}
      {q.message && <div class="qapp-msg"><span class="qapp-msg-from">From our travel advisor</span><p style="white-space:pre-line">{q.message}</p></div>}
      {multi && (
        <div class="qapp-tabs" role="tablist" aria-label="Quote options" data-qtabs hidden>
          {options.map((o, i) => <button type="button" role="tab" class="qtab" aria-selected={i === 0 ? 'true' : 'false'} aria-controls={`qopt-${o.id}`} data-qtab={o.id}><span>Option {i + 1}</span><strong>{money(o.total)}</strong></button>)}
        </div>
      )}
      {options.map((o, i) => {
        const pics = photos.filter((ph) => ph.property_id === o.property_id).slice(0, 8)
        const nights = nightsBetween(o.check_in, o.check_out)
        return (
          <article class="qopt" id={`qopt-${o.id}`} role={multi ? 'tabpanel' : undefined} data-qopt={o.id} data-qtotal={money(o.total)} data-qlabel={multi ? `Option ${i + 1}` : 'Total'}>
            {pics.length > 0 && (
              <div class="qgallery" data-qgallery>
                <div class="qgallery-track">{pics.map((ph, n) => <img src={mediaUrl(ph.r2_key, 800)} alt={`${o.property_name} photo ${n + 1}`} width="800" height="533" loading={i === 0 && n === 0 ? 'eager' : 'lazy'} decoding="async" />)}</div>
                {pics.length > 1 && <span class="qgallery-count" data-qcount>1 / {pics.length}</span>}
              </div>
            )}
            <div class="qopt-body">
              <h2>{multi && `Option ${i + 1}: `}{o.property_name}</h2>
              <p class="muted qopt-sub">{o.destination} · {roomsLabel(o, names)}{extraRoomsOf(o.extra_rooms).length ? ` (${totalRooms(o)} rooms)` : ''} · {o.meal_plan ? MEAL_PLANS[o.meal_plan] ?? o.meal_plan : 'Room only'}</p>
              <ul class="qfacts">
                <li><span>Check-in</span><strong>{fmtDate(o.check_in)}</strong></li>
                <li><span>Check-out</span><strong>{fmtDate(o.check_out)}</strong></li>
                <li><span>Nights</span><strong>{nights}</strong></li>
                <li><span>Guests</span><strong>{o.adults} adult{o.adults === 1 ? '' : 's'}{o.children ? ` + ${o.children} child${o.children === 1 ? '' : 'ren'}` : ''}</strong></li>
                <li><span>Rooms</span><strong>{totalRooms(o)}</strong></li>
                <li><span>Meals</span><strong>{o.meal_plan ? MEAL_PLANS[o.meal_plan] ?? o.meal_plan : 'Room only'}</strong></li>
              </ul>
              <div class="qprice">
                <div class="qprice-head"><span>Total for {nights} night{nights === 1 ? '' : 's'}</span><strong>{money(o.total)}</strong></div>
                <details class="qprice-more">
                  <summary>Price breakdown</summary>
                  <table class="breakdown">
                    <tr><td>Room charges</td><td>{money(o.subtotal)}</td></tr>
                    {o.discount > 0 && <tr><td>Discount</td><td>− {money(o.discount)}</td></tr>}
                    {o.extra_charges > 0 && <tr><td>{extrasLabel(o)}</td><td>{money(o.extra_charges)}</td></tr>}
                    <tr><td>{gstLabel(q.apply_gst)}</td><td>{money(o.taxes)}</td></tr>
                    <tr class="total"><td>Total</td><td>{money(o.total)}</td></tr>
                  </table>
                </details>
                <QuotationPayment total={o.total} advance={o.reported_advance} />
              </div>
              <a href={`/stay/${o.slug}`} target="_blank" class="qopt-link">View property details →</a>
              <p class="muted small qopt-note">🔒 The resort's name, contact number and exact location are shared on your booking confirmation voucher once the advance is received.</p>
              {!closed && (
                <form method="post" action={`/q/${q.token}/accept`} class="qopt-accept">
                  <input type="hidden" name="option" value={o.id} />
                  <button class="btn btn-lg">Accept this option ({money(o.total)})</button>
                </form>
              )}
            </div>
          </article>
        )
      })}
      <p class="qapp-balance">{BALANCE_STATEMENT}</p>
      <div class="qapp-list">
        {q.inclusions && <details class="qacc" open><summary>Included</summary><p style="white-space:pre-line">{quotationInclusions(q.inclusions, q.apply_gst)}</p></details>}
        {q.exclusions && <details class="qacc"><summary>Not included</summary><p style="white-space:pre-line">{q.exclusions}</p></details>}
        {q.payment_terms && <details class="qacc"><summary>Payment Terms &amp; Conditions</summary><p style="white-space:pre-line">{q.payment_terms}</p></details>}
        {!closed && (
          <details class="qacc">
            <summary>Ask a question or request changes</summary>
            <form method="post" action={`/q/${q.token}/feedback`} class="stack">
              <textarea name="message" rows={3} required maxlength={1000} placeholder="E.g. Can we check in a day later?"></textarea>
              <button class="btn btn-outline">Send to our team</button>
            </form>
          </details>
        )}
        {!closed && (
          <details class="qacc">
            <summary>Not interested?</summary>
            <form method="post" action={`/q/${q.token}/decline`} class="stack">
              <textarea name="message" rows={2} maxlength={500} placeholder="Optional: tell us why"></textarea>
              <button class="btn btn-outline btn-danger">Decline quote</button>
            </form>
          </details>
        )}
      </div>
      <div class="qbar" data-qbar>
        <a class="qbar-wa" href={waLink(`Hi, I have a question about quote ${q.code}.`)} target="_blank" rel="noopener" aria-label="Chat with us on WhatsApp">💬</a>
        {!closed && firstOpt ? (
          <form method="post" action={`/q/${q.token}/accept`} class="qbar-form">
            <div class="qbar-total"><span data-qbar-label>{multi ? 'Option 1' : 'Total'}</span><strong data-qbar-total>{money(firstOpt.total)}</strong></div>
            <input type="hidden" name="option" value={firstOpt.id} data-qbar-option />
            <button class="btn qbar-btn">Accept</button>
          </form>
        ) : (
          <a class="btn qbar-btn qbar-chat" href={waLink(`Hi, I'd like help with quote ${q.code}.`)} target="_blank" rel="noopener">Chat with our team</a>
        )}
      </div>
    </div>
  ))
})

publicRoutes.post('/q/:token/accept', async (c) => {
  const token = c.req.param('token')
  const data = await loadQuote(c.env, token)
  if (!data) return c.notFound()
  const { q, options } = data
  if (['accepted', 'declined', 'expired', 'draft', 'pending_approval'].includes(q.status) || (q.valid_till && q.valid_till < todayIST())) return redirectMsg(c, `/q/${token}`, { err: 'This quote can no longer be accepted.' })
  const f = await form(c)
  const o = options.find((x) => x.id === int(f.option))
  if (!o) return redirectMsg(c, `/q/${token}`, { err: 'Choose an option.' })
  // No online booking: the guest's acceptance goes to the team, who confirm the booking and collect payment.
  await run(c.env, "UPDATE quotations SET status = 'accepted', accepted_option_id = ?, updated_at = ? WHERE id = ?", o.id, nowIso(), q.id)
  const note = `Accepted quote ${q.code}: ${o.property_name}, ${fmtDate(o.check_in)} – ${fmtDate(o.check_out)}, ${money(o.total)}`
  if (q.enquiry_id) {
    await run(c.env, "INSERT INTO messages (enquiry_id, sender, channel, body) VALUES (?, 'guest', 'website', ?)", q.enquiry_id, note)
    await run(c.env, "UPDATE enquiries SET waiting_on = 'us', urgent = 1, last_guest_msg_at = ?, updated_at = ? WHERE id = ?", nowIso(), nowIso(), q.enquiry_id)
  }
  await run(c.env, "UPDATE tasks SET status = 'done' WHERE quotation_id = ? AND status = 'open'", q.id)
  await run(c.env, 'INSERT INTO tasks (assigned_to, enquiry_id, quotation_id, guest_name, phone, reason, due_at) VALUES (?, ?, ?, ?, ?, ?, ?)', q.staff_id, q.enquiry_id, q.id, q.guest_name, q.phone, `${q.guest_name} accepted ${q.code} — record the advance and request final Admin booking confirmation`, nowIso())
  await notifyStaff(c.env, 'quote_accepted', `${q.guest_name} ${note}. Record the advance and request final Admin booking confirmation.`)
  await logActivity(c.env, null, 'quote.accepted', 'quotation', q.id, { option: o.id, total: o.total })
  await recordAttribution(c.env, 'quote', q.id, { channel: 'quote_link', ga: gaIds(c), meta: metaIds(c) })
  setCookie(c, 'meta_conversion', 'BookNow', { path: `/q/${token}`, httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:', maxAge: 120 })
  return redirectMsg(c, `/q/${token}`, { ok: 'Thank you! Our team will confirm your booking shortly.' })
})

async function quoteFeedback(c: Context<AppEnv>, status: 'changes_requested' | 'declined') {
  const token = c.req.param('token')!
  const q = await first<QuotationRow>(c.env, 'SELECT * FROM quotations WHERE token = ? AND archived_at IS NULL', token)
  if (!q) return c.notFound()
  const f = await form(c)
  const msg = str(f.message, 1000)
  await run(c.env, 'UPDATE quotations SET status = ?, guest_feedback = ?, updated_at = ? WHERE id = ?', status, msg || null, nowIso(), q.id)
  if (q.enquiry_id) {
    await run(c.env, "INSERT INTO messages (enquiry_id, sender, channel, body) VALUES (?, 'guest', 'website', ?)", q.enquiry_id, `${status === 'declined' ? 'Declined quote' : 'Asked for changes on quote'} ${q.code}${msg ? ': ' + msg : ''}`)
    await run(c.env, "UPDATE enquiries SET waiting_on = 'us', last_guest_msg_at = ?, updated_at = ? WHERE id = ?", nowIso(), nowIso(), q.enquiry_id)
  }
  if (q.staff_id) {
    await run(c.env, "INSERT INTO tasks (assigned_to, enquiry_id, quotation_id, guest_name, phone, reason, due_at) VALUES (?, ?, ?, ?, ?, ?, ?)", q.staff_id, q.enquiry_id, q.id, q.guest_name, q.phone, status === 'declined' ? `Quote ${q.code} declined — ask why / offer alternative` : `Guest asked for changes on ${q.code}`, nowIso())
  }
  await logActivity(c.env, null, `quote.${status}`, 'quotation', q.id, { message: msg })
  return redirectMsg(c, `/q/${token}`, { ok: status === 'declined' ? 'Thanks for letting us know.' : 'Sent! Our team will get back to you shortly.' })
}
publicRoutes.post('/q/:token/feedback', (c) => quoteFeedback(c, 'changes_requested'))
publicRoutes.post('/q/:token/decline', (c) => quoteFeedback(c, 'declined'))

// ---------- Media from R2 ----------
publicRoutes.get('/media/*', async (c) => {
  const key = decodeURIComponent(c.req.path.replace(/^\/media\//, ''))
  if (!key || key.includes('..') || key.startsWith('invoices/') || key.startsWith('voice/') || key.startsWith('private/')) return c.notFound()
  // Byte ranges let browsers seek in uploaded videos.
  const m = (c.req.header('range') ?? '').match(/^bytes=(\d*)-(\d*)$/)
  let range: R2Range | undefined
  if (m && (m[1] || m[2]) && !/\.jpe?g$/i.test(key)) range = m[1] ? { offset: Number(m[1]), ...(m[2] ? { length: Number(m[2]) - Number(m[1]) + 1 } : {}) } : { suffix: Number(m[2]) }
  const obj = await c.env.MEDIA.get(key, range ? { range } : undefined)
  if (!obj) return c.notFound()
  const h = new Headers()
  obj.writeHttpMetadata(h)
  h.set('etag', obj.httpEtag)
  h.set('accept-ranges', 'bytes')
  h.set('cache-control', 'public, max-age=31536000, immutable')
  if (range && 'body' in obj) {
    const r = obj.range as { offset?: number; length?: number; suffix?: number } | undefined
    const offset = r?.suffix != null ? Math.max(0, obj.size - r.suffix) : r?.offset ?? 0
    const length = r?.length ?? obj.size - offset
    h.set('content-range', `bytes ${offset}-${offset + length - 1}/${obj.size}`)
    h.set('content-length', String(length))
    return new Response(obj.body, { status: 206, headers: h })
  }
  // Photos may carry the resort's GPS position in their EXIF data: strip it before anyone downloads it.
  if (/^image\/jpe?g$/i.test(h.get('content-type') ?? '') || /\.jpe?g$/i.test(key)) {
    const bytes = stripJpegMetadata(new Uint8Array(await (obj as R2ObjectBody).arrayBuffer()))
    h.set('content-length', String(bytes.length))
    h.delete('accept-ranges')
    return new Response(bytes, { headers: h })
  }
  return new Response((obj as R2ObjectBody).body, { headers: h })
})


/** Guests share a stay with family: WhatsApp (they pick the chat) and the phone's share sheet / copy link. */
function ShareButtons({ url, title }: { url: string; title: string }) {
  return (
    <div class="share-row">
      <a class="btn btn-sm btn-wa" href={`https://wa.me/?text=${encodeURIComponent(`${title}\n${url}`)}`} target="_blank" rel="noopener">Share on WhatsApp</a>
      <button type="button" class="btn btn-sm btn-outline" data-share={url} data-share-title={title}>Share / copy link</button>
    </div>
  )
}

/** Room price shown on property and room pages: Direct (guest) rate for everyone, plus the Staff rate for logged-in staff. */
function RoomRate({ rate, staffView }: { rate: DisplayRate | undefined; staffView: boolean }) {
  return (
    <>
      {rate?.direct
        ? <><div class="price">{rate.from ? <small class="muted">from </small> : null}{money(rate.direct)}</div><div class="muted small">per night{rate.from ? '' : ' tonight'} · final price depends on your dates</div></>
        : <p class="muted small">For a personalised offer, fill in your details below and enquire.</p>}
      {staffView && <div class="small internal">Staff rate: {rate?.staff ? money(rate.staff) : 'Not supplied'}</div>}
      {staffView && rate?.source && <div class="small muted rate-source">{rate.source}</div>}
    </>
  )
}

// ---------- Room category page (shareable link: staff send it to guests on WhatsApp) ----------
publicRoutes.get('/stay/:slug/room/:roomId', async (c) => {
  const p = await findStay(c.env, c.req.param('slug'))
  const user = c.get('user')
  const isStaffUser = !!user && user.role !== 'guest'
  const r = p ? await first<RoomRow>(c.env, 'SELECT * FROM rooms WHERE id = ? AND property_id = ?', int(c.req.param('roomId')), p.id) : null
  if (!p || !r || ((p.status !== 'live' || !r.active) && !isStaffUser)) return page(c, { title: 'Not found' }, <div class="wrap section"><Empty><h2>This room is not available</h2><a href="/search">Browse stays</a></Empty></div>, 404)
  const settings = await getSettings(c.env)
  const photos = await all<PhotoRow>(c.env, "SELECT * FROM property_photos WHERE property_id = ? AND room_id = ? AND media_type = 'image' AND r2_key != '' ORDER BY sort, id", p.id, r.id)
  const roomPricing = (await loadPricingMany(c.env, [p.id])).get(r.id)
  const roomRate = roomPricing ? displayRate(roomPricing.room, roomPricing.seasons, todayIST()) : undefined
  const am = parseJson<string[]>(r.facilities, [])
  const t = settings.images_transform
  return page(c, {
    title: `${r.name} · ${p.name}`,
    description: `${r.name} at ${p.name}, ${p.destination}. Up to ${r.capacity} guests${r.bed_type ? `, ${r.bed_type}` : ''}. Photos, amenities and rates.`,
    image: photos[0] ? new URL(mediaUrl(photos[0].r2_key, 1200, t), c.req.url).toString() : undefined,
  }, (
    <div class="section"><div class="wrap stack">
      <a href={`/stay/${p.slug}#rooms`} class="small">← {p.name}</a>
      <div class="row-between">
        <div>
          <h1>{r.name}</h1>
          <div class="muted">{p.name} · 📍 {p.destination}</div>
          <ShareButtons url={new URL(`/stay/${p.slug}/room/${r.id}`, c.env.SITE_URL).href} title={`${r.name} · ${p.name}, ${p.destination}`} />
        </div>
        <div class="room-price">
          <RoomRate rate={roomRate} staffView={isStaffUser} />
          <PlanNote plan={p.rate_meal_plan} />
        </div>
      </div>
      {photos.length > 0
        ? <div class="room-gallery" data-gallery>{photos.map((m) => <a href={mediaUrl(m.r2_key, 1600, t)} data-full><img src={mediaUrl(m.r2_key, 800, t)} alt={photoAlt(m, r.name)} loading="lazy" />{m.caption && <span class="cap">{m.caption}</span>}</a>)}</div>
        : <p class="muted">Photos of this room are coming soon.</p>}
      <div class="card stack">
        <div class="room-meta">
          <span>👥 {(r.base_guests ?? r.capacity) < r.capacity ? `Rate for ${r.base_guests} guests · up to ${r.capacity}` : `Up to ${r.capacity} guests`}{r.max_adults ? ` (max ${r.max_adults} adults` + (r.max_children != null ? `, ${r.max_children} children)` : ')') : ''}</span>
          {r.bed_type && <span>🛏 {r.bed_type}</span>}
          {r.size_sqft && <span>📐 {r.size_sqft} sq ft</span>}
          {r.room_view && <span>🪟 {r.room_view} view</span>}
        </div>
        {r.description && <p>{r.description}</p>}
        {r.inclusions && <div class="small">Includes: {r.inclusions}</div>}
        {(r.base_guests ?? r.capacity) < r.capacity && r.extra_adult_rate ? <div class="small">Extra guest: {money(r.extra_adult_rate)}/adult{r.extra_child_rate != null && r.extra_child_rate !== r.extra_adult_rate ? `, ${r.extra_child_rate ? money(r.extra_child_rate) : 'free'}/child` : ''} per night (above {r.base_guests} guests)</div> : null}
        {am.length > 0 && <AmenityList items={am} label="Room amenities" labels={{ ...FACILITIES, ...ROOM_AMENITIES }} />}
        <div class="row wrap-row">
          <a class="btn" href={`/stay/${p.slug}?room=${r.id}`}>Enquire about this room</a>
          <a class="btn btn-outline" href={`/stay/${p.slug}`}>See the whole property</a>
        </div>
      </div>
    </div></div>
  ))
})
