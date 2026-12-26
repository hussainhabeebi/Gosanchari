// Lead attribution and GA4 conversions.
//
// - Every enquiry / accepted quote records where it came from (channel + landing path), for the internal
//   blog → enquiry → booking report. This is first-party business data, kept whatever the cookie choice.
// - Only when the guest accepted analytics cookies (our consent cookie says "accepted" and GA's own _ga cookie
//   exists) do we also keep the GA4 client/session id. When that booking is later confirmed by the team, the server
//   sends one GA4 "purchase" (Measurement Protocol) with the booking value, so GA4 shows confirmed bookings and
//   their value per traffic source. No name, phone, email, enquiry text or resort name is ever sent to Google.
import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { AppEnv, Env } from '../env'
import { GA4_ID, GA4_READINESS, LEAD_CHANNELS, type LeadChannel } from './analytics'
import { first, run } from './db'
import { propertyCode } from './privacy'
import { getSettings } from './settings'
import { normalizePhone } from './util'

export interface GaIds { clientId: string; sessionId: string | null }

/** The guest's GA4 ids, only if they accepted analytics cookies on this site. */
export function gaIds(c: Context<AppEnv>): GaIds | null {
  const consent = getCookie(c, 'gs_analytics_consent') ?? ''
  if (!consent.startsWith('accepted.')) return null
  // _ga = "GA1.1.<random>.<timestamp>" → client id "<random>.<timestamp>"
  const m = /^GA\d\.\d\.(\d{1,20}\.\d{1,12})$/.exec(getCookie(c, '_ga') ?? '')
  if (!m) return null
  // _ga_<ID> = "GS1.1.<session>.…" (older) or "GS2.1.s<session>$o…" (newer)
  const raw = getCookie(c, `_ga_${GA4_ID.slice(2)}`) ?? ''
  const session = /^GS1\.\d\.(\d{6,12})\./.exec(raw)?.[1] ?? /^GS2\.\d\.s(\d{6,12})/.exec(raw)?.[1] ?? null
  return { clientId: m[1], sessionId: session }
}

export interface MetaIds { fbp: string | null; fbc: string | null }

/** The Meta Pixel's own browser ids (_fbp, and _fbc after an ad click), if the Pixel has set them. */
export function metaIds(c: Context<AppEnv>): MetaIds | null {
  const fbp = /^fb\.\d\.\d{10,16}\.\d{1,20}$/.test(getCookie(c, '_fbp') ?? '') ? getCookie(c, '_fbp')! : null
  const fbc = /^fb\.\d\.\d{10,16}\.[\w-]{1,500}$/.test(getCookie(c, '_fbc') ?? '') ? getCookie(c, '_fbc')! : null
  return fbp || fbc ? { fbp, fbc } : null
}

/** Which part of the site an enquiry was sent from, from the page it was posted on. */
export function channelFromReferer(referer: string | undefined, explicit?: string): { channel: LeadChannel; landingPath: string | null } {
  if (explicit && (LEAD_CHANNELS as readonly string[]).includes(explicit)) return { channel: explicit as LeadChannel, landingPath: null }
  let path = ''
  try { path = referer ? new URL(referer).pathname : '' } catch { path = '' }
  if (/^\/blog\/[a-z0-9-]{1,100}$/.test(path)) return { channel: 'blog', landingPath: path }
  if (path.startsWith('/stay/')) return { channel: 'property_page', landingPath: null }
  return { channel: 'enquiry_form', landingPath: null }
}

export async function recordAttribution(env: Env, kind: 'enquiry' | 'quote', refId: number, a: { channel: LeadChannel; landingPath?: string | null; ga?: GaIds | null; meta?: MetaIds | null }): Promise<void> {
  try {
    // A later visit with consent fills in GA ids that an earlier visit without consent left empty.
    await run(env, `INSERT INTO lead_attribution (kind, ref_id, channel, landing_path, ga_client_id, ga_session_id, fbp, fbc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind, ref_id) DO UPDATE SET ga_client_id = COALESCE(lead_attribution.ga_client_id, excluded.ga_client_id),
        ga_session_id = COALESCE(lead_attribution.ga_session_id, excluded.ga_session_id),
        fbp = COALESCE(lead_attribution.fbp, excluded.fbp), fbc = COALESCE(lead_attribution.fbc, excluded.fbc)`,
      kind, refId, a.channel, a.landingPath ?? null, a.ga?.clientId ?? null, a.ga?.sessionId ?? null, a.meta?.fbp ?? null, a.meta?.fbc ?? null)
  } catch (e) { console.error('attribution not saved', e) }
}

/** The enquiry's channel, for the thank-you page's generate_lead event. */
export async function enquiryChannel(env: Env, code: string): Promise<LeadChannel | null> {
  const r = await first<{ channel: string | null }>(env, "SELECT a.channel FROM enquiries e JOIN lead_attribution a ON a.kind = 'enquiry' AND a.ref_id = e.id WHERE e.code = ?", code).catch(() => null)
  return r?.channel && (LEAD_CHANNELS as readonly string[]).includes(r.channel) ? r.channel as LeadChannel : null
}

export function ga4ServerReady(env: Env): boolean {
  return env.GA4_READINESS === GA4_READINESS && !!env.GA4_API_SECRET
}

/**
 * Report a confirmed booking to GA4 once. `key` identifies the sale across both confirmation paths
 * ("quote:<id>" when it came from a quotation, else "booking:<id>"), so it is never counted twice.
 * Never throws: a confirmation must not fail because Google is unreachable.
 */
export interface Sale { key: string; transactionId: string; value: number; propertyId: number | null; quotationId?: number | null; enquiryId?: number | null; phone?: string | null }

export async function reportConfirmedBooking(env: Env, sale: Sale): Promise<void> {
  if (!(sale.value > 0)) return
  let rows: Attr[] = []
  try {
    // The quote's own visit (guest accepted it), else the original enquiry's.
    const quoteEnquiry = sale.quotationId ? (await first<{ enquiry_id: number | null }>(env, 'SELECT enquiry_id FROM quotations WHERE id = ?', sale.quotationId))?.enquiry_id ?? null : null
    const enquiryId = sale.enquiryId ?? quoteEnquiry
    rows = [
      sale.quotationId ? await first<Attr>(env, "SELECT * FROM lead_attribution WHERE kind = 'quote' AND ref_id = ?", sale.quotationId) : null,
      enquiryId ? await first<Attr>(env, "SELECT * FROM lead_attribution WHERE kind = 'enquiry' AND ref_id = ?", enquiryId) : null,
    ].filter((x): x is Attr => !!x)
  } catch (e) { console.error('attribution lookup failed', e) }
  await Promise.all([reportToGa4(env, sale, rows), reportToMeta(env, sale, rows)])
}

async function reportToGa4(env: Env, sale: Sale, rows: Attr[]): Promise<void> {
  try {
    if (!ga4ServerReady(env)) return
    const ga = rows.find((r) => r.ga_client_id)
    if (!ga) return // no analytics consent on record: nothing is sent to Google
    const channel = rows.find((r) => r.kind === 'enquiry')?.channel ?? rows[0]?.channel ?? null
    const claimed = await first<{ key: string }>(env, 'INSERT INTO ga_conversions (key, event, transaction_id, value, channel) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING RETURNING key',
      sale.key, 'purchase', sale.transactionId, Math.round(sale.value), channel)
    if (!claimed) return // already reported
    const code = sale.propertyId ? propertyCode(sale.propertyId) : 'stay'
    const body = {
      client_id: ga.ga_client_id,
      non_personalized_ads: true,
      events: [{
        name: 'purchase',
        params: {
          transaction_id: sale.transactionId, value: Math.round(sale.value), currency: 'INR', lead_source: channel ?? 'unknown',
          ...(ga.ga_session_id ? { session_id: ga.ga_session_id } : {}), engagement_time_msec: 1,
          items: [{ item_id: code, item_name: code, price: Math.round(sale.value), quantity: 1 }],
        },
      }],
    }
    let res: Response
    try {
      res = await fetch(`https://www.google-analytics.com/mp/collect?measurement_id=${GA4_ID}&api_secret=${encodeURIComponent(env.GA4_API_SECRET!)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      })
    } catch (e) {
      // Not delivered: release the claim so a later confirmation step can report it.
      await run(env, 'DELETE FROM ga_conversions WHERE key = ? AND http_status IS NULL', sale.key)
      throw e
    }
    await run(env, 'UPDATE ga_conversions SET http_status = ? WHERE key = ?', res.status, sale.key)
  } catch (e) { console.error('GA4 purchase not sent', e) }
}

interface Attr { kind: 'enquiry' | 'quote'; ref_id: number; channel: string | null; ga_client_id: string | null; ga_session_id: string | null; fbp?: string | null; fbc?: string | null }

/** Graph API version for the Conversions API. */
export const META_GRAPH_VERSION = 'v23.0'

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Meta Pixel "Purchase" for a confirmed booking, sent from the server (Conversions API), once per sale.
 * Matching: the Pixel's own _fbp/_fbc ids from the enquiry visit, and the guest's phone number SHA-256 hashed
 * (digits with country code) as Meta requires; the plain number never leaves the site. Needs the Cloudflare secret
 * META_CAPI_TOKEN and the Pixel switched on in Admin settings.
 */
async function reportToMeta(env: Env, sale: Sale, rows: Attr[]): Promise<void> {
  const key = `meta:${sale.key}`
  try {
    if (!env.META_CAPI_TOKEN) return
    const pixel = (await getSettings(env)).meta_pixel
    if (!pixel?.enabled || !/^\d{6,20}$/.test(pixel.pixel_id ?? '')) return
    const fbp = rows.find((r) => r.fbp)?.fbp ?? null
    const fbc = rows.find((r) => r.fbc)?.fbc ?? null
    const digits = (normalizePhone(sale.phone) ?? '').replace(/\D/g, '')
    if (!fbp && !fbc && !digits) return
    const channel = rows.find((r) => r.kind === 'enquiry')?.channel ?? rows[0]?.channel ?? null
    const claimed = await first<{ key: string }>(env, 'INSERT INTO ga_conversions (key, event, transaction_id, value, channel) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING RETURNING key',
      key, 'meta_purchase', sale.transactionId, Math.round(sale.value), channel)
    if (!claimed) return
    const code = sale.propertyId ? propertyCode(sale.propertyId) : 'stay'
    const body = {
      data: [{
        event_name: 'Purchase', event_time: Math.floor(Date.now() / 1000), event_id: key, action_source: 'system_generated',
        user_data: { ...(fbp ? { fbp } : {}), ...(fbc ? { fbc } : {}), ...(digits ? { ph: [await sha256Hex(digits)] } : {}) },
        custom_data: { currency: 'INR', value: Math.round(sale.value), order_id: sale.transactionId, content_ids: [code], content_type: 'product', lead_source: channel ?? 'unknown' },
      }],
      ...(env.META_TEST_EVENT_CODE ? { test_event_code: env.META_TEST_EVENT_CODE } : {}),
    }
    let res: Response
    try {
      res = await fetch(`https://graph.facebook.com/${META_GRAPH_VERSION}/${pixel.pixel_id}/events?access_token=${encodeURIComponent(env.META_CAPI_TOKEN)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      })
    } catch (e) {
      await run(env, 'DELETE FROM ga_conversions WHERE key = ? AND http_status IS NULL', key)
      throw e
    }
    if (!res.ok) console.error('Meta Purchase rejected', res.status, (await res.text().catch(() => '')).slice(0, 300))
    await run(env, 'UPDATE ga_conversions SET http_status = ? WHERE key = ?', res.status, key)
  } catch (e) { console.error('Meta Purchase not sent', e) }
}
