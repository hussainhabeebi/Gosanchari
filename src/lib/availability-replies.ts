// A resort answering an availability check on WhatsApp: the reply is filed under that check (not as a new guest
// enquiry) and the staff member who sent the check gets a WhatsApp alert.
import type { Env } from '../env'
import { all, enqueue, first, run } from './db'
import { downloadWhatsAppMedia } from './integrations'
import { nowIso, parseJson } from './util'
import { permissionsFor } from './auth'
import type { Role } from './permissions'

const HIDDEN = '[rate hidden]'
/**
 * Resort replies often quote the net rate ("Rs.6500/- net on CP"). Staff without "view net rates" see the reply with
 * amounts hidden: anything with a currency sign or "/-", "5k"-style amounts, and any other number of 3+ digits.
 */
export function hideRates(text: string): string {
  return text
    .replace(/(₹|\brs\.?|\binr\b|\brupees?\b)\s*[\d,]+(\.\d+)?(\s*\/-)?/gi, HIDDEN)
    .replace(/\b\d[\d,]*(\.\d+)?\s*\/-/g, HIDDEN)
    .replace(/\b\d+(\.\d+)?\s*k\b/gi, HIDDEN)
    .replace(/\b\d{1,3}(,\d{2,3})+(\.\d+)?\b|\b\d{3,}(\.\d+)?\b/g, HIDDEN)
}

/** Last 10 digits: matches "+91 98470 12345", "919847012345" and "09847012345" alike. */
const tail = (phone: string) => phone.replace(/\D/g, '').slice(-10)

interface IncomingLike {
  id: string; type: string
  text?: { body: string }; image?: { id: string; caption?: string }; document?: { id: string; filename?: string; caption?: string }
  audio?: { id: string }; voice?: { id: string }; button?: { text: string }; interactive?: { button_reply?: { title: string }; list_reply?: { title: string } }
}

/** The availability check a message from this number answers, if the number is a resort we asked in the last 30 days. */
export async function checkForResortReply(env: Env, phone: string, text: string) {
  const t = tail(phone)
  if (t.length < 10) return null
  const since = new Date(Date.now() - 30 * 86400_000).toISOString()
  const rows = await all<{ id: number; code: string; status: string; sent_to: string; requested_by: number | null; property_name: string }>(env,
    `SELECT a.id, a.code, a.status, a.sent_to, a.requested_by, p.name AS property_name FROM availability_checks a JOIN properties p ON p.id = a.property_id
     WHERE a.created_at >= ? ORDER BY a.id DESC LIMIT 500`, since)
  const mine = rows.filter((r) => (parseJson<{ whatsapp?: string[] }>(r.sent_to, {}).whatsapp ?? []).some((n) => tail(n) === t))
  if (!mine.length) return null
  const upper = text.toUpperCase()
  return mine.find((r) => upper.includes(r.code.toUpperCase())) ?? mine.find((r) => r.status === 'sent') ?? mine[0]
}

/** Returns true when the message was a resort's reply and has been recorded. */
export async function recordResortReply(env: Env, m: IncomingLike, phone: string): Promise<boolean> {
  const text = m.text?.body ?? m.image?.caption ?? m.document?.caption ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? ''
  const check = await checkForResortReply(env, phone, text)
  if (!check) return false
  if (await first(env, 'SELECT 1 FROM availability_check_replies WHERE wa_message_id = ?', m.id)) return true
  let mediaKey: string | null = null
  let mediaType: string | null = null
  let body = text
  const media = m.image ?? m.document ?? m.audio ?? m.voice
  if (media) {
    const file = await downloadWhatsAppMedia(env, media.id)
    if (file) {
      const ext = (m.document?.filename?.split('.').pop() || file.type.split('/')[1]?.split(';')[0] || 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin'
      mediaKey = `private/avail/${check.id}/${m.id.replace(/[^A-Za-z0-9_.-]/g, '')}.${ext}`
      mediaType = file.type
      await env.MEDIA.put(mediaKey, file.data, { httpMetadata: { contentType: file.type } })
    } else if (!body) body = `[${m.type} received]`
  }
  if (!body && !mediaKey) body = `[${m.type} received]`
  await run(env, 'INSERT OR IGNORE INTO availability_check_replies (check_id, wa_message_id, from_phone, body, media_key, media_type) VALUES (?, ?, ?, ?, ?, ?)',
    check.id, m.id, phone, body.slice(0, 4000), mediaKey, mediaType)
  await run(env, 'UPDATE availability_checks SET updated_at = ? WHERE id = ?', nowIso(), check.id)
  const by = check.requested_by ? await first<{ phone: string | null; role: Role }>(env, 'SELECT phone, role FROM users WHERE id = ? AND active = 1', check.requested_by) : null
  if (by?.phone) {
    const full = (await permissionsFor(env, by.role)).view_net_rates
    const what = body ? (full ? body : hideRates(body)).slice(0, 300) : mediaType?.startsWith('image') ? '[photo]' : '[file]'
    await enqueue(env, { type: 'whatsapp', to: by.phone, text: `Reply from ${check.property_name} for availability check ${check.code}: ${what} — see ${env.SITE_URL}/staff/availability-check`, audience: 'staff' })
  }
  return true
}
