// @ts-expect-error Test runtime uses Node 24; app types intentionally target Workers.
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error Node filesystem is used only by the local test fixture.
import { readFileSync, readdirSync } from 'node:fs'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { channelFromReferer, gaIds, recordAttribution, reportConfirmedBooking } from '../src/lib/attribution'
import { GA4_READINESS } from '../src/lib/analytics'

function fixture(env: Record<string, unknown> = {}) {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((f: string) => f.endsWith('.sql')).sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(readFileSync('seed/seed.sql', 'utf8'))
  const DB = { prepare(sql: string) {
    let values: any[] = []
    const st = { bind(...v: any[]) { values = v; return st }, async all() { return { results: db.prepare(sql).all(...values) } }, async first() { return db.prepare(sql).get(...values) ?? null }, async run() { db.prepare(sql).run(...values); return {} } }
    return st
  } }
  return { db, env: { DB, KV: { async get() { return null }, async put() {} }, GA4_READINESS, GA4_API_SECRET: 'test-secret', ...env } as any }
}

const ids = async (cookie: string) => {
  let out: any
  const app = new Hono<any>().get('/', (c) => { out = gaIds(c); return c.text('ok') })
  await app.request('/', { headers: { cookie } })
  return out
}

afterEach(() => vi.unstubAllGlobals())

describe('lead attribution', () => {
  it('reads GA ids only after analytics consent', async () => {
    expect(await ids('_ga=GA1.1.123456789.1700000000')).toBeNull()
    expect(await ids('gs_analytics_consent=rejected.1.x; _ga=GA1.1.123456789.1700000000')).toBeNull()
    expect(await ids('gs_analytics_consent=accepted.1.x; _ga=GA1.1.123456789.1700000000; _ga_GKM3ZDK7XT=GS2.1.s1766700000$o1$g1')).toEqual({ clientId: '123456789.1700000000', sessionId: '1766700000' })
    expect(await ids('gs_analytics_consent=accepted.1.x; _ga=GA1.1.123456789.1700000000; _ga_GKM3ZDK7XT=GS1.1.1766700001.3.1')).toEqual({ clientId: '123456789.1700000000', sessionId: '1766700001' })
    expect(await ids('gs_analytics_consent=accepted.1.x; _ga=evil')).toBeNull()
  })

  it('names the channel from the page the enquiry was sent on', () => {
    expect(channelFromReferer('https://gosanchari.com/blog/munnar-honeymoon')).toEqual({ channel: 'blog', landingPath: '/blog/munnar-honeymoon' })
    expect(channelFromReferer('https://gosanchari.com/stay/munnar-resort-gs14').channel).toBe('property_page')
    expect(channelFromReferer('https://gosanchari.com/enquiry').channel).toBe('enquiry_form')
    expect(channelFromReferer(undefined).channel).toBe('enquiry_form')
    expect(channelFromReferer('https://gosanchari.com/', 'chat').channel).toBe('chat')
  })

  it('reports a confirmed booking to GA4 once, with value and channel, and nothing personal', async () => {
    const calls: { url: string; body: any }[] = []
    vi.stubGlobal('fetch', async (url: string, init: any) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response(null, { status: 204 }) })
    const f = fixture()
    const enq = Number(f.db.prepare("INSERT INTO enquiries (code, guest_name, phone) VALUES ('GS-ENQ-T1','Asha','+919000000000')").run().lastInsertRowid)
    await recordAttribution(f.env, 'enquiry', enq, { channel: 'blog', landingPath: '/blog/x', ga: { clientId: '111.222', sessionId: '333' } })
    const sale = { key: 'quote:9', transactionId: 'GS-QT-9', value: 24500, propertyId: 14, enquiryId: enq }
    await reportConfirmedBooking(f.env, sale)
    await reportConfirmedBooking(f.env, sale) // e.g. voucher approved, then booking recorded: still one purchase
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain('measurement_id=G-GKM3ZDK7XT')
    expect(calls[0].body.client_id).toBe('111.222')
    expect(calls[0].body.events[0]).toMatchObject({ name: 'purchase', params: { transaction_id: 'GS-QT-9', value: 24500, currency: 'INR', lead_source: 'blog', session_id: '333', items: [{ item_id: 'GS-014' }] } })
    expect(JSON.stringify(calls[0].body)).not.toMatch(/Asha|9000000000/)
    expect(f.db.prepare('SELECT http_status, channel FROM ga_conversions').get()).toEqual({ http_status: 204, channel: 'blog' })
  })

  it('sends nothing without analytics consent, without the secret, or before activation', async () => {
    const calls: unknown[] = []
    vi.stubGlobal('fetch', async () => { calls.push(1); return new Response(null, { status: 204 }) })
    const f = fixture()
    const enq = Number(f.db.prepare("INSERT INTO enquiries (code, guest_name, phone) VALUES ('GS-ENQ-T2','B','+919000000001')").run().lastInsertRowid)
    await recordAttribution(f.env, 'enquiry', enq, { channel: 'enquiry_form', ga: null })
    await reportConfirmedBooking(f.env, { key: 'booking:1', transactionId: 'B1', value: 1000, propertyId: 1, enquiryId: enq })
    const withGa = Number(f.db.prepare("INSERT INTO enquiries (code, guest_name, phone) VALUES ('GS-ENQ-T3','C','+919000000002')").run().lastInsertRowid)
    await recordAttribution(f.env, 'enquiry', withGa, { channel: 'enquiry_form', ga: { clientId: '1.2', sessionId: null } })
    await reportConfirmedBooking({ ...f.env, GA4_API_SECRET: undefined }, { key: 'booking:2', transactionId: 'B2', value: 1000, propertyId: 1, enquiryId: withGa })
    await reportConfirmedBooking({ ...f.env, GA4_READINESS: undefined }, { key: 'booking:3', transactionId: 'B3', value: 1000, propertyId: 1, enquiryId: withGa })
    expect(calls).toHaveLength(0)
  })

  it('a failed delivery can be retried; it never breaks the confirmation', async () => {
    let fail = true
    const calls: unknown[] = []
    vi.stubGlobal('fetch', async () => { calls.push(1); if (fail) throw new Error('network'); return new Response(null, { status: 204 }) })
    const f = fixture()
    const enq = Number(f.db.prepare("INSERT INTO enquiries (code, guest_name, phone) VALUES ('GS-ENQ-T4','D','+919000000003')").run().lastInsertRowid)
    await recordAttribution(f.env, 'enquiry', enq, { channel: 'package_builder', ga: { clientId: '5.6', sessionId: null } })
    const sale = { key: 'booking:7', transactionId: 'B7', value: 5000, propertyId: 1, enquiryId: enq }
    await expect(reportConfirmedBooking(f.env, sale)).resolves.toBeUndefined()
    fail = false
    await reportConfirmedBooking(f.env, sale)
    expect(calls).toHaveLength(2)
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM ga_conversions').get()).toEqual({ n: 1 })
  })

  it('sends Meta a server-side Purchase once, with hashed phone and Pixel ids, only when the token is set', async () => {
    const calls: { url: string; body: any }[] = []
    vi.stubGlobal('fetch', async (url: string, init: any) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response('{}', { status: 200 }) })
    const f = fixture({ GA4_READINESS: undefined })
    const enq = Number(f.db.prepare("INSERT INTO enquiries (code, guest_name, phone) VALUES ('GS-ENQ-M1','Ravi','+919876543210')").run().lastInsertRowid)
    await recordAttribution(f.env, 'enquiry', enq, { channel: 'blog', meta: { fbp: 'fb.1.1700000000000.123456789', fbc: null } })
    const sale = { key: 'quote:5', transactionId: 'GS-QT-5', value: 18000, propertyId: 7, enquiryId: enq, phone: '+91 98765 43210' }
    await reportConfirmedBooking(f.env, sale) // no token yet
    expect(calls).toHaveLength(0)
    const env = { ...f.env, META_CAPI_TOKEN: 'tok', META_TEST_EVENT_CODE: 'TEST123' }
    await reportConfirmedBooking(env, sale)
    await reportConfirmedBooking(env, sale)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toMatch(/^https:\/\/graph\.facebook\.com\/v\d+\.0\/1373267341618684\/events\?access_token=tok$/)
    const ev = calls[0].body.data[0]
    expect(ev).toMatchObject({ event_name: 'Purchase', event_id: 'meta:quote:5', action_source: 'system_generated', custom_data: { currency: 'INR', value: 18000, order_id: 'GS-QT-5', content_ids: ['GS-007'], lead_source: 'blog' } })
    expect(ev.user_data.fbp).toBe('fb.1.1700000000000.123456789')
    // sha256("919876543210")
    expect(ev.user_data.ph[0]).toBe('92b5072176e723878b5e06ff3ca61898e4eb74e8c46642a0f2db800b17364ab0')
    expect(JSON.stringify(calls[0].body)).not.toMatch(/9876543210|Ravi/)
    expect(calls[0].body.test_event_code).toBe('TEST123')
  })
})
