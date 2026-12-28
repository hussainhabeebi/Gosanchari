// Resort name privacy.
//
// Guests (and every staff role except admin) never see a property's real name: they see its public alias
// (properties.public_name, e.g. "Munnar Resort GS-014") and its public URL slug. Customers therefore can't
// look the resort up and book it direct. Only admins see real names.
//
// How it works:
// - A response filter (applyNameMask in index.tsx) rewrites every HTML/JSON/text response for non-admins:
//   real names, their HTML- and URL-encoded forms and the admin's extra "hide terms" become the alias, and
//   /stay/<real-slug> links become /stay/<public-slug>.
// - Outgoing WhatsApp messages, emails and live-chat lines are masked the same way.
// - Form posts from non-admins are un-masked (alias → real name) so a saved form never overwrites real data
//   with the alias.
// - Approved booking vouchers reveal the real name: the admin's approval (after the advance is paid) is the
//   moment the guest is told where they are staying.
import type { Context, MiddlewareHandler } from 'hono'
import type { AppEnv, Env, SessionUser } from '../env'

export interface PrivacyRow {
  id: number
  name: string
  slug: string
  destination: string
  type: string
  stay_type?: string | null
  public_name?: string | null
  public_slug?: string | null
  hide_terms?: string | null
}

/** Admins and Data Entry staff (role 'accounts') see real property names alongside the code. */
export function canSeeRealNames(user: Pick<SessionUser, 'role'> | null | undefined): boolean {
  return user?.role === 'admin' || user?.role === 'accounts'
}

export function publicName(p: Pick<PrivacyRow, 'name' | 'public_name'>): string {
  return p.public_name?.trim() || p.name
}

/** The id in a default public URL ("munnar-resort-gs14" → 14), for properties with no saved public_slug. */
export function idFromDefaultSlug(slug: string): number | null {
  const m = /-gs(\d+)$/.exec(slug)
  return m ? Number(m[1]) : null
}

export function publicSlug(p: Pick<PrivacyRow, 'slug' | 'public_slug'>): string {
  return p.public_slug?.trim() || p.slug
}

export function slugify(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
}

/** Default alias for a property: "<Destination> <Type> GS-<id>", e.g. "Munnar Resort GS-014". */
export function defaultPublicName(p: Pick<PrivacyRow, 'id' | 'destination' | 'type' | 'stay_type'>): string {
  const t = (p.stay_type || p.type || 'stay').trim()
  return `${p.destination.trim()} ${t.charAt(0).toUpperCase()}${t.slice(1)} ${propertyCode(p.id)}`
}

export function defaultPublicSlug(p: Pick<PrivacyRow, 'id' | 'destination' | 'type' | 'stay_type'>): string {
  return `${slugify(p.destination)}-${slugify(p.stay_type || p.type || 'stay')}-gs${p.id}`
}

/** Short property code shown to admins and in default aliases, e.g. "GS-014". Derived from the id, so it never changes. */
export function propertyCode(id: number): string {
  return `GS-${String(id).padStart(3, '0')}`
}

/** "GS-014", "gs14", "GS 0014", "gs-14" → 14. Anything else → null. */
export function idFromPropertyCode(q: string | null | undefined): number | null {
  const m = /^\s*gs[-\s]?0*(\d{1,7})\s*$/i.exec(q ?? '')
  const id = m ? Number(m[1]) : 0
  return id > 0 ? id : null
}

/** SQL text holding the property code in both spellings ("GS-014" and "GS014"), so a LIKE search finds either. */
function codeSql(a: string): string {
  return `' GS-' || printf('%03d', ${a}id) || ' GS' || printf('%03d', ${a}id)`
}

/** WHERE fragment (one LIKE ? placeholder) for searching properties by name: admins match the real name, the
 *  alias or the property code; everyone else matches the alias (or the name when no alias is set) or the code, so
 *  searching for a real name can't reveal which alias it hides behind. */
export function nameMatchSql(realNames: boolean, alias = 'p'): string {
  const a = alias ? `${alias}.` : ''
  return realNames
    ? `(${a}name || ' ' || COALESCE(${a}public_name, '') || ${codeSql(a)}) LIKE ?`
    : `(COALESCE(${a}public_name, ${a}name) || ${codeSql(a)}) LIKE ?`
}

/** Rough location for guests: about 1 km (2 decimals), so the map shows the area, not the gate. */
export function roundCoord(v: number | null | undefined): number | null {
  return v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const htmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
// A name may follow a URL-encoded character ("%20Misty"), whose last hex digit is not a real word boundary.
const B_BEFORE = '(?:(?<![\\p{L}\\p{N}])|(?<=%[0-9a-f]{2}))'
const B_AFTER = '(?![\\p{L}\\p{N}])'

export interface Masker {
  /** True when there is nothing to hide. */
  empty: boolean
  mask(text: string): string
  unmask(text: string): string
}

// Words that describe a stay rather than name it; dropped to find a resort's distinctive name.
const GENERIC = new Set(['resort', 'resorts', 'hotel', 'hotels', 'homestay', 'homestays', 'home', 'stay', 'stays', 'villa', 'villas', 'cottage', 'cottages',
  'spa', 'and', 'by', 'at', 'in', 'of', 'the', 'retreat', 'retreats', 'inn', 'lodge', 'camp', 'camps', 'tent', 'tents', 'glamping', 'houseboat', 'houseboats',
  'boutique', 'luxury', 'premium', 'farm', 'farmhouse', 'estate', 'bungalow', 'plantation', 'residency', 'suites', 'apartment', 'apartments', 'tree', 'house',
  'kerala', 'india', 'pvt', 'ltd'])
// Ordinary words that must never be masked on their own even if a resort is named after them.
const COMMON = new Set(['nature', 'valley', 'green', 'hills', 'hill', 'view', 'views', 'mist', 'misty', 'river', 'lake', 'garden', 'gardens', 'paradise', 'heaven',
  'mountain', 'mountains', 'forest', 'woods', 'wild', 'jungle', 'palace', 'grand', 'royal', 'feel', 'autumn', 'spring', 'summer', 'winter', 'sunrise', 'sunset',
  'cloud', 'clouds', 'nest', 'tea', 'coffee', 'spice', 'spices', 'country', 'county', 'castle', 'pearl', 'emerald', 'golden', 'silver', 'blue', 'white', 'peak', 'top',
  'bliss', 'serene', 'haven', 'escape', 'island', 'beach', 'backwater', 'backwaters', 'waterfall', 'falls', 'meadow', 'meadows', 'breeze', 'family', 'holiday',
  'woodland', 'woodlands', 'highland', 'highlands', 'riverside', 'lakeside', 'hillside', 'treetop', 'treetops', 'sunshine', 'elephant', 'blossom', 'blossoms',
  'heritage', 'colonial', 'mansion', 'panorama', 'panoramic', 'windmill', 'monsoon', 'evergreen', 'greenery', 'rainbow', 'twilight', 'mistland', 'horizon',
  'cardamom', 'pepper', 'orchard', 'harmony', 'tranquil', 'paradise', 'kingdom', 'crystal', 'diamond', 'sapphire', 'national', 'international'])

/** Distinctive short forms of a real name: "Goldenrocks Resort & Spa" → "Goldenrocks"; "Ice Hills Vagamon" → "Ice Hills".
 *  Generic stay words and destination names are dropped from the ends; a single ordinary word ("The Feel") is never used. */
export function nameCores(name: string, destinations: Set<string>): string[] {
  const words = name.replace(/[&|,()\-–—]+/g, ' ').split(/\s+/).filter(Boolean)
  // Destinations may be written "Kakkadampoyil,Kozhikode": each word counts as a place name.
  // In URLs the same place is run together ("kakkadampoyilkozhikode").
  const places = new Set([...destinations].flatMap((d) => [...d.split(/[^\p{L}\p{N}]+/u), d.replace(/[^\p{L}\p{N}]+/gu, '')]).filter(Boolean).map((w) => w.toLowerCase()))
  const drop = (w: string) => GENERIC.has(w.toLowerCase()) || destinations.has(w.toLowerCase()) || places.has(w.toLowerCase())
  let a = 0, b = words.length
  while (a < b && drop(words[a])) a++
  while (b > a && drop(words[b - 1])) b--
  const core = words.slice(a, b)
  const out: string[] = []
  const ok = (ws: string[]) => {
    const text = ws.join(' ')
    // One word: long enough to be a made-up name (8+ letters), not an ordinary word. Several words: at least one not ordinary.
    if (ws.length === 1) return text.length >= 8 && !COMMON.has(text.toLowerCase())
    return text.length >= 7 && ws.some((w) => w.length >= 3 && !COMMON.has(w.toLowerCase()) && !GENERIC.has(w.toLowerCase()))
  }
  if (core.length && core.length < words.length && ok(core)) out.push(core.join(' '))
  // The first distinctive word on its own ("Goldenrocks" from "Goldenrocks Kakkadampoyil").
  if (core.length > 1 && ok([core[0]]) && /[A-Z]/.test(core[0][0])) out.push(core[0])
  return out
}

/** Build the masker from property rows. Terms shorter than 4 characters, or equal to a destination name,
 *  are skipped so masking never rewrites ordinary words ("Munnar") across the site. */
export function buildMasker(rows: PrivacyRow[], destinations: string[] = []): Masker {
  const dest = new Set([...destinations, ...rows.map((r) => r.destination)].map((d) => d.trim().toLowerCase()))
  const maskMap = new Map<string, string>()
  const unmaskMap = new Map<string, string>()
  const slugMap = new Map<string, string>()
  const add = (from: string, to: string) => {
    const f = from.trim()
    if (f.length < 4 || dest.has(f.toLowerCase()) || f.toLowerCase() === to.toLowerCase()) return
    const variants: [string, string][] = [
      [f, to],
      [htmlEsc(f), htmlEsc(to)],
      [encodeURIComponent(f), encodeURIComponent(to)],
      [encodeURIComponent(f).replace(/%20/g, '+'), encodeURIComponent(to).replace(/%20/g, '+')],
    ]
    for (const [a, b] of variants) if (!maskMap.has(a.toLowerCase())) maskMap.set(a.toLowerCase(), b)
  }
  for (const r of rows) {
    const alias = publicName(r)
    if (alias !== r.name) {
      add(r.name, alias)
      // Short forms written in descriptions/FAQs/SEO titles ("Goldenrocks" for "Goldenrocks Resort & Spa").
      for (const core of nameCores(r.name, dest)) add(core, alias)
      // The internal URL keeps the name the resort was first added with ("forestscape-resort-munnar"), which older
      // descriptions, FAQs and review replies may still use after the name was edited.
      const original = r.slug.replace(/-\d+$/, '').split('-').filter(Boolean).join(' ')
      for (const core of nameCores(original, dest)) add(core, alias)
      if (alias.length >= 4) unmaskMap.set(alias.toLowerCase(), r.name)
    }
    for (const t of (r.hide_terms ?? '').split(/\r?\n|,/)) add(t, alias)
    const ps = publicSlug(r)
    if (ps !== r.slug) slugMap.set(r.slug.toLowerCase(), ps)
  }
  const altern = (keys: Iterable<string>) => [...keys].sort((a, b) => b.length - a.length).map(esc).join('|')
  const maskRe = maskMap.size ? new RegExp(`${B_BEFORE}(?:${altern(maskMap.keys())})${B_AFTER}`, 'giu') : null
  const slugRe = slugMap.size ? new RegExp(`(/stay/|%2Fstay%2F)(${altern(slugMap.keys())})(?![A-Za-z0-9_-])`, 'gi') : null
  const unmaskRe = unmaskMap.size ? new RegExp(`${B_BEFORE}(?:${altern(unmaskMap.keys())})${B_AFTER}`, 'giu') : null
  return {
    empty: !maskRe && !slugRe,
    mask(text) {
      if (!text) return text
      let out = slugRe ? text.replace(slugRe, (_m, pre: string, s: string) => pre + (slugMap.get(s.toLowerCase()) ?? s)) : text
      if (maskRe) out = out.replace(maskRe, (m) => maskMap.get(m.toLowerCase()) ?? m)
      return out
    },
    unmask(text) {
      if (!text || !unmaskRe) return text
      return text.replace(unmaskRe, (m) => unmaskMap.get(m.toLowerCase()) ?? m)
    },
  }
}

// One masker per isolate, refreshed every minute and right after a property is saved.
let cached: { at: number; masker: Masker; rows: PrivacyRow[]; dests: string[] } | null = null
let loading: Promise<Masker> | null = null
const TTL_MS = 60_000

export function bustMasker(): void {
  cached = null
}

/** The masker for everyone except admins. With `reveal`, those properties keep their real name (the guest's own
 *  confirmed booking and its payment page) while every other property stays masked. */
export async function getMasker(env: Env, reveal: number[] = []): Promise<Masker> {
  const full = await loadMasker(env)
  if (!reveal.length || !cached) return full
  const skip = new Set(reveal)
  return buildMasker(cached.rows.filter((r) => !skip.has(r.id)), cached.dests)
}

async function loadMasker(env: Env): Promise<Masker> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.masker
  if (!loading) {
    loading = (async () => {
      const [props, dests] = await Promise.all([
        env.DB.prepare('SELECT id, name, slug, destination, type, stay_type, public_name, public_slug, hide_terms FROM properties').all<PrivacyRow>(),
        env.DB.prepare('SELECT name FROM destinations').all<{ name: string }>().catch(() => ({ results: [] as { name: string }[] })),
      ])
      const rows = props.results ?? []
      // A property saved without an alias (seed data, imports) still never shows its real name: it uses its
      // default alias and URL, computed here without writing (the stay page finds it by the "-gs<id>" ending).
      for (const r of rows) {
        r.public_name = r.public_name?.trim() || defaultPublicName(r)
        r.public_slug = r.public_slug?.trim() || defaultPublicSlug(r)
      }
      const destNames = (dests.results ?? []).map((d) => d.name)
      const masker = buildMasker(rows, destNames)
      cached = { at: Date.now(), masker, rows, dests: destNames }
      return masker
    })().finally(() => { loading = null })
  }
  return loading
}

/** Mask text for a guest or non-admin (WhatsApp, email, chat). Never throws: if the names can't be loaded
 *  the error is logged and the text goes out unchanged. */
export async function maskForGuests(env: Env, text: string): Promise<string> {
  if (!env?.DB || !text) return text
  try {
    return (await getMasker(env)).mask(text)
  } catch (e) {
    console.error('name mask failed', e)
    return text
  }
}

const MASKED_TYPES = /^(text\/(html|plain|calendar|csv)|application\/(json|xml)|text\/xml)/i

/** Response filter: rewrites real names to aliases for everyone except admins.
 *  A route can call c.set('revealNames', true) to send its response unmasked (approved vouchers). */
export const applyNameMask: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next()
  if (c.get('revealNames') || (canSeeRealNames(c.get('user')) && !c.get('maskNames'))) {
    // Unmasked pages must never be kept by a shared cache and served to someone else.
    const cc = c.res?.headers.get('cache-control')
    if (cc && /\bpublic\b/i.test(cc) && c.res.status !== 101) {
      try { c.res.headers.set('cache-control', 'private, no-store') } catch { /* immutable headers (static assets) */ }
    }
    return
  }
  const res = c.res
  if (!res || res.status === 101) return
  const loc = res.headers.get('location')
  const ct = res.headers.get('content-type') ?? ''
  const maskBody = !!res.body && MASKED_TYPES.test(ct)
  if (!loc && !maskBody) return
  let masker: Masker
  try {
    masker = await getMasker(c.env, c.get('revealPropertyIds') ?? [])
  } catch (e) {
    console.error('name mask failed', e)
    return
  }
  if (masker.empty) return
  const headers = new Headers(res.headers)
  if (loc) headers.set('location', masker.mask(loc))
  let body: BodyInit | null = res.body
  if (maskBody) {
    body = masker.mask(await res.text())
    headers.delete('content-length')
    headers.delete('etag')
  }
  // Clear first: Hono's setter would otherwise copy the old headers (stale content-length) onto the new response.
  c.res = undefined as unknown as Response
  c.res = new Response(body, { status: res.status, statusText: res.statusText, headers })
}

/** Show these properties' real names on this response only (the guest's own confirmed booking and its
 *  payment page). Every other property on the page stays masked. */
export function revealProperties(c: Context<AppEnv>, ids: (number | null | undefined)[]): void {
  const list = ids.filter((id): id is number => typeof id === 'number' && id > 0)
  if (list.length) c.set('revealPropertyIds', [...(c.get('revealPropertyIds') ?? []), ...list])
}

/** Customer-facing documents (quotations): show aliases/codes even to admins and Data Entry, so a printed or
 *  shared quotation never carries a real resort name. revealProperties still applies (confirmed bookings). */
export function maskNames(c: Context<AppEnv>): void {
  c.set('maskNames', true)
}

/** For routes that reveal the real name (approved vouchers). */
export function revealNames(c: Context<AppEnv>): void {
  c.set('revealNames', true)
}

/** Removes metadata from a JPEG: EXIF (camera GPS position, device, date), XMP, IPTC and comments.
 *  Phone photos often carry the exact GPS location of the resort, which would undo the name privacy.
 *  Returns the input unchanged if it isn't a well-formed JPEG. */
export function stripJpegMetadata(input: Uint8Array): Uint8Array {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return input
  const parts: Uint8Array[] = [input.subarray(0, 2)]
  let i = 2
  let removed = false
  while (i + 4 <= input.length) {
    if (input[i] !== 0xff) return input
    const marker = input[i + 1]
    if (marker === 0xff) { i++; continue } // fill byte
    if (marker === 0xda) break // start of scan: image data follows, copy the rest as is
    if (marker === 0xd9) break
    const len = (input[i + 2] << 8) | input[i + 3]
    if (len < 2 || i + 2 + len > input.length) return input
    // APP1 (EXIF/XMP), APP13 (IPTC), COM (comment) are dropped; APP0, APP2 (colour profile) etc. are kept.
    if (marker === 0xe1 || marker === 0xed || marker === 0xfe) removed = true
    else parts.push(input.subarray(i, i + 2 + len))
    i += 2 + len
  }
  if (!removed) return input
  parts.push(input.subarray(i))
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}
