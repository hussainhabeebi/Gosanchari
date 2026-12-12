// Availability check with a resort: staff or admin fill in the dates, guests, rooms and remarks, and the request goes
// to the resort on WhatsApp and email at once. The owner / admins get a copy on WhatsApp. Resort replies on WhatsApp are filed
// under the check automatically (lib/availability-replies.ts); staff then record the resort's answer (available / not available / partly) on the same page.

import { Hono, type Context } from 'hono'
import type { AppEnv } from '../env'
import { page } from '../views/layout'
import { Empty, Field, Pill, Table } from '../views/components'
import { permissionsFor, requirePerm } from '../lib/auth'
import { all, enqueue, first, logActivity, placeholders, run } from '../lib/db'
import { contact as readContact } from '../lib/catalog'
import { sendEmail } from '../lib/integrations'
import { sendJourneyMessage } from '../lib/journey'
import { getSettings } from '../lib/settings'
import { hideRates } from '../lib/availability-replies'
import { phonesIn } from '../lib/walog'
import type { Role } from '../lib/permissions'
import { fmtDate, fmtDateTime, int, isDate, nightsBetween, normalizePhone, nowIso, parseJson, refCode, str, todayIST } from '../lib/util'
import { form, redirectMsg } from './helpers'

export const availabilityCheckRoutes = new Hono<AppEnv>()

const BASE = '/staff/availability-check'
const WA_STATUS: Record<string, string> = { accepted: 'sent to WhatsApp', sent: 'sent', delivered: 'delivered ✓✓', read: 'read ✓✓', failed: 'NOT delivered' }
const STATUS_LABELS: [string, string][] = [['sent', 'Waiting for resort'], ['available', 'Available'], ['partial', 'Partly available'], ['not_available', 'Not available']]

interface CheckRow {
  id: number; code: string; property_id: number; property_name: string; check_in: string; check_out: string; adults: number; children: number
  kids_ages: string; rooms: string; remarks: string; sent_to: string; status: string; resort_reply: string; requester: string | null; requested_by: number | null; created_at: string
}

const esc = (x: unknown) => String(x ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!)

async function seesAll(c: Context<AppEnv>) {
  const u = c.get('user')!
  return u.role === 'admin' || (await permissionsFor(c.env, u.role)).view_all_enquiries
}

availabilityCheckRoutes.get(BASE, requirePerm('manage_quotes'), async (c) => {
  const u = c.get('user')!
  const everyone = await seesAll(c)
  const [props, rooms, checks] = await Promise.all([
    all<{ id: number; name: string; destination: string }>(c.env, "SELECT id, name, destination FROM properties WHERE status != 'hidden' ORDER BY name"),
    all<{ id: number; property_id: number; name: string; units: number }>(c.env, 'SELECT id, property_id, name, units FROM rooms WHERE active = 1 ORDER BY property_id, id'),
    all<CheckRow>(
      c.env,
      `SELECT a.*, p.name AS property_name, u.name AS requester FROM availability_checks a JOIN properties p ON p.id = a.property_id LEFT JOIN users u ON u.id = a.requested_by
       ${everyone ? '' : 'WHERE a.requested_by = ?'} ORDER BY a.id DESC LIMIT 100`,
      ...(everyone ? [] : [u.id]),
    ),
  ])
  const replies = checks.length
    ? await all<{ check_id: number; body: string; media_key: string | null; media_type: string | null; created_at: string }>(c.env,
      `SELECT check_id, body, media_key, media_type, created_at FROM availability_check_replies WHERE check_id IN (${placeholders(checks.length)}) ORDER BY id`, ...checks.map((x) => x.id))
    : []
  const delivery = checks.length
    ? await all<{ ref: string; to_phone: string; status: string; error: string | null }>(c.env,
      `SELECT ref, to_phone, status, error FROM whatsapp_log WHERE id IN (SELECT MAX(id) FROM whatsapp_log WHERE ref IN (${placeholders(checks.length)}) GROUP BY ref, to_phone)`, ...checks.map((x) => `avail:${x.code}`))
    : []
  // Resort rates in replies: only for roles allowed to see net rates.
  const myPerms = await permissionsFor(c.env, u.role)
  const showRates = u.role === 'admin' || myPerms.view_net_rates
  // Resort phone numbers: only for roles allowed to see property contacts; others see "resort".
  const showNumbers = u.role === 'admin' || myPerms.view_property_contacts
  const pre = int(c.req.query('property'))
  const today = todayIST()
  return page(c, { title: 'Check availability with resort', area: 'staff', active: 'availability-check' }, (
    <div class="stack-lg">
      <h1>Check availability with resort</h1>
      <p class="muted">Fill in the stay details and click <strong>Check availability</strong>. The request goes to the resort on WhatsApp and email, and admins get a copy. Replies the resort sends on WhatsApp appear under the request automatically, and you get a WhatsApp alert; then choose the answer below.</p>
      <form method="post" action={BASE} class="card stack">
        <Field label="Property name *">
          <select name="property_id" required data-property-rooms>
            <option value="">Select a property…</option>
            {props.map((p) => <option value={p.id} selected={p.id === pre}>{p.name} — {p.destination}</option>)}
          </select>
        </Field>
        <div class="row">
          <Field label="Check-in date *"><input type="date" name="check_in" required min={today} /></Field>
          <Field label="Check-out date *"><input type="date" name="check_out" required min={today} /></Field>
        </div>
        <div class="row">
          <Field label="No. of adults *"><input type="number" name="adults" min="1" max="200" value="2" required /></Field>
          <Field label="No. of kids"><input type="number" name="children" min="0" max="100" value="0" /></Field>
          <Field label="Kids’ age" hint="e.g. 4, 9"><input name="kids_ages" maxlength={120} placeholder="e.g. 4, 9" /></Field>
        </div>
        <Field label="Room selection" hint="Enter how many rooms of each category you need.">
          <div class="stack">
            {props.map((p) => {
              const list = rooms.filter((r) => r.property_id === p.id)
              return list.length ? (
                <div class="room-pick" data-rooms-for={p.id}>
                  <strong class="small">{p.name}</strong>
                  <div class="facility-grid">
                    {list.map((r) => <label class="check">{r.name} <input type="number" name={`room_${r.id}`} min="0" max={Math.max(r.units, 50)} value="0" class="w-sm" aria-label={`${r.name} rooms`} /></label>)}
                  </div>
                </div>
              ) : null
            })}
            <input name="rooms_other" maxlength={300} placeholder="Other room preference (optional), e.g. 2 pool-view rooms next to each other" />
          </div>
        </Field>
        <Field label="Remarks"><textarea name="remarks" rows={3} maxlength={1000} placeholder="Anything the resort should know: honeymoon, early check-in, extra bed, meal plan…"></textarea></Field>
        <div><button class="btn">Check availability</button></div>
      </form>

      <section class="stack avail-list">
        <h2>{everyone ? 'Recent availability checks' : 'My availability checks'}</h2>
        {checks.length === 0 ? <Empty>No availability checks yet.</Empty> : (
          <Table class="avail-table" head={['Ref', 'Property', 'Stay', 'Guests', 'Rooms', ...(everyone ? ['By'] : []), 'Resort answer']}>
            {checks.map((a) => (
              <tr>
                <td>{a.code}<div class="muted small">{fmtDateTime(a.created_at)}</div>
                  {delivery.filter((d) => d.ref === `avail:${a.code}`).map((d, i, list) => (
                    <div class={`small ${d.status === 'failed' ? 'error' : 'muted'}`}>WhatsApp to {showNumbers ? d.to_phone : list.length > 1 ? `resort (number ${i + 1})` : 'resort'}: {WA_STATUS[d.status] ?? d.status}{d.error ? ` – ${showNumbers ? d.error : d.error.replace(/\+?\d[\d\s-]{8,}\d/g, '[number hidden]')}` : ''}</div>
                  ))}</td>
                <td>{a.property_name}</td>
                <td class="nowrap">{fmtDate(a.check_in)} → {fmtDate(a.check_out)}</td>
                <td>{a.adults} adults{a.children ? `, ${a.children} kids${a.kids_ages ? ` (${a.kids_ages})` : ''}` : ''}</td>
                <td>{a.rooms || '—'}{a.remarks && <div class="muted small">{a.remarks}</div>}</td>
                {everyone && <td>{a.requester ?? '—'}</td>}
                <td>
                  <Pill s={a.status} />
                  {replies.filter((r) => r.check_id === a.id).map((r) => (
                    <div class="small avail-reply">
                      <span class="muted">Resort on WhatsApp · {fmtDateTime(r.created_at)}</span>
                      {r.body && <div style="white-space:pre-wrap">{showRates ? r.body : hideRates(r.body)}</div>}
                      {r.media_key && !showRates && <div class="muted">{r.media_type?.startsWith('image') ? 'Photo' : 'File'} from the resort: visible to management only (it may show rates).</div>}
                      {r.media_key && showRates && (r.media_type?.startsWith('image')
                        ? <a href={`/staff/media/${encodeURIComponent(r.media_key)}`} target="_blank" rel="noopener"><img class="msg-img" src={`/staff/media/${encodeURIComponent(r.media_key)}`} alt="Photo from the resort" /></a>
                        : <a href={`/staff/media/${encodeURIComponent(r.media_key)}`} target="_blank" rel="noopener">Open file from the resort</a>)}
                    </div>
                  ))}
                  {a.resort_reply && <div class="small">{a.resort_reply}</div>}
                  <form method="post" action={`${BASE}/${a.id}`} class="stack mt">
                    <select name="status" aria-label="Resort answer">{STATUS_LABELS.map(([k, l]) => <option value={k} selected={a.status === k}>{l}</option>)}</select>
                    <input name="resort_reply" maxlength={500} value={a.resort_reply} placeholder="Resort’s reply / rate (optional)" />
                    <button class="btn btn-sm btn-outline">Save answer</button>
                  </form>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </section>
    </div>
  ))
})

availabilityCheckRoutes.post(BASE, requirePerm('manage_quotes'), async (c) => {
  const u = c.get('user')!
  const f = await form(c)
  const propertyId = int(f.property_id)
  const back = `${BASE}?property=${propertyId}`
  const p = await first<{ id: number; name: string; destination: string; contact: string; owner_phone: string | null; owner_email: string | null }>(
    c.env, 'SELECT id, name, destination, contact, owner_phone, owner_email FROM properties WHERE id = ?', propertyId,
  )
  if (!p) return redirectMsg(c, BASE, { err: 'Select a property.' })
  const checkIn = f.check_in, checkOut = f.check_out
  if (!isDate(checkIn) || !isDate(checkOut) || checkOut <= checkIn) return redirectMsg(c, back, { err: 'Enter a check-out date after the check-in date.' })
  if (checkIn < todayIST()) return redirectMsg(c, back, { err: 'The check-in date is in the past.' })
  const adults = Math.max(1, Math.min(200, int(f.adults, 1)))
  const children = Math.max(0, Math.min(100, int(f.children, 0)))
  const kidsAges = children ? str(f.kids_ages, 120) : ''
  const remarks = str(f.remarks, 1000)

  // Room selection: only categories of the chosen property count.
  const rooms = await all<{ id: number; name: string }>(c.env, 'SELECT id, name FROM rooms WHERE property_id = ? AND active = 1 ORDER BY id', p.id)
  const picked = rooms.map((r) => ({ r, n: Math.max(0, Math.min(50, int(f[`room_${r.id}`], 0))) })).filter((x) => x.n > 0)
  const other = str(f.rooms_other, 300)
  const roomsText = [...picked.map((x) => `${x.n} × ${x.r.name}`), other].filter(Boolean).join(', ')

  // Where it goes: the resort's WhatsApp number and email addresses.
  const con = readContact(p.contact)
  const resortPhoneRaw = (con.phone || p.owner_phone || '').trim()
  // The contact field is free text: it may hold two numbers, or a number without +91.
  const resortPhones = phonesIn(resortPhoneRaw, normalizePhone)
  const resortPhone = resortPhones[0] ?? ''
  const resortEmails = [...new Set([con.email, con.email2, p.owner_email].map((x) => (x ?? '').trim().toLowerCase()).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)))]
  if (!resortPhone && !resortEmails.length) return redirectMsg(c, back, { err: resortPhoneRaw
    ? `${p.name}'s contact number "${resortPhoneRaw}" is not a valid mobile number and it has no email. Fix it in Admin → Properties → Contact details.`
    : `${p.name} has no contact number or email yet. Add them in Admin → Properties → Contact details.` })

  const code = refCode('AV')
  const nights = nightsBetween(checkIn, checkOut)
  const vars = {
    property: p.name, code, checkin: fmtDate(checkIn), checkout: fmtDate(checkOut), nights, adults, kids: children,
    kids_ages: kidsAges || '-', rooms: roomsText || 'Please suggest the best available', remarks: remarks || '-', staff: u.name,
  }
  const s = await getSettings(c.env)
  const sentTo: { whatsapp: string[]; email: string[] } = { whatsapp: [], email: [] }
  for (const to of resortPhones) {
    // Sent to the resort itself, so it carries the real name (lib/privacy.ts).
    await sendJourneyMessage(c.env, 'availability_check', to, vars, { settings: s, ref: `avail:${code}`, reveal: true })
    sentTo.whatsapp.push(to)
  }
    for (const to of resortEmails) {
    const ok = await sendEmail(c.env, to, `Availability request ${code} – ${fmtDate(checkIn)} to ${fmtDate(checkOut)} – ${s.business.name}`, availabilityEmail({ ...vars, kids_ages: kidsAges, rooms: roomsText, remarks }, s.business.name, s.business.phone, u.name), { reveal: true })
    if (ok) sentTo.email.push(to)
  }

  await run(
    c.env,
    'INSERT INTO availability_checks (code, property_id, check_in, check_out, adults, children, kids_ages, rooms, remarks, sent_to, requested_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    code, p.id, checkIn, checkOut, adults, children, kidsAges, roomsText, remarks, JSON.stringify(sentTo), u.id,
  )
  await logActivity(c.env, u.id, 'availability.check_sent', 'property', p.id, { code, check_in: checkIn, check_out: checkOut, whatsapp: sentTo.whatsapp.length, email: sentTo.email.length })

  // Copy to the owner and to staff who get "availability check" alerts (admins by default) — each number once.
  const copy = `📋 Availability check ${code} sent by ${u.name} to ${p.name} (${sentTo.whatsapp.length ? 'WhatsApp' : ''}${sentTo.whatsapp.length && sentTo.email.length ? ' + ' : ''}${sentTo.email.length ? 'email' : ''}):\n${fmtDate(checkIn)} → ${fmtDate(checkOut)} (${nights}N) · ${adults} adults${children ? `, ${children} kids${kidsAges ? ` (${kidsAges})` : ''}` : ''}\nRooms: ${roomsText || 'not specified'}${remarks ? `\nRemarks: ${remarks}` : ''}\n${c.env.SITE_URL}${BASE}`
  const roles = (s.notifications.availability_check ?? []) as Role[]
  const staff = roles.length
    ? await all<{ id: number; phone: string | null; notify_settings: string }>(c.env, `SELECT id, phone, notify_settings FROM users WHERE active = 1 AND role IN (${placeholders(roles.length)})`, ...roles)
    : []
  const phones = new Set<string>()
  if (s.owner_whatsapp) phones.add(s.owner_whatsapp.replace(/\D/g, ''))
  for (const m of staff) if (m.phone && m.id !== u.id && parseJson<Record<string, boolean>>(m.notify_settings, {}).availability_check !== false) phones.add(m.phone.replace(/\D/g, ''))
  for (const rp of resortPhones) phones.delete(rp.replace(/\D/g, ''))
  for (const to of phones) if (to) await enqueue(c.env, { type: 'whatsapp', to, text: copy, audience: 'staff' })

  const where = [sentTo.whatsapp.length ? 'WhatsApp' : '', sentTo.email.length ? `email (${sentTo.email.length})` : ''].filter(Boolean).join(' and ')
  return redirectMsg(c, BASE, where
    ? { ok: `Availability request ${code} sent to ${p.name} on ${where}. Record the resort’s answer below when they reply.` }
    : { err: `Request ${code} was saved but could not be sent — check the resort’s email address and that email is connected in Settings.` })
})

availabilityCheckRoutes.post(`${BASE}/:id`, requirePerm('manage_quotes'), async (c) => {
  const u = c.get('user')!
  const a = await first<{ id: number; code: string; requested_by: number | null }>(c.env, 'SELECT id, code, requested_by FROM availability_checks WHERE id = ?', int(c.req.param('id')))
  if (!a || (a.requested_by !== u.id && !(await seesAll(c)))) return c.notFound()
  const f = await form(c)
  const status = STATUS_LABELS.some(([k]) => k === f.status) ? f.status : 'sent'
  await run(c.env, 'UPDATE availability_checks SET status = ?, resort_reply = ?, updated_at = ? WHERE id = ?', status, str(f.resort_reply, 500), nowIso(), a.id)
  return redirectMsg(c, BASE, { ok: `Resort answer saved for ${a.code}.` })
})

function availabilityEmail(v: Record<string, string | number>, brand: string, phone: string, staff: string): string {
  const row = (k: string, val: string | number) => `<tr><th style="text-align:left;padding:6px 12px 6px 0;color:#5d6b69;font-weight:600;border-bottom:1px solid #dfe5e3">${esc(k)}</th><td style="padding:6px 0;border-bottom:1px solid #dfe5e3">${esc(val)}</td></tr>`
  return `<div style="font:14px/1.5 Arial,sans-serif;color:#14213d;max-width:560px">
<p>Hello ${esc(v.property)} team,</p>
<p>Greetings from ${esc(brand)}. Please confirm room availability for the stay below:</p>
<table style="border-collapse:collapse;width:100%">${row('Reference', v.code)}${row('Property', v.property)}${row('Check-in', v.checkin)}${row('Check-out', `${v.checkout} (${v.nights} nights)`)}${row('Adults', v.adults)}${row('Kids', v.kids)}${v.kids_ages ? row('Kids’ age', v.kids_ages) : ''}${row('Rooms', v.rooms || 'Please suggest the best available')}${row('Remarks', v.remarks || '-')}</table>
<p>Please reply to this email (or on WhatsApp) with the availability and rates.</p>
<p>Thank you,<br>${esc(staff)}<br>${esc(brand)}${phone ? ` · ${esc(phone)}` : ''}</p></div>`
}
