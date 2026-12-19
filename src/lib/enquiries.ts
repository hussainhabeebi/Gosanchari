// Creating a website enquiry (shared by the enquiry form and the package builder).

import type { Env } from '../env'
import { enqueue, findOrCreateGuest, first, insertId, notifyStaff, run } from './db'
import { nowIso, refCode } from './util'

export interface NewEnquiry {
  userId: number | null
  name: string
  phone: string
  email: string | null
  destination: string | null
  propertyId: number | null
  checkIn: string | null
  checkOut: string | null
  adults: number
  children: number
  budget: number | null
  message: string
  source: string
  whatsappOptin: boolean
}

export async function createEnquiry(env: Env, e: NewEnquiry): Promise<{ id: number; code: string }> {
  const userId = e.userId ?? (await findOrCreateGuest(env, e.phone, e.name, e.email))
  const code = refCode('ENQ')
  // Rule-based auto-assign: staff covering the destination with the fewest open enquiries.
  const assignee = await first<{ id: number }>(
    env,
    `SELECT u.id FROM users u LEFT JOIN staff_destinations sd ON sd.user_id = u.id
     WHERE u.role IN ('sales','manager') AND u.active = 1 AND (sd.destination = ? OR ? IS NULL)
     ORDER BY (SELECT COUNT(*) FROM enquiries e WHERE e.assigned_to = u.id AND e.status IN ('new','in_progress','quoted')) ASC LIMIT 1`,
    e.destination, e.destination,
  )
  const id = await insertId(
    env,
    `INSERT INTO enquiries (code, user_id, guest_name, phone, email, destination, property_id, check_in, check_out, adults, children, budget, message, source, whatsapp_optin, assigned_to, last_guest_msg_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    code, userId, e.name, e.phone, e.email, e.destination, e.propertyId, e.checkIn, e.checkOut, e.adults, e.children,
    e.budget, e.message, e.source, e.whatsappOptin ? 1 : 0, assignee?.id ?? null, nowIso(),
  )
  if (e.message) await run(env, "INSERT INTO messages (enquiry_id, sender, user_id, channel, body) VALUES (?, 'guest', ?, 'website', ?)", id, userId, e.message)
  // AI tags + summary happen in the background so the guest never waits.
  await enqueue(env, { type: 'enquiry_ai', enquiryId: id })
  await notifyStaff(env, 'new_enquiry', `New enquiry ${code} from ${e.name}${e.destination ? ` for ${e.destination}` : ''}.`)
  return { id, code }
}
