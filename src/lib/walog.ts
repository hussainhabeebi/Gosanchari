// Outgoing WhatsApp log: what we sent and what Meta reported back (sent / delivered / read / failed + reason).
// Meta accepts a message first and reports a failure later through the webhook ("statuses"), so without this a
// message that never arrives looks exactly like one that did.
import type { Env } from '../env'
import { run } from './db'
import { nowIso } from './util'

export async function logSend(env: Env, e: { to: string; ref?: string; template?: string; id?: string; error?: string }) {
  try {
    await run(env, 'INSERT INTO whatsapp_log (to_phone, ref, template, wa_message_id, status, error) VALUES (?, ?, ?, ?, ?, ?)',
      e.to, e.ref ?? null, e.template ?? null, e.id ?? null, e.error ? 'failed' : 'accepted', e.error ? e.error.slice(0, 400) : null)
  } catch (err) { console.error('whatsapp log failed', err) }
}

export interface WaStatus { id: string; status: string; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] }

const RANK: Record<string, number> = { accepted: 0, sent: 1, delivered: 2, read: 3, failed: 4 }

/** Webhook status update. Never moves a message backwards (Meta can deliver "sent" after "delivered"). */
export async function logStatus(env: Env, s: WaStatus) {
  const e = s.errors?.[0]
  const error = e ? [e.code ? `(${e.code})` : '', e.title, e.message !== e.title ? e.message : '', e.error_data?.details].filter(Boolean).join(' ').slice(0, 400) : null
  const status = String(s.status || '').toLowerCase()
  if (!(status in RANK)) return
  const lower = Object.entries(RANK).filter(([, r]) => r < RANK[status]).map(([k]) => `'${k}'`).join(',') || "''"
  await run(env, `UPDATE whatsapp_log SET status = ?, error = COALESCE(?, error), updated_at = ? WHERE wa_message_id = ? AND status IN (${lower})`, status, error, nowIso(), s.id)
}

/** All WhatsApp numbers in a contact field ("+91 94470 11111 / 0484 2345678" → two numbers), normalised. */
export function phonesIn(raw: string | null | undefined, normalize: (x: string) => string | null): string[] {
  return [...new Set(String(raw ?? '').split(/[\/,;|&]|\bor\b|\band\b/i).map((x) => normalize(x.trim())).filter((x): x is string => !!x))].slice(0, 3)
}
