// Public Package Builder (/plan): destinations → resorts → cab → sightseeing → optimized itinerary → enquiry.
// The estimate is plain code from public room rates and the cab rates in Admin → Settings. Staff send the real quote.

import { gaIds, metaIds, recordAttribution } from '../lib/attribution'
import { Hono } from 'hono'
import { setCookie } from 'hono/cookie'
import type { AppEnv } from '../env'
import { page } from '../views/layout'
import { jsonScript, Turnstile } from '../views/components'
import { all, run } from '../lib/db'
import { aiEnabled, aiJson } from '../lib/ai'
import { rateLimit } from '../lib/auth'
import { COVER_PHOTO_SQL, stayTypeLabel } from '../lib/catalog'
import { createEnquiry } from '../lib/enquiries'
import { mediaUrl, verifyTurnstile } from '../lib/integrations'
import { FACILITIES } from '../lib/search'
import { getSettings } from '../lib/settings'
import { coordsFor, estimatePackage, memberPrice, PICKUP_POINTS, premiumActive, roomsFor, routeKm, spotsFor, type CabOption, type Spot } from '../lib/package-builder'
import { phonepeConfigured, phonepeEnv } from '../lib/phonepe'
import type { NearbyPlace } from '../lib/types'
import { addDays, fmtDate, int, isDate, money, normalizePhone, parseJson, randomToken, str, todayIST } from '../lib/util'
import { clientIp } from './helpers'
import { propertyCode } from '../lib/privacy'

export const packageBuilderRoutes = new Hono<AppEnv>()

interface StayRow { id: number; destination: string; type: string; rating_avg: number; rating_count: number; facilities: string; meal_plans: string; nearby: string; featured: number; price: number | null; photo: string | null }
export interface PlanStay { id: number; code: string; type: string; rating: number; reviews: number; price: number; photo: string; facilities: string[]; pool: boolean; unique: boolean; meals: string[] }
export interface PlanDestination { name: string; image: string; /** Backup photos, '|'-separated, used if the main image fails to load. */ fallback: string; blurb: string; coords: [number, number] | null; spots: Spot[]; stays: PlanStay[] }

const UNIQUE_TYPES = new Set(['treehouse', 'glamping', 'houseboat', 'heritage', 'farmstay'])
const MAX_STAYS = 14

/** Short public code for a stay, e.g. GS-007. The name is shared by staff in the quote. */
export const stayCode = propertyCode

const townKey = (s: string) => s.toLowerCase().split(',')[0].trim()

/** Destinations with their live stays (public rates only, never staff or net rates). */
export async function planDestinations(env: AppEnv['Bindings'], transform = false): Promise<PlanDestination[]> {
  const [masters, rows] = await Promise.all([
    all<{ name: string; image: string | null; blurb: string | null }>(env, 'SELECT name, image, blurb FROM destinations ORDER BY sort, name'),
    all<StayRow>(env, `SELECT p.id, p.destination, COALESCE(p.stay_type, p.type) AS type, p.rating_avg, p.rating_count, p.facilities, p.meal_plans, p.nearby, p.featured,
      (SELECT MIN(base_rate) FROM rooms r WHERE r.property_id = p.id AND r.active = 1 AND r.base_rate > 0) AS price, ${COVER_PHOTO_SQL} AS photo
      FROM properties p WHERE p.status = 'live' ORDER BY p.featured DESC, p.rating_avg DESC, p.id DESC`),
  ])
  const byTown = new Map<string, PlanDestination>()
  const add = (name: string, image: string | null, blurb: string | null) => {
    const k = townKey(name)
    if (!k || byTown.has(k)) return
    byTown.set(k, { name: name.split(',')[0].trim(), image: image && !image.includes('placeholder') ? mediaUrl(image, 600, transform) : '', fallback: '', blurb: blurb ?? '', coords: coordsFor(name), spots: spotsFor(name), stays: [] })
  }
  for (const m of masters) add(m.name, m.image, m.blurb)
  const nearbySpots = new Map<string, Spot[]>()
  for (const r of rows) {
    const parts = r.destination.toLowerCase().split(',').map((s) => s.trim())
    let k = parts.find((p) => byTown.has(p))
    if (!k) { add(r.destination, null, null); k = townKey(r.destination) }
    const d = byTown.get(k)
    if (!d) continue
    const facilities = parseJson<string[]>(r.facilities, [])
    const photo = r.photo ? mediaUrl(r.photo, 600, transform) : '/placeholder.svg'
    if (!d.image && r.photo) d.image = photo
    for (const n of parseJson<NearbyPlace[]>(r.nearby, [])) {
      if (!['attraction', 'viewpoint', 'waterfall', 'beach'].includes(n.kind) || !n.name) continue
      const list = nearbySpots.get(k) ?? []
      if (!list.some((s) => s.name.toLowerCase() === n.name.toLowerCase())) list.push({ name: n.name.slice(0, 60), blurb: 'Near your stay', km: Number(n.km) || 0 })
      nearbySpots.set(k, list)
    }
    if (d.stays.length >= MAX_STAYS) continue
    d.stays.push({
      id: r.id, code: stayCode(r.id), type: stayTypeLabel({ stay_type: r.type, type: r.type }), rating: Math.round((r.rating_avg || 0) * 10) / 10, reviews: r.rating_count || 0,
      price: Math.max(0, Math.round(r.price ?? 0)), photo, facilities: facilities.slice(0, 4).map((f) => FACILITIES[f] ?? f), pool: facilities.includes('pool'),
      unique: UNIQUE_TYPES.has(r.type), meals: parseJson<string[]>(r.meal_plans, []),
    })
  }
  for (const [k, extra] of nearbySpots) {
    const d = byTown.get(k)!
    for (const s of extra) if (!d.spots.some((x) => x.name.toLowerCase() === s.name.toLowerCase())) d.spots.push(s)
  }
  const list = [...byTown.values()]
  for (const d of list) {
    if (!d.image) d.image = '/demo/hills.svg'
    const backups = d.stays.map((x) => x.photo).filter((u) => u !== d.image && !u.includes('placeholder'))
    d.fallback = [...new Set(backups)].slice(0, 3).concat(d.image === '/demo/hills.svg' ? [] : ['/demo/hills.svg']).join('|')
  }
  // Destinations with the most live stays first (the sort is stable, so ties keep the admin order).
  return list.filter((d) => d.stays.length || d.spots.length).sort((a, b) => b.stays.length - a.stays.length)
}

/** Home page strip: the busiest destinations, each with a real photo (its own image or a stay's cover photo). */
export async function homePlanDestinations(env: AppEnv['Bindings'], transform = false, limit = 10): Promise<{ name: string; image: string; fallback: string; stays: number }[]> {
  const key = `cache:home-plan:v2:${transform ? 1 : 0}`
  const cached = await env.KV.get<{ name: string; image: string; fallback: string; stays: number }[]>(key, 'json').catch(() => null)
  if (cached) return cached
  const list = (await planDestinations(env, transform))
    .filter((d) => d.stays.length > 0)
    .map((d) => ({ name: d.name, image: d.image.includes('placeholder') ? (d.stays.find((x) => !x.photo.includes('placeholder'))?.photo ?? d.image) : d.image, fallback: d.fallback, stays: d.stays.length }))
    .slice(0, limit)
  await env.KV.put(key, JSON.stringify(list), { expirationTtl: 300 }).catch(() => {})
  return list
}

packageBuilderRoutes.get('/plan', async (c) => {
  const settings = await getSettings(c.env)
  if (!settings.package_builder.enabled) return c.redirect('/enquiry', 302)
  const [dests, coupons] = await Promise.all([
    planDestinations(c.env, settings.images_transform),
    all<{ code: string; title: string; discount_type: string; discount_value: number; max_discount: number | null; valid_to: string }>(
      c.env, 'SELECT code, title, discount_type, discount_value, max_discount, valid_to FROM coupons WHERE active = 1 AND public = 1 AND valid_to >= ? AND valid_from <= ? ORDER BY valid_to LIMIT 4', todayIST(), todayIST(),
    ),
  ])
  const q = (k: string) => c.req.query(k) ?? ''
  const today = todayIST()
  const names = new Set(dests.map((d) => d.name.toLowerCase()))
  const picked = (c.req.queries('d') ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter((v) => names.has(v.toLowerCase()))
  const prefill = {
    dests: [...new Set(picked.map((v) => dests.find((d) => d.name.toLowerCase() === v.toLowerCase())!.name))].slice(0, 6),
    checkIn: isDate(q('in')) && q('in') >= today ? q('in') : '',
    checkOut: isDate(q('out')) && isDate(q('in')) && q('out') > q('in') ? q('out') : '',
    adults: Math.min(40, Math.max(0, int(q('adults')))),
    kids: Math.min(20, Math.max(0, int(q('kids')))),
  }
  const data = {
    today, defaultIn: addDays(today, 14), dests, pickups: PICKUP_POINTS.map((p) => ({ name: p.name, coords: [p.lat, p.lng] })),
    cabs: settings.package_builder.cabs, coupons: coupons.map((x) => ({ code: x.code, title: x.title || (x.discount_type === 'pct' ? `${x.discount_value}% off` : `${money(x.discount_value)} off`), valid: fmtDate(x.valid_to) })),
    whatsapp: settings.business.whatsapp.replace(/\D/g, ''), ai: await aiEnabled(c.env, 'package_ai').catch(() => false), prefill,
    premium: premiumActive(settings.package_builder.premium) ? { fee: settings.package_builder.premium.fee, pct: settings.package_builder.premium.discount_pct, online: phonepeConfigured(c.env) } : null,
  }
  const steps = ['Trip Setup', 'Resort', 'Cab', 'Sightseeing', 'AI Optimize']
  return page(c, {
    title: 'Package Builder — Plan your Kerala trip',
    description: 'Build your own Kerala holiday package: pick destinations, resorts, a cab and sightseeing, and get an instant indicative estimate.',
    head: <><script src="/package-builder.js" defer></script>{jsonScript('plan-data', data)}</>,
  }, (
    <div class="pb" data-pb>
      <section class="pb-hero">
        <div class="wrap">
          <h1>Your <em>Dream Trip</em> Starts Here</h1>
          <p>Choose your destinations, stays and cab. We'll take care of the rest.</p>
        </div>
      </section>
      <div class="wrap pb-wrap">
        <nav class="pb-steps" aria-label="Package steps" data-pb-steps>
          {steps.map((s, i) => <button type="button" class="pb-step" data-step={i + 1} aria-current={i === 0 ? 'step' : undefined}><span class="pb-step-n">{i + 1}</span><span class="pb-step-l">{s}</span></button>)}
        </nav>
        <div class="pb-layout">
          <main class="pb-main card">
            <div class="pb-panel" data-pb-panel aria-live="polite">
              <div class="pb-loading"><span class="pb-spinner"></span> Loading your trip planner…</div>
              <noscript><p>The package builder needs JavaScript. You can still <a href="/enquiry">send us an enquiry</a> and our team will plan your trip.</p></noscript>
            </div>
            <div class="pb-actions" data-pb-actions></div>
          </main>
          <aside class="pb-snap card" data-pb-snap aria-label="Your trip snapshot"></aside>
        </div>
        <div class="pb-final" data-pb-final hidden></div>
        <p class="pb-foot">{settings.business.name} • {settings.business.address} • Trusted Kerala Stays &amp; Holiday Planners</p>
      </div>
      <div class="pb-sheet-backdrop" data-pb-backdrop hidden></div>
      <div class="pb-sheet" data-pb-sheet role="dialog" aria-modal="true" aria-labelledby="pb-sheet-title" hidden>
        <div class="pb-sheet-grip" aria-hidden="true"></div>
        <div data-pb-sheet-body></div>
        <form class="stack pb-proceed" data-pb-proceed hidden>
          <h2 id="pb-sheet-title">Almost there!</h2>
          <p class="muted small">Share your details and our travel expert will send the final quote on WhatsApp, usually within an hour (9am–9pm).</p>
          <label class="field"><span class="field-label">Your name</span><input name="name" required maxlength={80} autocomplete="name" value={c.get('user')?.name ?? ''} /></label>
          <label class="field"><span class="field-label">Phone (WhatsApp)</span><input name="phone" required inputmode="tel" maxlength={20} autocomplete="tel" value={c.get('user')?.phone ?? ''} /></label>
          <label class="field"><span class="field-label">Email (optional)</span><input name="email" type="email" maxlength={120} autocomplete="email" value={c.get('user')?.email ?? ''} /></label>
          <label class="check"><input type="checkbox" name="whatsapp_optin" value="1" checked /> Send me updates on WhatsApp</label>
          <Turnstile siteKey={c.env.TURNSTILE_SITE_KEY} />
          <p class="error small" data-pb-error hidden></p>
          <button class="btn btn-lg pb-cta" data-pb-submit>Send my package request →</button>
        </form>
      </div>
    </div>
  ))
})

interface PlanBody {
  name?: string; phone?: string; email?: string; whatsapp_optin?: boolean; turnstile?: string; premium?: boolean
  plan?: {
    checkIn?: string; adults?: number; kids?: number; rooms?: number; pickup?: string; drop?: string; meal?: string
    stops?: { name?: string; nights?: number; stay?: number; spots?: string[][] }[]
    cab?: string | null; cabMode?: string; coupon?: string; request?: string
  }
}

const MEALS: Record<string, string> = { EP: 'Room only (EP)', CP: 'Room + Breakfast (CP)', MAP: 'Breakfast + Dinner (MAP)', AP: 'All meals (AP)' }

/** Turns a submitted plan into a checked, priced summary from the database (the browser's numbers are not trusted). */
export async function summarisePlan(env: AppEnv['Bindings'], cabs: CabOption[], raw: NonNullable<PlanBody['plan']>) {
  const dests = await planDestinations(env)
  const byName = new Map(dests.map((d) => [d.name.toLowerCase(), d]))
  const stops = (raw.stops ?? []).slice(0, 6).flatMap((s) => {
    const d = byName.get(String(s.name ?? '').toLowerCase())
    if (!d) return []
    const stay = d.stays.find((x) => x.id === Number(s.stay)) ?? null
    const spots = (Array.isArray(s.spots) ? s.spots : []).slice(0, 15).map((day) => (Array.isArray(day) ? day : []).slice(0, 8).map((n) => str(n, 60)).filter(Boolean))
    return [{ dest: d, nights: Math.min(30, Math.max(1, Math.floor(Number(s.nights) || 1))), stay, spots }]
  })
  const checkIn = isDate(raw.checkIn) ? raw.checkIn! : null
  const nights = stops.reduce((n, s) => n + s.nights, 0)
  const checkOut = checkIn && nights ? addDays(checkIn, nights) : null
  const adults = Math.min(40, Math.max(1, Math.floor(Number(raw.adults) || 2)))
  const kids = Math.min(20, Math.max(0, Math.floor(Number(raw.kids) || 0)))
  const rooms = Math.min(20, Math.max(1, Math.floor(Number(raw.rooms) || roomsFor(adults))))
  const pickup = PICKUP_POINTS.find((p) => p.name === raw.pickup) ?? PICKUP_POINTS[0]
  const drop = PICKUP_POINTS.find((p) => p.name === raw.drop) ?? pickup
  const cab = cabs.find((x) => x.key === raw.cab) ?? null
  const cabMode = raw.cabMode === 'km' ? 'km' : 'day'
  const km = routeKm([[pickup.lat, pickup.lng], ...stops.map((s) => s.dest.coords), [drop.lat, drop.lng]])
  const est = estimatePackage({ stays: stops.map((s) => ({ nights: s.nights, rate: s.stay?.price ?? 0 })), rooms, cab, cabMode, days: nights + 1, km })
  const meal = MEALS[raw.meal ?? ''] ? raw.meal! : 'CP'
  const lines = [
    `📦 Package Builder request`,
    `Route: ${[pickup.name, ...stops.map((s) => s.dest.name), drop.name].join(' → ')}${km ? ` (~${km} km)` : ''}`,
    `Dates: ${checkIn ? fmtDate(checkIn) : 'flexible'}${checkOut ? ` → ${fmtDate(checkOut)}` : ''} · ${nights} night${nights === 1 ? '' : 's'}`,
    `Guests: ${adults} adult${adults === 1 ? '' : 's'}${kids ? `, ${kids} kid${kids === 1 ? '' : 's'}` : ''} · ${rooms} room${rooms === 1 ? '' : 's'} · ${MEALS[meal]}`,
    ...stops.map((s) => `🏨 ${s.dest.name} · ${s.nights}N · ${s.stay ? `${s.stay.code} (property #${s.stay.id}, ${s.stay.type})${s.stay.price ? ` from ${money(s.stay.price)}/night` : ''}` : 'no room needed / staff to suggest'}`),
    `🚗 Cab: ${cab ? `${cab.name} · ${cabMode === 'km' ? `per km + bata` : `${nights + 1} days per-day slab`} · ~${money(est.cab)}` : 'not needed'}`,
    ...stops.flatMap((s) => s.spots.map((d, i) => (d.length ? `📍 ${s.dest.name} day ${i + 1}: ${d.join(', ')}` : '')).filter(Boolean)),
    `Indicative estimate: ${money(est.total)} (stay ${money(est.stay)} + cab ${money(est.cab)}; GST, tickets and meal-plan difference extra)`,
  ]
  const coupon = str(raw.coupon, 30).toUpperCase()
  if (coupon) lines.push(`Offer code: ${coupon}`)
  const request = str(raw.request, 600)
  if (request) lines.push(`Special request: ${request}`)
  return { stops, checkIn, checkOut, adults, kids, rooms, est, km, message: lines.join('\n').slice(0, 2000) }
}

packageBuilderRoutes.post('/plan/enquiry', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as PlanBody
  if (!(await verifyTurnstile(c.env, body.turnstile, clientIp(c)))) return c.json({ error: 'Please complete the bot check and try again.' }, 400)
  if (!(await rateLimit(c.env, `enq:${clientIp(c)}`, 10, 3600))) return c.json({ error: 'Too many requests from this connection. Please WhatsApp us instead.' }, 429)
  const name = str(body.name, 80)
  const phone = normalizePhone(body.phone)
  if (!name || !phone) return c.json({ error: 'Please enter your name and a valid phone number.' }, 400)
  const settings = await getSettings(c.env)
  const s = await summarisePlan(c.env, settings.package_builder.cabs, body.plan ?? {})
  if (!s.stops.length) return c.json({ error: 'Please choose at least one destination.' }, 400)
  const user = c.get('user')
  const premium = body.premium === true && premiumActive(settings.package_builder.premium) ? settings.package_builder.premium : null
  let message = s.message
  if (premium) {
    const member = memberPrice(s.est.total, premium.discount_pct)
    message = `⭐ Premium membership requested · fee ${money(premium.fee)} · member price ${money(member)} (${premium.discount_pct}% off ${money(s.est.total)})\n${message}`.slice(0, 2000)
  }
  const { id: enquiryId, code } = await createEnquiry(c.env, {
    userId: user && user.role === 'guest' ? user.id : null, name, phone, email: str(body.email, 120) || null,
    destination: s.stops[0].dest.name, propertyId: s.stops.find((x) => x.stay)?.stay?.id ?? null, checkIn: s.checkIn, checkOut: s.checkOut,
    adults: s.adults, children: s.kids, budget: s.est.total || null, message, source: 'website', whatsappOptin: body.whatsapp_optin !== false,
  })
  await recordAttribution(c.env, 'enquiry', enquiryId, { channel: 'package_builder', ga: gaIds(c), meta: metaIds(c) })
  setCookie(c, 'meta_conversion', 'Lead', { path: `/enquiry/thanks/${code}`, httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:', maxAge: 120 })
  let pay: string | null = null
  if (premium && phonepeConfigured(c.env)) {
    const token = randomToken(24)
    const expires = new Date(Date.now() + 2 * 86400000).toISOString()
    await run(c.env, `INSERT INTO payment_links (token, booking_ref, guest_name, guest_phone, amount, note, mode, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      token, code, name, phone, premium.fee, 'Go Sanchari Premium Membership', phonepeEnv(c.env), expires)
    pay = `${(c.env.SITE_URL || new URL(c.req.url).origin).replace(/\/$/, '')}/pay/${token}`
  }
  return c.json({ ok: true, code, redirect: `/enquiry/thanks/${code}`, pay })
})

// "Ask AI": short trip tips for a custom request. AI suggests; staff confirm everything in the quote.
packageBuilderRoutes.post('/plan/ask', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { request?: string; route?: string }
  const request = str(body.request, 400)
  if (!request) return c.json({ tips: [] })
  if (!(await rateLimit(c.env, `plan-ai:${clientIp(c)}`, 12, 3600)) || !(await aiEnabled(c.env, 'package_ai'))) return c.json({ tips: [], handoff: true })
  const raw = await aiJson<{ tips?: unknown }>(c.env, 'package_ai', {
    size: 'small', maxTokens: 300,
    system: 'You are a friendly Kerala travel planner. Give 2 to 4 short, practical tips (max 25 words each) for the traveller\'s request on their route. ' +
      'Never quote prices, availability or bookings — say the team will confirm those. Return ONLY JSON: {"tips": ["..."]}',
    prompt: `Route: ${str(body.route, 300)}\nRequest: ${request}`,
  }).catch(() => null)
  const tips = Array.isArray(raw?.tips) ? raw!.tips.filter((t): t is string => typeof t === 'string').slice(0, 4).map((t) => t.slice(0, 200)) : []
  return c.json({ tips, handoff: !tips.length })
})

