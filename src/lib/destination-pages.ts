// SEO landing pages for destinations: /destinations/<slug>. The page is the normal stay search with the destination
// fixed, plus editable copy (Admin → Content → Destinations). Listings, counts and categories come from live data.
import type { Env } from '../env'
import type { PropertyCard } from './types'
import { all, first } from './db'
import { parseJson } from './util'
import { matchingDestinations, type PublicDestination } from './public-destinations'

export interface DestinationPage {
  id: number
  name: string
  slug: string
  image: string | null
  blurb: string | null
  page_enabled: number
  banner: string | null
  h1: string | null
  tagline: string | null
  seo_title: string | null
  seo_description: string | null
  intro: string | null
  content: string | null
  faqs: string
  page_updated_at: string | null
}

export interface DestinationFaq { q: string; a: string }

export const DESTINATION_PAGE_PREFIX = '/destinations/'
export const destinationPath = (slug: string) => `${DESTINATION_PAGE_PREFIX}${slug}`

export async function destinationPageBySlug(env: Env, slug: string): Promise<DestinationPage | null> {
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) return null
  return first<DestinationPage>(env, 'SELECT * FROM destinations WHERE slug = ?', slug)
}

/** Destination pages that are switched on (public, in the sitemap, and where /search?destination= redirects). */
export async function enabledDestinationPages(env: Env): Promise<DestinationPage[]> {
  return all<DestinationPage>(env, 'SELECT * FROM destinations WHERE page_enabled = 1 ORDER BY sort, name')
}

/** The search catalogue entry ("Munnar, Kerala" and its spellings) for a destination row ("Munnar"). */
export function catalogEntryFor(catalog: PublicDestination[], name: string): PublicDestination | undefined {
  const matches = matchingDestinations(catalog, name)
  const k = name.trim().toLowerCase()
  return matches.find((d) => d.label.toLowerCase().split(',')[0].trim() === k) ?? (matches.length === 1 ? matches[0] : undefined)
}

export function destinationFaqs(page: Pick<DestinationPage, 'faqs'>): DestinationFaq[] {
  return parseJson<DestinationFaq[]>(page.faqs, []).filter((f) => f && typeof f.q === 'string' && typeof f.a === 'string' && f.q.trim() && f.a.trim())
}

/** "Q: …" / "A: …" lines (the same format as the site FAQs in Admin → Content). */
export function parseFaqText(text: string | undefined): DestinationFaq[] {
  const faqs: DestinationFaq[] = []
  let cur: DestinationFaq | null = null
  for (const l of (text ?? '').split('\n').map((s) => s.trim()).filter(Boolean)) {
    if (/^Q:/i.test(l)) { if (cur) faqs.push(cur); cur = { q: l.slice(2).trim().slice(0, 200), a: '' } }
    else if (/^A:/i.test(l) && cur) cur.a = l.slice(2).trim()
    else if (cur) cur.a += (cur.a ? ' ' : '') + l
  }
  if (cur) faqs.push(cur)
  return faqs.map((f) => ({ q: f.q, a: f.a.slice(0, 1200) })).filter((f) => f.q && f.a).slice(0, 15)
}

export const faqText = (faqs: DestinationFaq[]) => faqs.map((f) => `Q: ${f.q}\nA: ${f.a}`).join('\n\n')

/** Plain-text content → blocks: blank lines split paragraphs, a line starting "## " is a sub-heading. */
export function contentBlocks(text: string | null | undefined): { h?: string; p?: string }[] {
  return (text ?? '').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).flatMap((b) => {
    const lines = b.split('\n').map((l) => l.trim())
    const out: { h?: string; p?: string }[] = []
    let para: string[] = []
    for (const l of lines) {
      if (/^#{2,3}\s+/.test(l)) { if (para.length) out.push({ p: para.join(' ') }); para = []; out.push({ h: l.replace(/^#+\s+/, '') }) }
      else para.push(l)
    }
    if (para.length) out.push({ p: para.join(' ') })
    return out
  })
}

export interface StayCategory {
  key: string
  label: string
  /** Query string for the filter, e.g. "facility=pool". */
  query: string
  count: number
  photo: string | null
  /** Extra detail under the count, e.g. the budget limit. */
  note?: string
  /** Matching stays, best rated first (used to pick a fitting, different photo per tile). */
  ids?: number[]
}

/** Stay categories with at least one live stay, counted from the same rows the search shows. */
export function stayCategories(rows: PropertyCard[], budget = 4000): StayCategory[] {
  const has = (r: PropertyCard, field: 'facilities' | 'themes', v: string) => parseJson<string[]>((r as any)[field], []).includes(v)
  const theme = (r: PropertyCard, v: string) => has(r, 'themes', v)
  // In priority order: the page shows the first six that have stays.
  const defs: { key: string; label: string; query: string; test: (r: PropertyCard) => boolean; type?: boolean; note?: string }[] = [
    { key: 'private_pool', label: 'Private Pool Villas', query: 'private_pool=1', test: (r) => r.private_pool === 1 },
    { key: 'honeymoon', label: 'Honeymoon Stays', query: 'theme=honeymoon', test: (r) => theme(r, 'honeymoon') },
    // The same rule as the search's "Family-friendly" filter, so the count matches the list it opens.
    { key: 'family', label: 'Family Stays', query: 'family=1', test: (r) => r.family_friendly === 1 || theme(r, 'family') },
    { key: 'budget', label: 'Budget Stays', query: `priceMax=${budget}`, test: (r) => r.from_price > 0 && r.from_price <= budget, note: `under ₹${budget.toLocaleString('en-IN')}` },
    { key: 'nature', label: 'Nature & Plantation Stays', query: 'theme=nature', test: (r) => theme(r, 'nature') },
    { key: 'luxury', label: 'Luxury Stays', query: 'theme=luxury', test: (r) => theme(r, 'luxury') },
    { key: 'pool', label: 'Stays with a Pool', query: 'facility=pool', test: (r) => has(r, 'facilities', 'pool') },
    { key: 'villa', label: 'Villas', query: 'type=villa', test: (r) => r.type === 'villa', type: true },
    { key: 'cottage', label: 'Cottages', query: 'type=cottage', test: (r) => r.type === 'cottage', type: true },
    { key: 'homestay', label: 'Homestays', query: 'type=homestay', test: (r) => r.type === 'homestay', type: true },
    { key: 'pet', label: 'Pet-friendly Stays', query: 'pet=1', test: (r) => r.pet_friendly === 1 || theme(r, 'pet') },
  ]
  return defs.map((d) => {
    const hits = rows.filter(d.test)
    // The tile photo is the best-rated matching stay's cover (never a name).
    const ranked = [...hits].sort((a, b) => (b.rating_avg || 0) - (a.rating_avg || 0))
    const best = ranked.find((r) => r.photo)
    return { key: d.key, label: d.label, query: d.query, count: hits.length, photo: best?.photo ?? null, type: d.type, note: d.note, ids: ranked.map((r) => r.id) }
  }).filter((c) => c.count > 0 && !(c.type && c.count === rows.length && rows.length > 2)).map(({ type: _t, ...c }) => c)
}

/** Photo categories that suit each stay-type tile, best first. */
const TILE_PHOTO_CATEGORIES: Record<string, string[]> = {
  private_pool: ['pool'], pool: ['pool'], honeymoon: ['room', 'view'], family: ['common', 'facade'], budget: ['facade', 'room'],
  nature: ['view', 'common'], luxury: ['pool', 'room', 'facade'], villa: ['facade'], cottage: ['facade'], homestay: ['facade'], pet: ['common', 'facade'],
}

/**
 * A different, fitting photo for each tile (e.g. a pool photo for Private Pool Villas): from the tile's own stays,
 * best rated first, preferring the photo categories that suit it and never reusing a photo (or, if possible, a stay)
 * already shown on an earlier tile.
 */
export function tilePhotos(categories: StayCategory[], photos: { property_id: number; r2_key: string; category: string }[]): StayCategory[] {
  const byStay = new Map<number, { r2_key: string; category: string }[]>()
  for (const ph of photos) byStay.set(ph.property_id, [...(byStay.get(ph.property_id) ?? []), ph])
  const usedPhotos = new Set<string>(), usedStays = new Set<number>()
  return categories.map((cat) => {
    const ids = cat.ids ?? []
    const prefs = TILE_PHOTO_CATEGORIES[cat.key] ?? []
    const pick = (stayOk: (id: number) => boolean, catOk: (c: string) => boolean) => {
      for (const id of ids) {
        if (!stayOk(id)) continue
        const ph = (byStay.get(id) ?? []).find((p) => catOk(p.category) && !usedPhotos.has(p.r2_key))
        if (ph) return { id, key: ph.r2_key }
      }
      return null
    }
    const fresh = (id: number) => !usedStays.has(id)
    const chosen = prefs.map((pc) => pick(fresh, (c) => c === pc)).find(Boolean)
      ?? pick(fresh, () => true)
      ?? prefs.map((pc) => pick(() => true, (c) => c === pc)).find(Boolean)
      ?? pick(() => true, () => true)
    if (!chosen) return cat
    usedPhotos.add(chosen.key); usedStays.add(chosen.id)
    return { ...cat, photo: chosen.key }
  })
}
