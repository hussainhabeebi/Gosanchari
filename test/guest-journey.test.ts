// @ts-expect-error Local Node SQLite fixture.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Local Node filesystem fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { voucherRoutes } from '../src/routes/vouchers'
import { availabilityCheckRoutes } from '../src/routes/availability-checks'
import { confirmationRoutes } from '../src/routes/confirmation-requests'
import { eveningJourney, morningJourney } from '../src/lib/journey'
import { voucherPdf } from '../src/lib/voucher-pdf'
import { whatsappPayload } from '../src/lib/integrations'
import { wrapText } from '../src/lib/pdf'
import type { VoucherData } from '../src/lib/vouchers'

const TODAY = '2030-12-24'

function fixture() {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  const pid = Number(db.prepare(`INSERT INTO properties(slug,name,type,destination,address,status,facilities,contact,checkin_time,checkout_time,review_link,map_url)
    VALUES('ice-hills','Ice Hills Resort','resort','Munnar','Chinnakanal, Munnar','live','["pool","wifi"]','{"person":"Front office","phone":"+91 94470 11111","email":"stay@icehills.test","email2":"owner@icehills.test"}','14:00','11:00','https://g.page/r/icehills/review','https://maps.app.goo.gl/ice')`).run().lastInsertRowid)
  const rid = Number(db.prepare("INSERT INTO rooms(property_id,name,base_rate,capacity,units) VALUES(?,'Standard AC',4000,3,5)").run(pid).lastInsertRowid)
  const rid2 = Number(db.prepare("INSERT INTO rooms(property_id,name,base_rate,capacity,units) VALUES(?,'Pool Villa',9000,3,2)").run(pid).lastInsertRowid)
  const sales = db.prepare("SELECT id FROM users WHERE email='priya@gosanchari.com'").get() as any
  const admin = db.prepare("SELECT id, phone FROM users WHERE role='admin' LIMIT 1").get() as any
  db.prepare("INSERT INTO settings(key,value) VALUES('owner_whatsapp','\"919999900000\"')").run()
  const bid = Number(db.prepare(`INSERT INTO bookings(code,property_id,room_id,check_in,check_out,nights,adults,children,rooms_count,meal_plan,subtotal,taxes,total,amount_paid,status,payment_status,source,guest_name,guest_phone,staff_id)
    VALUES('GS-BK-ICE001',?,?,'${TODAY}','2030-12-26',2,2,2,1,'CP',16000,800,16800,0,'confirmed','unpaid','staff','Anu Thomas','+91 98470 55555',?)`).run(pid, rid, sales.id).lastInsertRowid)
  const DB = { prepare(sql: string) { let args: any[] = []; const st = { bind(...v: any[]) { args = v; return st }, async all() { return { results: db.prepare(sql).all(...args) } }, async first() { return db.prepare(sql).get(...args) ?? null }, async run() { const r = db.prepare(sql).run(...args); return { meta: { last_row_id: Number(r.lastInsertRowid) } } } }; return st } }
  const sent: any[] = []
  const env: any = { DB, KV: { async get() { return null }, async put() {}, async delete() {} }, JOBS: { async send(m: any) { sent.push(m) } }, SITE_URL: 'http://localhost', ENVIRONMENT: 'development' }
  const as = (id: number, role: string, name = role) => new Hono<any>().use('*', async (c, next) => { c.set('user', { id, name, role, language: 'en' }); await next() })
    .route('/', voucherRoutes).route('/', availabilityCheckRoutes).route('/', confirmationRoutes)
  const anon = new Hono<any>().use('*', async (c, next) => { c.set('user', null); await next() }).route('/', voucherRoutes)
  const post = (app: Hono<any>, path: string, body: Record<string, string> = {}) => app.request('http://localhost' + path, { method: 'POST', body: new URLSearchParams(body) }, env)
  const location = async (r: Response) => decodeURIComponent((r.headers.get('location') ?? '').replace(/\+/g, ' '))
  return { db, env, sent, pid, rid, rid2, bid, sales: as(sales.id, 'sales', 'Priya'), admin: as(admin.id, 'admin'), anon, salesId: sales.id, adminPhone: admin.phone, post, location }
}

describe('Availability check with a resort', () => {
  it('sends the request to the resort on WhatsApp and email, with a copy to the owner and admins', async () => {
    const f = fixture()
    const page = await (await f.sales.request('http://localhost/staff/availability-check', {}, f.env)).text()
    for (const t of ['Check-in date', 'Check-out date', 'Property name', 'No. of adults', 'No. of kids', 'Kids’ age', 'Room selection', 'Remarks', 'Check availability']) expect(page).toContain(t)

    const r = await f.post(f.sales, '/staff/availability-check', {
      property_id: String(f.pid), check_in: '2030-12-24', check_out: '2030-12-26', adults: '4', children: '2', kids_ages: '5, 8',
      [`room_${f.rid}`]: '2', [`room_${f.rid2}`]: '0', remarks: 'Honeymoon couple, early check-in',
    })
    expect(await f.location(r)).toContain('sent to Ice Hills Resort on WhatsApp and email (2)')
    const toResort = f.sent.find((m) => m.to === '+919447011111')
    expect(toResort.text).toContain('Check-in: 24 Dec 2030')
    expect(toResort.text).toContain('Kids: 2 (age: 5, 8)')
    expect(toResort.text).toContain('Rooms: 2 × Standard AC')
    expect(toResort.text).not.toContain('Pool Villa')
    expect(toResort.text).toContain('Honeymoon couple, early check-in')
    const copies = f.sent.filter((m) => m.to !== '+919447011111').map((m) => m.to)
    expect(copies).toContain('919999900000') // owner
    if (f.adminPhone) expect(copies).toContain(f.adminPhone.replace(/\D/g, ''))
    expect(new Set(copies).size).toBe(copies.length) // each number once
    const row = f.db.prepare('SELECT * FROM availability_checks').get() as any
    expect(row).toMatchObject({ property_id: f.pid, adults: 4, children: 2, kids_ages: '5, 8', rooms: '2 × Standard AC', status: 'sent' })
    expect(JSON.parse(row.sent_to)).toEqual({ whatsapp: ['+919447011111'], email: ['stay@icehills.test', 'owner@icehills.test'] })

    await f.post(f.sales, `/staff/availability-check/${row.id}`, { status: 'available', resort_reply: '2 rooms OK at 4200' })
    expect(f.db.prepare('SELECT status, resort_reply FROM availability_checks').get()).toEqual({ status: 'available', resort_reply: '2 rooms OK at 4200' })

    // A reply the resort sent on WhatsApp shows under the request.
    f.db.prepare("INSERT INTO availability_check_replies (check_id, wa_message_id, from_phone, body) VALUES (?, 'wamid.1', '+919447011111', 'Available as of now. Rate Rs.6500/- net on CP for 2 rooms, 24/12')").run(row.id)
    f.db.prepare("INSERT INTO availability_check_replies (check_id, wa_message_id, from_phone, body, media_key, media_type) VALUES (?, 'wamid.2', '+919447011111', '', 'private/avail/1/x.jpg', 'image/jpeg')").run(row.id)
    // Sales staff (no "view net rates"): the reply with the rate hidden, and no rate-card photo.
    const after = await (await f.sales.request('http://localhost/staff/availability-check', {}, f.env)).text()
    expect(after).toContain('Resort on WhatsApp')
    expect(after).toContain('Available as of now. Rate [rate hidden] net on CP for 2 rooms, 24/12')
    expect(after).not.toContain('6500')
    expect(after).not.toContain('private/avail')
    expect(after).toContain('visible to management only')
    // Admin sees everything.
    const full = await (await f.admin.request('http://localhost/staff/availability-check', {}, f.env)).text()
    expect(full).toContain('Rs.6500/-')
    expect(full).toContain('private%2Favail%2F1%2Fx.jpg')
  })

  it('sends to every number in the contact field, adding +91 where it is missing, tagged for delivery tracking', async () => {
    const f = fixture()
    f.db.prepare(`UPDATE properties SET contact = '{"phone":"94470 22222 / 0944 703 3333","email":""}', owner_email = NULL WHERE id = ?`).run(f.pid)
    await f.post(f.sales, '/staff/availability-check', { property_id: String(f.pid), check_in: '2030-12-24', check_out: '2030-12-26', adults: '2' })
    const toResort = f.sent.filter((m) => m.ref?.startsWith('avail:'))
    expect(toResort.map((m) => m.to)).toEqual(['+919447022222', '+919447033333'])
    // A number WhatsApp later reports as not delivered shows on the check with Meta's reason.
    const code = toResort[0].ref.slice(6)
    f.db.prepare("INSERT INTO whatsapp_log (to_phone, ref, wa_message_id, status, error) VALUES ('+919447022222', ?, 'wamid.A', 'failed', '(131026) Message undeliverable')").run(`avail:${code}`)
    const page = await (await f.sales.request('http://localhost/staff/availability-check', {}, f.env)).text()
    // Sales staff (no "view property contacts") do not see the resort's numbers; admin does.
    expect(page).toContain('WhatsApp to resort: NOT delivered – (131026) Message undeliverable')
    expect(page).not.toContain('9447022222')
    expect(page).not.toContain('9447033333')
    const adminPage = await (await f.admin.request('http://localhost/staff/availability-check', {}, f.env)).text()
    expect(adminPage).toContain('WhatsApp to +919447022222: NOT delivered – (131026) Message undeliverable')
  })

  it('explains a contact number that is not a valid mobile number', async () => {
    const f = fixture()
    f.db.prepare(`UPDATE properties SET contact = '{"phone":"12345","email":""}', owner_email = NULL WHERE id = ?`).run(f.pid)
    expect(await f.location(await f.post(f.sales, '/staff/availability-check', { property_id: String(f.pid), check_in: '2030-12-24', check_out: '2030-12-26', adults: '2' }))).toContain('"12345" is not a valid mobile number')
  })

  it('refuses wrong dates and resorts without any contact', async () => {
    const f = fixture()
    expect(await f.location(await f.post(f.sales, '/staff/availability-check', { property_id: String(f.pid), check_in: '2030-12-26', check_out: '2030-12-24', adults: '2' }))).toContain('check-out date after')
    f.db.prepare("UPDATE properties SET contact = '{}', owner_phone = NULL, owner_email = NULL").run()
    expect(await f.location(await f.post(f.sales, '/staff/availability-check', { property_id: String(f.pid), check_in: '2030-12-24', check_out: '2030-12-26', adults: '2' }))).toContain('has no contact number or email')
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM availability_checks').get()).toEqual({ n: 0 })
  })
})

describe('Booking Confirmed voucher to the guest', () => {
  it('goes to the guest on WhatsApp as a PDF when admin approves, and the link serves a real PDF', async () => {
    const f = fixture()
    f.db.prepare("INSERT INTO payments(booking_id,amount,status,gateway,gateway_payment_id,updated_at) VALUES(?,6000,'paid','upi','UTR1','2030-11-01T10:00:00.000Z')").run(f.bid)
    f.db.prepare('UPDATE bookings SET amount_paid = 6000 WHERE id = ?').run(f.bid)
    await f.post(f.sales, `/staff/bookings/${f.bid}/voucher`, { kids_ages: '4, 9' })
    const vid = (f.db.prepare('SELECT id FROM booking_vouchers').get() as any).id
    const ok = await f.location(await f.post(f.admin, `/admin/vouchers/${vid}/approve`, { payment_verified: '1', availability_verified: '1' }))
    expect(ok).toContain('voucher PDF was sent to the guest on WhatsApp')
    const msg = f.sent.find((m) => m.to === '+91 98470 55555')
    expect(msg.text).toContain('CONFIRMED')
    expect(msg.document.filename).toMatch(/^Booking-Confirmed-GS-VC-[A-Z0-9]+\.pdf$/)
    const path = msg.document.link.replace('http://localhost', '')

    const pdf = await f.anon.request('http://localhost' + path, {}, f.env)
    expect(pdf.headers.get('content-type')).toBe('application/pdf')
    const bytes = new Uint8Array(await pdf.arrayBuffer())
    const text = new TextDecoder().decode(bytes)
    expect(text.startsWith('%PDF-1.4')).toBe(true)
    expect(text).toContain('BOOKING CONFIRMED')
    expect(text).toContain('Anu Thomas')
    expect(text).toContain('Rs. 10,800') // balance

    const html = await (await f.anon.request('http://localhost' + path.replace(/\/[^/]+$/, ''), {}, f.env)).text()
    expect(html).toContain('<h1>BOOKING CONFIRMED</h1>')
    expect((await f.anon.request('http://localhost/v/not-a-real-token-123456', {}, f.env)).status).toBe(404)
    f.db.prepare("UPDATE bookings SET status = 'cancelled'").run()
    expect((await f.anon.request('http://localhost' + path, {}, f.env)).status).toBe(404) // cancelled: link stops working
  })

  it('builds a document message (or template with a document header) for WhatsApp', () => {
    expect(whatsappPayload('91', 'hi', undefined, { link: 'https://x/a.pdf', filename: 'a.pdf' })).toMatchObject({ type: 'document', document: { link: 'https://x/a.pdf', filename: 'a.pdf', caption: 'hi' } })
    const t: any = whatsappPayload('91', 'hi', { name: 'gs_voucher', params: ['A'] }, { link: 'https://x/a.pdf', filename: 'a.pdf' })
    expect(t.template.components[0]).toEqual({ type: 'header', parameters: [{ type: 'document', document: { link: 'https://x/a.pdf', filename: 'a.pdf' } }] })
  })
})

describe('Check-in day, evening and check-out messages', () => {
  it('sends each message once, to bookings and approved quotation confirmations', async () => {
    const f = fixture()
    expect(await morningJourney(f.env, TODAY)).toBe(1)
    expect(await morningJourney(f.env, TODAY)).toBe(0) // never twice
    const morning = f.sent.find((m) => m.to === '+91 98470 55555')
    expect(morning.text).toContain('Today is your check-in at Ice Hills Resort')
    expect(morning.text).toContain('2:00 PM')
    expect(morning.text).toContain('https://maps.app.goo.gl/ice')

    expect(await eveningJourney(f.env, TODAY)).toEqual({ stay_check: 1, review_request: 0 })
    expect(f.sent.at(-1).text).toContain('Is the room okay')
    expect(await eveningJourney(f.env, '2030-12-26')).toEqual({ stay_check: 0, review_request: 1 })
    expect(f.sent.at(-1).text).toContain('https://g.page/r/icehills/review')
    expect(await eveningJourney(f.env, '2030-12-26')).toEqual({ stay_check: 0, review_request: 0 })

    // An approved quotation confirmation (no booking made from it) gets the same messages.
    const admin = f.db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get() as any
    const qid = Number(f.db.prepare("INSERT INTO quotations(code,token,staff_id,guest_name,phone,valid_till) VALUES('GS-QT-2','tok-2',?,'Meera','9847012345','2031-01-01')").run(f.salesId).lastInsertRowid)
    const oid = Number(f.db.prepare("INSERT INTO quotation_options(quotation_id,property_id,room_id,check_in,check_out,adults,children,rooms_count,subtotal,taxes,total) VALUES(?,?,?,'2031-01-10','2031-01-12',2,0,1,8000,400,8400)").run(qid, f.pid, f.rid).lastInsertRowid)
    const details = JSON.stringify({ guest_name: 'Meera', guest_phone: '+91 98470 12345', check_in: '2031-01-10', check_out: '2031-01-12', resort_phone: '+91 94470 77777', resort_name: 'Ice Hills Resort' })
    f.db.prepare("INSERT INTO quotation_confirmation_requests(code,quotation_id,option_id,requested_by,submission_key,status,details,payment_verified,availability_verified,decided_by,decided_at) VALUES('VC-Q1',?,?,?,'key-aaaaaaaaaaaaaaaa','approved',?,1,1,?,'2031-01-01')").run(qid, oid, f.salesId, details, admin.id)
    expect(await morningJourney(f.env, '2031-01-10')).toBe(1)
    expect(f.sent.at(-1).to).toBe('+91 98470 12345')
    expect(f.sent.at(-1).text).toContain('+91 94470 77777')
    expect(await eveningJourney(f.env, '2031-01-12')).toEqual({ stay_check: 0, review_request: 1 })
  })

  it('uses the Meta-approved template when one is set', async () => {
    const f = fixture()
    f.db.prepare(`INSERT INTO settings(key,value) VALUES('whatsapp_meta_templates','{"checkin_day":"gs_checkin_day"}')`).run()
    await morningJourney(f.env, TODAY)
    const m = f.sent.at(-1)
    expect(m.template).toBe('gs_checkin_day')
    expect(m.params).toEqual(['Anu Thomas', 'Ice Hills Resort', '2:00 PM', 'https://maps.app.goo.gl/ice', '+91 94470 11111'])
  })
})

describe('voucher PDF', () => {
  it('is a valid PDF with a correct cross-reference table, even with symbols and Malayalam text', () => {
    const v: VoucherData = { booking_code: 'B1', status: 'Confirmed', guest_name: 'അനു Thomas', guest_phone: '1', adults: 2, children: 0, kids_ages: '', resort_name: 'Resort (Main) \\ Wing', resort_phone: '', location: 'Munnar', map_url: null,
      check_in: '2030-01-01', check_out: '2030-01-02', nights: 1, checkin_time: '14:00', checkout_time: '11:00', rooms: 'Deluxe × 1', meal_plan: 'Room only', amenities: Array(60).fill('Swimming pool'), payments: [],
      total: 5000, paid: 5000, balance: 0, staff_remarks: 'Line one\nLine two '.repeat(80), admin_remarks: '₹500 extra — paid' }
    const text = new TextDecoder().decode(voucherPdf(v, { code: 'V1', issued: '2030-01-01T00:00:00Z' }))
    const xref = Number(/startxref\n(\d+)/.exec(text)![1])
    expect(text.slice(xref, xref + 4)).toBe('xref')
    const offsets = [...text.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]))
    offsets.forEach((o, i) => expect(text.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`))
    expect(Number(/\/Count (\d+)/.exec(text)![1])).toBeGreaterThan(1) // long remarks flow onto another page
    expect(text).toContain('Rs. 500 extra - paid')
    expect(text).toContain('Resort \\(Main\\) \\\\ Wing')
  })

  it('wraps text to the width', () => {
    expect(wrapText('aaaa bbbb cccc', 60, 10)).toEqual(['aaaa bbbb', 'cccc'])
  })
})
