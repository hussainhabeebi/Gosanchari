// @ts-expect-error Local Node SQLite fixture.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Local Node filesystem fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { whatsappAdminRoutes } from '../src/routes/admin-whatsapp'
import { webhookRoutes } from '../src/routes/webhooks'
import { hideRates } from '../src/lib/availability-replies'
import { logSend, logStatus } from '../src/lib/walog'
import { createTemplates, refreshTemplateStatus, saveWaConfig, templateBody, waConfig } from '../src/lib/whatsapp'
import { getSettings, saveSetting } from '../src/lib/settings'
import { morningJourney } from '../src/lib/journey'
import { runJob } from '../src/jobs/queue'

function fixture() {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  const DB = { prepare(sql: string) { let args: any[] = []; const st = { bind(...v: any[]) { args = v; return st }, async all() { return { results: db.prepare(sql).all(...args) } }, async first() { return db.prepare(sql).get(...args) ?? null }, async run() { const r = db.prepare(sql).run(...args); return { meta: { last_row_id: Number(r.lastInsertRowid) } } } }; return st } }
  const kv = new Map<string, string>()
  const KV = { async get(k: string, t?: string) { const v = kv.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v }, async put(k: string, v: string) { kv.set(k, v) }, async delete(k: string) { kv.delete(k) } }
  const sent: any[] = []
  const env: any = { DB, KV, JOBS: { async send(m: any) { sent.push(m) } }, SITE_URL: 'https://gosanchari.test', ENVIRONMENT: 'development' }
  const admin = db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get() as any
  const app = new Hono<any>().use('*', async (c, next) => { c.set('user', { id: admin.id, name: 'Admin', role: 'admin', language: 'en' }); await next() }).route('/', whatsappAdminRoutes).route('/', webhookRoutes)
  const post = (path: string, body: Record<string, string | string[]> = {}) => {
    const p = new URLSearchParams()
    for (const [k, v] of Object.entries(body)) for (const x of [v].flat()) p.append(k, x)
    return app.request('https://gosanchari.test' + path, { method: 'POST', body: p }, env)
  }
  const location = async (r: Response) => decodeURIComponent((r.headers.get('location') ?? '').replace(/\+/g, ' '))
  return { db, env, kv, sent, app, post, location }
}

/** A fake Meta Graph API. */
function fakeMeta(opts: { templates?: { name: string; status: string; category?: string }[] } = {}) {
  const calls: { url: string; method: string; body?: any; headers?: any }[] = []
  const created: any[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url, method, body, headers: init.headers })
    const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } })
    const u = new URL(url)
    if (u.pathname.endsWith('/111') && method === 'GET') return json({ display_phone_number: '+91 90000 11111', verified_name: 'Go Sanchari', quality_rating: 'GREEN' })
    if (u.pathname.endsWith('/debug_token')) return json({ data: { app_id: '777', granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: ['222'] }] } })
    if (u.pathname.endsWith('/222/subscribed_apps')) return json({ success: true })
    if (u.pathname.endsWith('/777/subscriptions')) return json({ success: true })
    if (u.pathname.endsWith('/777/uploads')) return json({ id: 'upload:abc' })
    if (u.pathname.endsWith('/upload:abc')) return json({ h: 'HANDLE123' })
    if (u.pathname.endsWith('/222/message_templates') && method === 'POST') { created.push(body); return json({ id: String(created.length), status: 'PENDING', category: body.category }) }
    if (u.pathname.endsWith('/222/message_templates')) return json({ data: opts.templates ?? created.map((t) => ({ name: t.name, status: 'APPROVED', category: t.category })) })
    if (u.pathname.endsWith('/111/messages')) return json({ messages: [{ id: 'wamid.1' }] })
    return json({ error: { message: `unexpected ${method} ${u.pathname}` } }, 400)
  }))
  return { calls, created }
}

afterEach(() => vi.unstubAllGlobals())

describe('template text rules', () => {
  it('numbers variables in order, reuses repeats, and never starts, ends or puts two side by side', () => {
    expect(templateBody('Hi {name}, see {link}. Bye {name}')).toEqual({ body: 'Hi {{1}}, see {{2}}. Bye {{1}}\nThank you.', params: ['name', 'link'], examples: ['Anu Thomas', 'https://gosanchari.com/v/abc123'] })
    expect(templateBody('{name} is here').body).toBe('Hi {{1}} is here')
    expect(templateBody('Kids: {kids}{kids_ages} ok').body).toBe('Kids: {{1}} {{2}} ok')
  })
})

describe('Admin → WhatsApp', () => {
  it('connects with the token and phone number id, finds the business account and connects the webhook', async () => {
    const f = fixture()
    const meta = fakeMeta()
    const before = await (await f.app.request('https://gosanchari.test/admin/whatsapp', {}, f.env)).text()
    expect(before).toContain('Not connected')
    const r = await f.post('/admin/whatsapp/connect', { token: 'EAAGsecret', phone_number_id: '111', app_secret: 'appsecret', verify_token: 'verify-me' })
    const msg = await f.location(r)
    expect(msg).toContain('Connected to Go Sanchari +91 90000 11111')
    expect(msg).toContain('Webhook connected')
    expect(await waConfig(f.env)).toMatchObject({ token: 'EAAGsecret', phone_number_id: '111', waba_id: '222', app_id: '777', app_secret: 'appsecret', verify_token: 'verify-me' })
    const sub = meta.calls.find((c) => c.url.includes('/777/subscriptions'))!
    expect(new URL(sub.url).searchParams.get('callback_url')).toBe('https://gosanchari.test/webhooks/whatsapp')
    // Meta's webhook check uses the saved verify token.
    const ok = await f.app.request('https://gosanchari.test/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42', {}, f.env)
    expect(await ok.text()).toBe('42')
    const page = await (await f.app.request('https://gosanchari.test/admin/whatsapp', {}, f.env)).text()
    expect(page).toContain('✓ Connected')
    expect(page).not.toContain('EAAGsecret') // never shown back
  })

  it('creates every template in one click, with the voucher PDF as a document header, and tracks approval', async () => {
    const f = fixture()
    const meta = fakeMeta()
    await saveWaConfig(f.env, { token: 'T', phone_number_id: '111', waba_id: '222', app_id: '777' })
    const msg = await f.location(await f.post('/admin/whatsapp/templates'))
    expect(msg).toContain('All templates sent to Meta')
    const names = meta.created.map((t) => t.name)
    expect(names).toContain('gs_login_otp')
    expect(names.filter((n) => n.startsWith('gs_')).length).toBe(7)
    const voucher = meta.created.find((t) => t.name.startsWith('gs_voucher_guest_'))
    expect(voucher.category).toBe('UTILITY')
    expect(voucher.components[0]).toEqual({ type: 'HEADER', format: 'DOCUMENT', example: { header_handle: ['HANDLE123'] } })
    expect(voucher.components[1].text).toContain('{{1}}')
    expect(voucher.components[1].example.body_text[0][0]).toBe('Anu Thomas')
    const otp = meta.created.find((t) => t.name === 'gs_login_otp')
    expect(otp.category).toBe('AUTHENTICATION')
    const s = await getSettings(f.env)
    expect(s.wa_templates.checkin_day?.status).toBe('APPROVED') // refreshed right after creating
    expect(s.wa_templates.voucher_guest?.document).toBe(true)

    // A second click does not create them again.
    meta.created.length = 0
    await f.post('/admin/whatsapp/templates')
    expect(meta.created).toEqual([])
  })

  it('makes a new template when a message text changes', async () => {
    const f = fixture()
    const meta = fakeMeta()
    await saveWaConfig(f.env, { token: 'T', phone_number_id: '111', waba_id: '222' })
    await createTemplates(f.env, ['stay_check'])
    const first = (await getSettings(f.env)).wa_templates.stay_check!.name
    await f.post('/admin/whatsapp/messages', { wa_stay_check: 'Hi {name}, all good at {property}? Reply if you need us.', on: ['stay_check', 'checkin_day', 'review_request', 'voucher_guest'] })
    await createTemplates(f.env, ['stay_check'])
    const second = (await getSettings(f.env)).wa_templates.stay_check!.name
    expect(second).not.toBe(first)
    expect(meta.created.at(-1).components[0].text).toBe('Hi {{1}}, all good at {{2}}? Reply if you need us.')
  })

  it('switches automatic messages off', async () => {
    const f = fixture()
    const pid = Number(f.db.prepare("INSERT INTO properties(slug,name,type,destination,status,contact) VALUES('x','X Resort','resort','Munnar','live','{}')").run().lastInsertRowid)
    const rid = Number(f.db.prepare("INSERT INTO rooms(property_id,name,base_rate) VALUES(?,'R',1000)").run(pid).lastInsertRowid)
    f.db.prepare("INSERT INTO bookings(code,property_id,room_id,check_in,check_out,nights,subtotal,total,status,guest_name,guest_phone) VALUES('B1',?,?,'2030-01-01','2030-01-02',1,1000,1000,'confirmed','G','+919800000000')").run(pid, rid)
    await f.post('/admin/whatsapp/messages', { on: ['stay_check'] }) // check-in day reminder off
    expect(await morningJourney(f.env, '2030-01-01')).toBe(0)
    await f.post('/admin/whatsapp/messages', { on: ['checkin_day'] })
    expect(await morningJourney(f.env, '2030-01-01')).toBe(1)
  })

  it('sends guest messages and staff alerts with the approved templates', async () => {
    const f = fixture()
    fakeMeta({ templates: [] })
    await saveSetting(f.env, 'wa_templates', {
      checkin_day: { name: 'gs_checkin_day_x', status: 'APPROVED', params: ['name', 'property', 'time', 'map', 'contact'], document: false, hash: 'x', created_at: '' },
      staff_alert: { name: 'gs_staff_alert_x', status: 'APPROVED', params: ['text'], document: false, hash: 'y', created_at: '' },
    })
    const pid = Number(f.db.prepare("INSERT INTO properties(slug,name,type,destination,status,contact,checkin_time) VALUES('x','X Resort','resort','Munnar','live','{\"phone\":\"+91 94470 1\"}','13:00')").run().lastInsertRowid)
    const rid = Number(f.db.prepare("INSERT INTO rooms(property_id,name,base_rate) VALUES(?,'R',1000)").run(pid).lastInsertRowid)
    f.db.prepare("INSERT INTO bookings(code,property_id,room_id,check_in,check_out,nights,subtotal,total,status,guest_name,guest_phone) VALUES('B1',?,?,'2030-01-01','2030-01-02',1,1000,1000,'confirmed','Meera','+919800000000')").run(pid, rid)
    await morningJourney(f.env, '2030-01-01')
    expect(f.sent.at(-1)).toMatchObject({ template: 'gs_checkin_day_x', params: ['Meera', 'X Resort', '1:00 PM', 'https://maps.google.com/?q=X%20Resort%20Munnar', '+91 94470 1'] })

    // Staff alerts (queue job marked audience: staff) use the staff_alert template, in one line.
    await saveWaConfig(f.env, { token: 'T', phone_number_id: '111' })
    const meta = fakeMeta()
    await runJob(f.env, { type: 'whatsapp', to: '+919811111111', text: 'New enquiry\nfrom Anu', audience: 'staff' })
    const sentMsg = meta.calls.find((c) => c.url.endsWith('/111/messages'))!.body
    expect(sentMsg.template.name).toBe('gs_staff_alert_x')
    expect(sentMsg.template.components[0].parameters[0].text).toBe('New enquiry from Anu')
  })

  it('updates the approval status from Meta’s webhook and from a refresh', async () => {
    const f = fixture()
    await saveSetting(f.env, 'wa_templates', { stay_check: { name: 'gs_stay_check_a', status: 'PENDING', params: ['name'], document: false, hash: 'a', created_at: '' } })
    const body = JSON.stringify({ entry: [{ changes: [{ field: 'message_template_status_update', value: { event: 'REJECTED', message_template_name: 'gs_stay_check_a', reason: 'INVALID_FORMAT' } }] }] })
    const ctx = { waitUntil: async (p: Promise<unknown>) => p, passThroughOnException() {} }
    const waits: Promise<unknown>[] = []
    await f.app.request('https://gosanchari.test/webhooks/whatsapp', { method: 'POST', body }, f.env, { ...ctx, waitUntil: (p: Promise<unknown>) => waits.push(p) } as any)
    await Promise.all(waits)
    expect((await getSettings(f.env)).wa_templates.stay_check).toMatchObject({ status: 'REJECTED', reason: 'INVALID_FORMAT' })

    await saveWaConfig(f.env, { token: 'T', phone_number_id: '111', waba_id: '222' })
    fakeMeta({ templates: [{ name: 'gs_stay_check_a', status: 'APPROVED', category: 'UTILITY' }] })
    expect(await refreshTemplateStatus(f.env)).toBe(true)
    expect((await getSettings(f.env)).wa_templates.stay_check).toMatchObject({ status: 'APPROVED', category: 'UTILITY' })
  })

  it('sends a test message and reports Meta’s answer', async () => {
    const f = fixture()
    const meta = fakeMeta()
    await saveWaConfig(f.env, { token: 'T', phone_number_id: '111' })
    const msg = await f.location(await f.post('/admin/whatsapp/test', { to: '+91 98470 12345', kind: 'stay_check' }))
    expect(msg).toContain('Test sent as plain text')
    expect(meta.calls.at(-1)!.body.text.body).toContain('Anu Thomas')
  })
})

describe('WhatsApp account check', () => {
  it('only reads from Meta, shows Meta error details, and never shows the token', async () => {
    const f = fixture()
    const meta = fakeMeta()
    await saveWaConfig(f.env, { token: 'EAAsecrettoken', phone_number_id: '111', waba_id: '222' })
    const r = await f.app.request('https://gosanchari.test/admin/whatsapp/diagnose', {}, f.env)
    const html = await r.text()
    expect(r.status).toBe(200)
    expect(meta.calls.every((c) => c.method === 'GET')).toBe(true)
    expect(html).toContain('Go Sanchari')
    expect(html).toContain('unexpected GET') // a refused question shows Meta's error text
    expect(html).not.toContain('EAAsecrettoken')
  })

  it('saves Meta error code, subcode and trace id with a failed template', async () => {
    const f = fixture()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'This API is not supported for this WhatsApp Business Account.', code: 200, error_subcode: 2494049, fbtrace_id: 'Abc123' } }), { status: 400 })))
    await saveWaConfig(f.env, { token: 't', phone_number_id: '111', waba_id: '222' })
    await createTemplates(f.env, ['review_request'])
    const s = await getSettings(f.env)
    expect(s.wa_templates.review_request?.reason).toBe('This API is not supported for this WhatsApp Business Account. (code 200, subcode 2494049, trace Abc123)')
  })
})

describe('incoming WhatsApp messages', () => {
  const hook = async (f: ReturnType<typeof fixture>, value: unknown) => {
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} }
    const r = await f.app.request('https://gosanchari.test/webhooks/whatsapp', { method: 'POST', body: JSON.stringify({ entry: [{ changes: [{ field: 'messages', value }] }] }) }, f.env, ctx as any)
    await Promise.all(waits)
    return r
  }
  const setupCheck = async () => {
    const f = fixture()
    await saveWaConfig(f.env, { token: 'T', phone_number_id: '111' })
    const prop = f.db.prepare('SELECT id FROM properties LIMIT 1').get() as any
    const admin = f.db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get() as any
    f.db.prepare("UPDATE users SET phone = '+919800000001' WHERE id = ?").run(admin.id)
    f.db.prepare("INSERT INTO availability_checks (code, property_id, check_in, check_out, sent_to, requested_by) VALUES ('GS-AV-OLD111', ?, '2026-12-20', '2026-12-22', ?, ?)").run(prop.id, JSON.stringify({ whatsapp: ['+91 94470 12345'], email: [] }), admin.id)
    f.db.prepare("INSERT INTO availability_checks (code, property_id, check_in, check_out, sent_to, requested_by) VALUES ('GS-AV-NEW222', ?, '2026-12-24', '2026-12-26', ?, ?)").run(prop.id, JSON.stringify({ whatsapp: ['+91 94470 12345'], email: [] }), admin.id)
    return f
  }
  const enquiries = (f: ReturnType<typeof fixture>) => (f.db.prepare('SELECT COUNT(*) AS n FROM enquiries').get() as any).n

  it('files a resort reply under its availability check and alerts the staff member who sent it', async () => {
    const f = await setupCheck()
    const before = enquiries(f)
    await hook(f, { metadata: { phone_number_id: '111' }, contacts: [{ wa_id: '919447012345', profile: { name: 'Resort' } }], messages: [{ id: 'wamid.R1', from: '919447012345', timestamp: '1', type: 'text', text: { body: 'Available: 2 deluxe rooms, ₹5,000/night' } }] })
    const rows = f.db.prepare('SELECT a.code, r.body FROM availability_check_replies r JOIN availability_checks a ON a.id = r.check_id').all() as any[]
    expect(rows).toEqual([{ code: 'GS-AV-NEW222', body: 'Available: 2 deluxe rooms, ₹5,000/night' }]) // latest open check
    expect(enquiries(f)).toBe(before) // not a guest enquiry
    expect(f.sent.at(-1)).toMatchObject({ type: 'whatsapp', to: '+919800000001', audience: 'staff' })
    expect(f.sent.at(-1).text).toContain('GS-AV-NEW222')

    // Meta retries the same message: recorded once. A reply naming a code goes to that check.
    await hook(f, { metadata: { phone_number_id: '111' }, messages: [{ id: 'wamid.R1', from: '919447012345', timestamp: '1', type: 'text', text: { body: 'Available: 2 deluxe rooms, ₹5,000/night' } }] })
    await hook(f, { metadata: { phone_number_id: '111' }, messages: [{ id: 'wamid.R2', from: '919447012345', timestamp: '2', type: 'text', text: { body: 'For gs-av-old111: sold out' } }] })
    const all = f.db.prepare('SELECT a.code FROM availability_check_replies r JOIN availability_checks a ON a.id = r.check_id ORDER BY r.id').all() as any[]
    expect(all.map((x) => x.code)).toEqual(['GS-AV-NEW222', 'GS-AV-OLD111'])

  })

  it('ignores messages to another number in the same WhatsApp account, and still files guest messages as enquiries', async () => {
    const f = await setupCheck()
    const before = enquiries(f)
    await hook(f, { metadata: { phone_number_id: '999' }, messages: [{ id: 'wamid.X', from: '919811122233', timestamp: '1', type: 'text', text: { body: 'Hi' } }] })
    expect(enquiries(f)).toBe(before)
    await hook(f, { metadata: { phone_number_id: '111' }, messages: [{ id: 'wamid.G', from: '919811122233', timestamp: '1', type: 'text', text: { body: 'Hi, rooms in Munnar?' } }] })
    expect(enquiries(f)).toBe(before + 1)
  })
})

describe('resort rates hidden from staff', () => {
  it('hides amounts but keeps the rest of the reply readable', () => {
    expect(hideRates('Available as of now. Rate Rs.6500/- net on CP dbl occupancy')).toBe('Available as of now. Rate [rate hidden] net on CP dbl occupancy')
    expect(hideRates('₹ 5,000 per night, extra bed 1200/-, kids below 5 free')).toBe('[rate hidden] per night, extra bed [rate hidden], kids below 5 free')
    expect(hideRates('INR 12,500.50 or 6.5k with breakfast for 2 adults, 3 BHK')).toBe('[rate hidden] or [rate hidden] with breakfast for 2 adults, 3 BHK')
    expect(hideRates('Rooms available 24/12 to 26/12. Tariff 4500 MAP')).toBe('Rooms available 24/12 to 26/12. Tariff [rate hidden] MAP')
  })
}
)

describe('WhatsApp delivery log', () => {
  it('records sends and Meta status updates, never moving backwards, with the failure reason', async () => {
    const f = fixture()
    await logSend(f.env, { to: '+919447011111', ref: 'avail:GS-AV-X', id: 'wamid.1' })
    await logSend(f.env, { to: '+919447099999', ref: 'avail:GS-AV-X', error: 'Invalid parameter' })
    await logStatus(f.env, { id: 'wamid.1', status: 'delivered' })
    await logStatus(f.env, { id: 'wamid.1', status: 'sent' }) // late "sent" must not undo "delivered"
    expect(f.db.prepare("SELECT status FROM whatsapp_log WHERE wa_message_id = 'wamid.1'").get()).toEqual({ status: 'delivered' })
    await logStatus(f.env, { id: 'wamid.1', status: 'failed', errors: [{ code: 131047, title: 'Re-engagement message', message: 'Re-engagement message', error_data: { details: 'More than 24 hours have passed' } }] })
    expect(f.db.prepare("SELECT status, error FROM whatsapp_log WHERE wa_message_id = 'wamid.1'").get()).toEqual({ status: 'failed', error: '(131047) Re-engagement message More than 24 hours have passed' })
    expect(f.db.prepare("SELECT status, error FROM whatsapp_log WHERE to_phone = '+919447099999'").get()).toEqual({ status: 'failed', error: 'Invalid parameter' })
  })

  it('takes status updates from the webhook and shows them on the WhatsApp page', async () => {
    const f = fixture()
    fakeMeta()
    await saveWaConfig(f.env, { token: 'T', phone_number_id: '111' })
    await logSend(f.env, { to: '+919447011111', ref: 'avail:GS-AV-Y', id: 'wamid.9' })
    const waits: Promise<unknown>[] = []
    await f.app.request('https://gosanchari.test/webhooks/whatsapp', { method: 'POST', body: JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '111' }, statuses: [{ id: 'wamid.9', status: 'failed', errors: [{ code: 131026, title: 'Message undeliverable' }] }] } }] }] }) }, f.env, { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as any)
    await Promise.all(waits)
    const html = await (await f.app.request('https://gosanchari.test/admin/whatsapp', {}, f.env)).text()
    expect(html).toContain('Recent messages sent')
    expect(html).toContain('Not delivered – (131026) Message undeliverable')
  })

  it('adds the country code to Indian numbers typed without it', async () => {
    const f = fixture()
    const meta = fakeMeta()
    await saveWaConfig(f.env, { token: 'T', phone_number_id: '111' })
    await runJob(f.env, { type: 'whatsapp', to: '094470 11111', text: 'hi' })
    expect(meta.calls.find((c) => c.url.endsWith('/111/messages'))!.body.to).toBe('919447011111')
  })
})
