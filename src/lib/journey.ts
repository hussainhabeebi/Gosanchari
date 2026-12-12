// Automatic guest-journey messages on WhatsApp:
//  • the approved "Booking Confirmed" voucher (PDF) to the guest,
//  • check-in morning reminder, evening "is the room / stay okay?" check, and a review request after check-out.
// Each automatic message goes out once (guest_journey_messages). Texts are editable in Admin → Settings → WhatsApp;
// a Meta-approved template name can be set per message for sends outside WhatsApp's 24-hour window.

import type { Env } from '../env'
import { all, enqueue, first, run } from './db'
import { contact as readContact } from './catalog'
import { fillTemplate } from './integrations'
import { getSettings, type JourneyKind, type Settings } from './settings'
import { approvedTemplate, paramValue } from './whatsapp'
import { fmtDate, randomToken } from './util'
import type { VoucherData } from './vouchers'

/** Order of the {placeholders} passed as body parameters {{1}}, {{2}}… when a Meta template is used. */
export const JOURNEY_PARAMS: Record<JourneyKind, string[]> = {
  availability_check: ['property', 'code', 'checkin', 'checkout', 'nights', 'adults', 'kids', 'kids_ages', 'rooms', 'remarks', 'staff'],
  voucher_guest: ['name', 'property', 'dates', 'link'],
  checkin_day: ['name', 'property', 'time', 'map', 'contact'],
  stay_check: ['name', 'property'],
  review_request: ['name', 'property', 'link'],
}

export const JOURNEY_LABELS: Record<JourneyKind, string> = {
  availability_check: 'Availability check to the resort',
  voucher_guest: 'Booking Confirmed voucher (PDF) to the guest',
  checkin_day: 'Check-in day — morning reminder (07:00)',
  stay_check: 'Check-in day — evening “room / stay okay?” (19:00)',
  review_request: 'After check-out — review link (19:00 on check-out day)',
}

type Vars = Record<string, string | number | null | undefined>

/** Queue one automatic WhatsApp message (text, or Meta template when one is configured). Returns the text sent. */
export async function sendJourneyMessage(env: Env, kind: JourneyKind, to: string, vars: Vars, opts: { document?: { link: string; filename: string }; settings?: Settings; ref?: string; reveal?: boolean } = {}): Promise<string> {
  const s = opts.settings ?? (await getSettings(env))
  const text = fillTemplate(s.whatsapp_templates[kind], vars)
  const t = approvedTemplate(s, kind)
  const params = t ? (t.params.length ? t.params : JOURNEY_PARAMS[kind]).map((k) => paramValue(vars[k])) : undefined
  // A template without a Document header cannot carry the PDF; its text then links to the voucher instead.
  const document = opts.document && (!t || t.document) ? opts.document : undefined
  await enqueue(env, { type: 'whatsapp', to, text, ...(t ? { template: t.name, params } : {}), ...(document ? { document } : {}), ...(opts.ref ? { ref: opts.ref } : {}), ...(opts.reveal ? { reveal: true } : {}) })
  return text
}

// ---------- Booking Confirmed voucher to the guest ----------

/** Public, unguessable link for an approved voucher (created once per voucher). */
export async function guestVoucherToken(env: Env, kind: 'booking' | 'quote', refId: number): Promise<string> {
  const existing = await first<{ token: string }>(env, 'SELECT token FROM guest_voucher_links WHERE kind = ? AND ref_id = ?', kind, refId)
  if (existing) return existing.token
  const token = randomToken(18)
  await run(env, 'INSERT INTO guest_voucher_links (token, kind, ref_id) VALUES (?, ?, ?) ON CONFLICT (kind, ref_id) DO NOTHING', token, kind, refId)
  return (await first<{ token: string }>(env, 'SELECT token FROM guest_voucher_links WHERE kind = ? AND ref_id = ?', kind, refId))?.token ?? token
}

export const voucherFileName = (code: string) => `Booking-Confirmed-${code.replace(/[^A-Za-z0-9-]/g, '')}.pdf`

/** Send the approved voucher to the guest on WhatsApp: the PDF as a document, with a link to view it online. */
export async function sendVoucherToGuest(env: Env, kind: 'booking' | 'quote', refId: number, code: string, v: Pick<VoucherData, 'guest_name' | 'guest_phone' | 'resort_name' | 'check_in' | 'check_out'>, bookingId?: number): Promise<boolean> {
  if (!v.guest_phone?.replace(/\D/g, '')) return false
  if (!journeyOn(await getSettings(env), 'voucher_guest')) return false
  const token = await guestVoucherToken(env, kind, refId)
  const link = `${env.SITE_URL}/v/${token}`
  const file = voucherFileName(code)
  const text = await sendJourneyMessage(env, 'voucher_guest', v.guest_phone, {
    name: v.guest_name, property: v.resort_name, dates: `${fmtDate(v.check_in)} – ${fmtDate(v.check_out)}`, link, code,
  }, { document: { link: `${link}/${file}`, filename: file }, reveal: true }) // approved voucher: real name
  if (bookingId) await run(env, "INSERT INTO messages (booking_id, sender, channel, body) VALUES (?, 'system', 'whatsapp', ?)", bookingId, text)
  return true
}

// ---------- Stays (bookings and approved quotation confirmations) ----------

export interface JourneyStay {
  source: 'booking' | 'quote'
  source_id: number
  name: string
  phone: string
  check_in: string
  check_out: string
  property_name: string
  slug: string
  destination: string
  map_url: string | null
  lat: number | null
  lng: number | null
  checkin_time: string
  contact: string
  owner_phone: string | null
  review_link: string | null
  resort_phone: string | null
}

const PROPERTY_COLS = 'p.name AS property_name, p.slug, p.destination, p.map_url, p.lat, p.lng, p.checkin_time, p.contact, p.owner_phone, p.review_link'

/** Confirmed stays with `field` (check_in / check_out) on `date`. Quotation confirmations are only counted when no
 *  booking was made from that quotation (the booking then carries the messages), and only the latest approval. */
export async function staysOn(env: Env, field: 'check_in' | 'check_out', date: string): Promise<JourneyStay[]> {
  const bookings = await all<JourneyStay>(
    env,
    `SELECT 'booking' AS source, b.id AS source_id, b.guest_name AS name, b.guest_phone AS phone, b.check_in, b.check_out, NULL AS resort_phone, ${PROPERTY_COLS}
     FROM bookings b JOIN properties p ON p.id = b.property_id
     WHERE b.${field} = ? AND b.status IN ('confirmed','checked_in','completed')`,
    date,
  )
  const quotes = await all<JourneyStay>(
    env,
    `SELECT 'quote' AS source, r.id AS source_id, json_extract(r.details, '$.guest_name') AS name, json_extract(r.details, '$.guest_phone') AS phone,
       json_extract(r.details, '$.check_in') AS check_in, json_extract(r.details, '$.check_out') AS check_out, json_extract(r.details, '$.resort_phone') AS resort_phone, ${PROPERTY_COLS}
     FROM quotation_confirmation_requests r JOIN quotation_options o ON o.id = r.option_id JOIN properties p ON p.id = o.property_id
     WHERE r.status = 'approved' AND json_extract(r.details, '$.${field}') = ?
       AND r.id = (SELECT MAX(r2.id) FROM quotation_confirmation_requests r2 WHERE r2.quotation_id = r.quotation_id AND r2.status = 'approved')
       AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.quotation_id = r.quotation_id AND b.status != 'cancelled')`,
    date,
  )
  return [...bookings, ...quotes].filter((x) => x.phone && String(x.phone).replace(/\D/g, '').length >= 8)
}

/** Claim a message so it is only ever sent once (safe if the cron runs twice). */
async function claim(env: Env, kind: JourneyKind, st: JourneyStay): Promise<boolean> {
  const r = await first<{ id: number }>(
    env,
    'INSERT INTO guest_journey_messages (kind, source, source_id, phone) VALUES (?, ?, ?, ?) ON CONFLICT (kind, source, source_id) DO NOTHING RETURNING id',
    kind, st.source, st.source_id, st.phone,
  )
  return !!r
}

const mapLink = (st: JourneyStay) => st.map_url || (st.lat != null && st.lng != null ? `https://maps.google.com/?q=${st.lat},${st.lng}` : `https://maps.google.com/?q=${encodeURIComponent(`${st.property_name} ${st.destination}`)}`)
const time12 = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(t ?? '')
  if (!m) return t || '2:00 PM'
  const h = Number(m[1])
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`
}
function resortPhone(st: JourneyStay, s: Settings): string {
  if (st.resort_phone) return st.resort_phone
  const con = readContact(st.contact)
  return con.phone || st.owner_phone || s.business.phone
}

export const journeyOn = (s: Settings, kind: JourneyKind) => s.journey_enabled?.[kind] !== false

async function deliver(env: Env, kind: JourneyKind, st: JourneyStay, vars: Vars, s: Settings): Promise<boolean> {
  if (!journeyOn(s, kind)) return false
  if (!(await claim(env, kind, st))) return false
  // Confirmed stays only (the guest already has the approved voucher), so the real name may be used.
  const text = await sendJourneyMessage(env, kind, st.phone, vars, { settings: s, reveal: true })
  if (st.source === 'booking') await run(env, "INSERT INTO messages (booking_id, sender, channel, body) VALUES (?, 'system', 'whatsapp', ?)", st.source_id, text)
  return true
}

/** 07:00 IST: "today is your check-in" reminder. */
export async function morningJourney(env: Env, today: string): Promise<number> {
  const s = await getSettings(env)
  let sent = 0
  for (const st of await staysOn(env, 'check_in', today)) {
    if (await deliver(env, 'checkin_day', st, { name: st.name, property: st.property_name, time: time12(st.checkin_time), map: mapLink(st), contact: resortPhone(st, s), date: fmtDate(today) }, s)) sent++
  }
  return sent
}

/** 19:00 IST: evening check for guests who checked in today, and review links for guests who checked out today. */
export async function eveningJourney(env: Env, today: string): Promise<{ stay_check: number; review_request: number }> {
  const s = await getSettings(env)
  const out = { stay_check: 0, review_request: 0 }
  for (const st of await staysOn(env, 'check_in', today)) {
    if (await deliver(env, 'stay_check', st, { name: st.name, property: st.property_name, contact: resortPhone(st, s) }, s)) out.stay_check++
  }
  for (const st of await staysOn(env, 'check_out', today)) {
    const link = st.review_link || (st.source === 'booking' ? `${env.SITE_URL}/my/review/${st.source_id}` : `${env.SITE_URL}/stay/${st.slug}`)
    if (await deliver(env, 'review_request', st, { name: st.name, property: st.property_name, link }, s)) out.review_request++
  }
  return out
}
