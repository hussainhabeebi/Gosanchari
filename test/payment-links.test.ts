// PhonePe payment links end to end, through the real app (login, sessions, CSRF), with PhonePe simulated.
// The simulation only answers what PhonePe's APIs answer; tests drive "the guest paid" by changing its state.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appFixture, ORIGIN } from './helpers/app-fixture'
import { app } from '../src/index'
import { sha256Hex } from '../src/lib/util'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))
afterEach(() => vi.unstubAllGlobals())

interface SimOrder { amount: number; state: 'PENDING' | 'COMPLETED' | 'FAILED'; txn: string; paidAmount?: number }

function phonepe() {
  const orders = new Map<string, SimOrder>()
  const calls = { token: 0, pay: 0, status: 0 }
  let tokenN = 0
  let validToken = ''
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const auth = new Headers(init?.headers).get('authorization')
    if (url.endsWith('/v1/oauth/token')) {
      calls.token++
      const body = new URLSearchParams(String(init?.body))
      if (body.get('client_secret') !== 'test-secret' || body.get('grant_type') !== 'client_credentials') return new Response('{}', { status: 401 })
      validToken = `tok-${++tokenN}`
      return Response.json({ access_token: validToken, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'O-Bearer' })
    }
    if (auth !== `O-Bearer ${validToken}`) return Response.json({ code: 'UNAUTHORIZED' }, { status: 401 })
    if (url.endsWith('/checkout/v2/pay')) {
      calls.pay++
      const b = JSON.parse(String(init?.body))
      if (!/^[A-Za-z0-9]{1,63}$/.test(b.merchantOrderId) || orders.has(b.merchantOrderId)) return Response.json({ code: 'BAD_REQUEST' }, { status: 400 })
      orders.set(b.merchantOrderId, { amount: b.amount, state: 'PENDING', txn: `T${orders.size + 1}PP` })
      return Response.json({ orderId: `OMO${orders.size}`, state: 'PENDING', expireAt: Date.now() + b.expireAfter * 1000, redirectUrl: `https://mercury-uat.phonepe.com/transact/${b.merchantOrderId}` })
    }
    const m = url.match(/\/checkout\/v2\/order\/([^/]+)\/status/)
    if (m) {
      calls.status++
      const o = orders.get(decodeURIComponent(m[1]))
      if (!o) return Response.json({ code: 'NOT_FOUND' }, { status: 404 })
      return Response.json({ orderId: 'OMO', state: o.state, amount: o.paidAmount ?? o.amount, paymentDetails: o.state === 'PENDING' ? [] : [{ transactionId: o.txn, paymentMode: 'UPI_QR', state: o.state, amount: o.paidAmount ?? o.amount }] })
    }
    throw new Error('unexpected fetch ' + url)
  })
  return {
    orders, calls,
    pay(id: string, state: SimOrder['state'] = 'COMPLETED', paidAmount?: number) { const o = orders.get(id)!; o.state = state; if (paidAmount) o.paidAmount = paidAmount },
    expireToken() { validToken = 'stale' },
  }
}

async function setup(configured = true, mode: 'production' | 'sandbox' = 'production') {
  const f = appFixture()
  if (configured) Object.assign(f.env, { PHONEPE_ENV: mode, PHONEPE_CLIENT_ID: 'TESTCLIENT', PHONEPE_CLIENT_SECRET: 'test-secret', PHONEPE_CLIENT_VERSION: '1', PHONEPE_WEBHOOK_USERNAME: 'gs-hook', PHONEPE_WEBHOOK_PASSWORD: 'hook-pass-123' })
  const pp = phonepe()
  const sales = await f.user('sales', 'pay-sales@example.test')
  const admin = await f.user('admin', 'pay-admin@example.test')
  const pid = Number(f.db.prepare("INSERT INTO properties(slug,name,type,destination,status) VALUES('pay-stay','Pay Stay','resort','Munnar','live')").run().lastInsertRowid)
  const rid = Number(f.db.prepare("INSERT INTO rooms(property_id,name,base_rate) VALUES(?,'Deluxe',5000)").run(pid).lastInsertRowid)
  const bid = Number(f.db.prepare("INSERT INTO bookings(code,property_id,room_id,check_in,check_out,nights,subtotal,total,amount_paid,status,payment_status,source,guest_name,guest_phone,staff_id) VALUES('BK-PAY1',?,?,'2030-01-10','2030-01-12',2,20000,20000,5000,'confirmed','partial','staff','Asha Guest','+919800000001',?)").run(pid, rid, sales.id).lastInsertRowid)
  const create = async (body: Record<string, string>, cookie = sales.cookie) => f.req('/staff/payment-links', { method: 'POST', cookie, body: { booking_ref: 'BK-PAY1', guest_name: 'Asha Guest', guest_phone: '9800000001', amount: '3000', validity_days: '7', note: '', ...body } })
  const link = (where = '1=1') => f.db.prepare(`SELECT * FROM payment_links WHERE ${where} ORDER BY id DESC LIMIT 1`).get() as any
  const attempts = (linkId: number) => f.db.prepare('SELECT * FROM payment_link_attempts WHERE link_id = ? ORDER BY id').all(linkId) as any[]
  const booking = () => f.db.prepare('SELECT amount_paid, payment_status, status FROM bookings WHERE id = ?').get(bid) as any
  const ctx: any = { waitUntil() {}, passThroughOnException() {} }
  const webhook = async (merchantOrderId: string, authorization?: string, event = 'checkout.order.completed', state = 'COMPLETED') =>
    app.request(ORIGIN + '/webhooks/phonepe', { method: 'POST', headers: { 'content-type': 'application/json', ...(authorization === undefined ? { authorization: await sha256Hex('gs-hook:hook-pass-123') } : authorization ? { authorization } : {}) }, body: JSON.stringify({ event, payload: { merchantOrderId, state, amount: 999999 } }) }, f.env, ctx)
  return { ...f, pp, sales, admin, bid, create, link, attempts, booking, webhook }
}

describe('staff payment link generator', () => {
  it('creates a link for a booking, with validation, and shows the share options', async () => {
    const f = await setup()
    expect(await (await f.create({ amount: '0' })).text()).toContain('whole-rupee amount')
    expect(await (await f.create({ amount: '12.5' })).text()).toContain('whole-rupee amount')
    expect(await (await f.create({ booking_ref: '' })).text()).toContain('booking reference')
    const r = await f.create({})
    expect(f.msg(r)).toContain('Payment link created')
    const l = f.link()
    expect(l).toMatchObject({ booking_ref: 'BK-PAY1', booking_id: f.bid, amount: 3000, status: 'pending', guest_phone: '+919800000001', created_by: f.sales.id })
    expect(l.token).toMatch(/^[A-Za-z0-9_-]{32}$/)
    const page = await (await f.req(`/staff/payment-links/${l.id}`, { cookie: f.sales.cookie })).text()
    expect(page).toContain(`https://gosanchari.test/pay/${l.token}`)
    expect(page).toContain('data-copy-text=')
    expect(page).toContain('https://wa.me/919800000001?text=')
    // Lookup finds booking records and approved Booking Approvals.
    const found = await (await f.req('/staff/payment-links/lookup?q=Asha', { cookie: f.sales.cookie })).json() as any
    expect(found.results[0]).toMatchObject({ kind: 'booking', ref: 'BK-PAY1', guest_name: 'Asha Guest' })
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action = 'payment_link.created' AND user_id = ?").get(f.sales.id)).toEqual({ n: 1 })
  })

  it('allows several links per booking and keeps staff to their own links', async () => {
    const f = await setup()
    await f.create({ amount: '3000' }); await f.create({ amount: '2000' })
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM payment_links WHERE booking_ref = 'BK-PAY1'").get()).toEqual({ n: 2 })
    const other = await f.user('sales', 'pay-other@example.test')
    expect((await f.req(`/staff/payment-links/${f.link().id}`, { cookie: other.cookie })).status).toBe(404)
    expect((await f.req(`/staff/payment-links/${f.link().id}`, { cookie: f.admin.cookie })).status).toBe(200)
    const guest = await f.user('guest', 'pay-guest@example.test')
    expect((await f.req('/staff/payment-links/new', { cookie: guest.cookie })).status).toBe(403)
  })
})

describe('guest payment and server-side confirmation', () => {
  it('pays through PhonePe, confirms with the Order Status API and adds the amount to the booking once', async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    const page = await (await f.req(`/pay/${l.token}`)).text()
    expect(page).toContain('₹3,000')
    expect(page).toContain('Pay ₹3,000 with PhonePe')
    const go = await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    expect(go.status).toBe(303)
    const [a] = f.attempts(l.id)
    expect(go.headers.get('location')).toBe(`https://mercury-uat.phonepe.com/transact/${a.merchant_order_id}`)
    expect(f.pp.orders.get(a.merchant_order_id)!.amount).toBe(300000) // paise
    // Back from PhonePe before paying: still pending, nothing recorded, whatever the URL says.
    const back = await f.req(`/pay/${l.token}/return?state=COMPLETED&code=PAYMENT_SUCCESS`)
    expect(back.headers.get('location')).toBe(`/pay/${l.token}?checking=1`)
    expect(f.link().status).toBe('pending')
    expect(f.booking().amount_paid).toBe(5000)
    // The guest pays; the return trip is confirmed with PhonePe.
    f.pp.pay(a.merchant_order_id)
    await f.req(`/pay/${l.token}/return`)
    expect(f.link()).toMatchObject({ status: 'paid', paid_amount: 3000, phonepe_transaction_id: 'T1PP', payment_mode: 'UPI_QR' })
    expect(f.booking()).toEqual({ amount_paid: 8000, payment_status: 'partial', status: 'confirmed' })
    expect(f.db.prepare("SELECT amount, gateway, gateway_order_id, gateway_payment_id FROM payments WHERE booking_id = ?").all(f.bid)).toEqual([{ amount: 3000, gateway: 'phonepe', gateway_order_id: a.merchant_order_id, gateway_payment_id: 'T1PP' }])
    // Webhook, another return, staff check and the daily job: still counted once.
    expect((await f.webhook(a.merchant_order_id)).status).toBe(200)
    expect((await f.webhook(a.merchant_order_id)).status).toBe(200)
    await f.req(`/pay/${l.token}/return`)
    await f.req(`/staff/payment-links/${l.id}/check`, { method: 'POST', cookie: f.sales.cookie, body: {} })
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM payment_link_receipts').get()).toEqual({ n: 1 })
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM payments WHERE booking_id = ?').get(f.bid)).toEqual({ n: 1 })
    expect(f.booking().amount_paid).toBe(8000)
    expect(await (await f.req(`/pay/${l.token}`)).text()).toContain('Payment received')
    // A paid link cannot be paid again.
    expect(f.msg(await f.req(`/pay/${l.token}`, { method: 'POST', body: {} }))).toContain('no longer active')
  })

  it('never marks a payment successful from the browser or the webhook body alone', async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    const [a] = f.attempts(l.id)
    // The webhook claims success, but PhonePe's Order Status API still says PENDING.
    expect((await f.webhook(a.merchant_order_id, undefined, 'checkout.order.completed', 'COMPLETED')).status).toBe(200)
    expect(f.link().status).toBe('pending')
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM payment_link_receipts').get()).toEqual({ n: 0 })
    // Forged or missing webhook credentials are rejected.
    expect((await f.webhook(a.merchant_order_id, 'deadbeef')).status).toBe(401)
    expect((await f.webhook(a.merchant_order_id, '')).status).toBe(401)
    // Once PhonePe really says COMPLETED, the webhook leads to it being recorded.
    f.pp.pay(a.merchant_order_id)
    await f.webhook(a.merchant_order_id)
    expect(f.link().status).toBe('paid')
  })

  it('flags an amount mismatch instead of recording it', async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    const [a] = f.attempts(l.id)
    f.pp.pay(a.merchant_order_id, 'COMPLETED', 100)
    await f.req(`/pay/${l.token}/return`)
    expect(f.attempts(l.id)[0].state).toBe('MISMATCH')
    expect(f.link().status).toBe('pending')
    expect(f.booking().amount_paid).toBe(5000)
    expect(await (await f.req('/admin/payment-links', { cookie: f.admin.cookie })).text()).toContain('Amount mismatch')
  })

  it('lets the guest retry after a failed payment on the same link', async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    f.pp.pay(f.attempts(l.id)[0].merchant_order_id, 'FAILED')
    await f.req(`/pay/${l.token}/return`)
    expect(f.link().status).toBe('failed')
    expect(await (await f.req(`/pay/${l.token}`)).text()).toContain('did not go through')
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    const tries = f.attempts(l.id)
    expect(tries).toHaveLength(2)
    expect(tries[0].merchant_order_id).not.toBe(tries[1].merchant_order_id)
    f.pp.pay(tries[1].merchant_order_id)
    await f.req(`/pay/${l.token}/return`)
    expect(f.link().status).toBe('paid')
    expect(f.booking().amount_paid).toBe(8000)
  })

  it('reuses the open PhonePe order when the guest presses Pay again, and checks it first', async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    const first = await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    const again = await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    expect(again.headers.get('location')).toBe(first.headers.get('location'))
    expect(f.attempts(l.id)).toHaveLength(1)
    // Paid in another tab: pressing Pay again does not start a second payment.
    f.pp.pay(f.attempts(l.id)[0].merchant_order_id)
    expect((await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })).headers.get('location')).toBe(`/pay/${l.token}`)
    expect(f.pp.calls.pay).toBe(1)
    expect(f.link().status).toBe('paid')
  })

  it('does not take payment on expired or cancelled links, or when PhonePe is not set up', async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    f.db.prepare("UPDATE payment_links SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(l.id)
    expect(await (await f.req(`/pay/${l.token}`)).text()).toContain('has expired')
    expect(f.msg(await f.req(`/pay/${l.token}`, { method: 'POST', body: {} }))).toContain('no longer active')
    await f.create({})
    const c = f.link()
    expect(f.msg(await f.req(`/staff/payment-links/${c.id}/cancel`, { method: 'POST', cookie: f.sales.cookie, body: {} }))).toContain('cancelled')
    expect(f.msg(await f.req(`/pay/${c.token}`, { method: 'POST', body: {} }))).toContain('no longer active')
    expect(f.pp.calls.pay).toBe(0)
    expect((await f.req('/pay/not-a-real-token-1234567890')).status).toBe(404)
    const off = await setup(false)
    await off.create({})
    const ol = off.link()
    expect(await (await off.req(`/pay/${ol.token}`)).text()).toContain('not available yet')
    expect(await (await off.req(`/staff/payment-links/${ol.id}`, { cookie: off.sales.cookie })).text()).toContain('PhonePe is not connected yet')
  })

  it('reuses the access token and refreshes it once when PhonePe rejects it', async () => {
    const f = await setup()
    await f.create({}); await f.create({ amount: '1000' })
    const links = f.db.prepare('SELECT * FROM payment_links ORDER BY id').all() as any[]
    await f.req(`/pay/${links[0].token}`, { method: 'POST', body: {} })
    await f.req(`/pay/${links[1].token}`, { method: 'POST', body: {} })
    expect(f.pp.calls.token).toBe(1)
    f.pp.expireToken()
    await f.req(`/pay/${links[0].token}/return`)
    expect(f.pp.calls.token).toBe(2)
  })
})

describe('totals per booking', () => {
  it('adds every successful payment of every link, for booking records and Booking Approvals', async () => {
    const f = await setup()
    await f.create({ amount: '3000' }); await f.create({ amount: '2500' })
    for (const l of f.db.prepare('SELECT * FROM payment_links ORDER BY id').all() as any[]) {
      await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
      f.pp.pay(f.attempts(l.id)[0].merchant_order_id)
      await f.req(`/pay/${l.token}/return`)
    }
    expect(f.booking()).toMatchObject({ amount_paid: 10500 })
    // A Booking Approval reference (no booking record): totals come from the receipts.
    await f.create({ booking_ref: 'VC-777', amount: '4000' })
    const v = f.link()
    expect(v.booking_id).toBeNull()
    await f.req(`/pay/${v.token}`, { method: 'POST', body: {} })
    f.pp.pay(f.attempts(v.id)[0].merchant_order_id)
    await f.req(`/pay/${v.token}/return`)
    const page = await (await f.req(`/staff/payment-links/${v.id}`, { cookie: f.sales.cookie })).text()
    expect(page).toContain('Collected online for VC-777: ₹4,000')
    const dash = await (await f.req('/admin/payment-links', { cookie: f.admin.cookie })).text()
    const perBooking = dash.slice(dash.indexOf('Collected per booking'))
    expect(perBooking).toContain('BK-PAY1'); expect(perBooking).toContain('₹5,500'); expect(perBooking).toContain('VC-777'); expect(perBooking).toContain('₹4,000')
  })
})

describe('admin payment collections', () => {
  it('lists every link with staff, status, transaction id, filters and exports; staff without the permission are refused', async () => {
    const f = await setup()
    await f.create({ amount: '3000' })
    const paid = f.link()
    await f.req(`/pay/${paid.token}`, { method: 'POST', body: {} })
    f.pp.pay(f.attempts(paid.id)[0].merchant_order_id)
    await f.req(`/pay/${paid.token}/return`)
    const other = await f.user('sales', 'pay-other2@example.test')
    await f.create({ amount: '700', booking_ref: 'BK-OTHER' }, other.cookie)
    const dash = await (await f.req('/admin/payment-links', { cookie: f.admin.cookie })).text()
    for (const s of ['sales tester', 'T1PP', '₹3,000', '₹700', 'PhonePe: live']) expect(dash).toContain(s)
    const onlyOther = await (await f.req(`/admin/payment-links?staff=${other.id}`, { cookie: f.admin.cookie })).text()
    expect(onlyOther).toContain('BK-OTHER'); expect(onlyOther).not.toContain('T1PP')
    const onlyPaid = await (await f.req('/admin/payment-links?status=paid', { cookie: f.admin.cookie })).text()
    expect(onlyPaid).toContain('BK-PAY1'); expect(onlyPaid).not.toContain('BK-OTHER')
    const future = await (await f.req('/admin/payment-links?from=2099-01-01', { cookie: f.admin.cookie })).text()
    expect(future).toContain('No payment links match')
    const csv = await (await f.req('/admin/payment-links/export?status=paid', { cookie: f.admin.cookie })).text()
    expect(csv).toContain('phonepe_transaction_id'); expect(csv).toContain('T1PP'); expect(csv).not.toContain('BK-OTHER')
    expect((await f.req('/admin/payment-links', { cookie: f.sales.cookie })).status).toBe(403)
    expect((await f.req('/admin/payment-links/export', { cookie: f.sales.cookie })).status).toBe(403)
  })

  it('confirms payments whose webhook was missed when the dashboard opens or the daily job runs', async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    const [a] = f.attempts(l.id)
    f.pp.pay(a.merchant_order_id)
    f.db.prepare("UPDATE payment_link_attempts SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(a.id)
    await f.req('/admin/payment-links', { cookie: f.admin.cookie })
    expect(f.link().status).toBe('paid')
    expect(f.booking().amount_paid).toBe(8000)
  })
})

describe('Test Mode payments are kept apart from real money', () => {
  it('records a Test Mode payment only as TEST: never on the booking, the payments table or live totals', async () => {
    const f = await setup(true, 'sandbox')
    await f.create({})
    const l = f.link()
    expect(l.mode).toBe('sandbox')
    const guest = await (await f.req(`/pay/${l.token}`)).text()
    expect(guest).toContain('TEST PAYMENT')
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    const [a] = f.attempts(l.id)
    expect(a.mode).toBe('sandbox')
    f.pp.pay(a.merchant_order_id)
    await f.req(`/pay/${l.token}/return`)
    expect(f.link().status).toBe('paid')
    expect(f.db.prepare('SELECT mode FROM payment_link_receipts').all()).toEqual([{ mode: 'sandbox' }])
    expect(f.booking()).toEqual({ amount_paid: 5000, payment_status: 'partial', status: 'confirmed' })
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM payments WHERE booking_id = ?').get(f.bid)).toEqual({ n: 1 - 1 })
    const staffPage = await (await f.req(`/staff/payment-links/${l.id}`, { cookie: f.sales.cookie })).text()
    expect(staffPage).toContain('Collected online for BK-PAY1: ₹0')
    expect(staffPage).toContain('Test Mode payments (not real money, not counted): 1 · ₹3,000')
    expect(staffPage).toContain('>TEST<')
    const dash = await (await f.req('/admin/payment-links', { cookie: f.admin.cookie })).text()
    expect(dash).toContain('TEST MODE (sandbox)'); expect(dash).toContain('Test payments (not real)')
  })

  it('after switching to live, test links cannot be paid or checked and are left out of live reports', async () => {
    const f = await setup(true, 'sandbox')
    await f.create({})
    const t = f.link()
    await f.req(`/pay/${t.token}`, { method: 'POST', body: {} })
    f.env.PHONEPE_ENV = 'production'
    f.pp.pay(f.attempts(t.id)[0].merchant_order_id)
    const statusCalls = f.pp.calls.status
    await f.req(`/pay/${t.token}/return`)
    f.db.prepare("UPDATE payment_link_attempts SET created_at = '2020-01-01T00:00:00.000Z'").run()
    const live = await (await f.req('/admin/payment-links', { cookie: f.admin.cookie })).text()
    expect(f.pp.calls.status).toBe(statusCalls) // never asked PhonePe live about a test order
    expect(f.link().status).toBe('pending')
    expect(live).toContain('No payment links match')
    expect(f.msg(await f.req(`/pay/${t.token}`, { method: 'POST', body: {} }))).toContain('test payment link and cannot be paid')
    expect(await (await f.req(`/pay/${t.token}`)).text()).not.toContain('with PhonePe</button>')
    const all = await (await f.req('/admin/payment-links?mode=all', { cookie: f.admin.cookie })).text()
    expect(all).toContain('BK-PAY1')
    const csv = await (await f.req('/admin/payment-links/export?mode=all', { cookie: f.admin.cookie })).text()
    expect(csv.split('\n')[1]).toContain('TEST')
    // A new link made now is live and works normally.
    await f.create({ amount: '1500' })
    const l = f.link()
    expect(l.mode).toBe('production')
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    f.pp.pay(f.attempts(l.id)[0].merchant_order_id)
    await f.req(`/pay/${l.token}/return`)
    expect(f.booking().amount_paid).toBe(6500)
  })

  it('a live link cannot be paid while PhonePe is switched back to Test Mode', async () => {
    const f = await setup(true, 'production')
    await f.create({})
    const l = f.link()
    f.env.PHONEPE_ENV = 'sandbox'
    expect(f.msg(await f.req(`/pay/${l.token}`, { method: 'POST', body: {} }))).toContain('temporarily unavailable')
    expect(f.pp.calls.pay).toBe(0)
  })
})

describe('PhonePe errors are shown to staff', () => {
  it('records which step failed and what PhonePe said, without any secret', async () => {
    const f = await setup()
    f.env.PHONEPE_CLIENT_SECRET = 'wrong-secret'
    await f.create({})
    const l = f.link()
    expect(f.msg(await f.req(`/pay/${l.token}`, { method: 'POST', body: {} }))).toContain('could not start the payment')
    const [a] = f.attempts(l.id)
    expect(a.state).toBe('FAILED')
    expect(a.error_code).toBe('Sign-in (auth token): HTTP 401')
    const page = await (await f.req(`/staff/payment-links/${l.id}`, { cookie: f.sales.cookie })).text()
    expect(page).toContain('Sign-in (auth token): HTTP 401')
    expect(page).not.toContain('wrong-secret')
  })
})

describe('a failed status check is shown to staff too', () => {
  it('keeps the open attempt and records the Order status error on it', async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    const [a] = f.attempts(l.id)
    f.pp.orders.delete(a.merchant_order_id) // PhonePe answers 404 for the status call
    expect(f.msg(await f.req(`/pay/${l.token}`, { method: 'POST', body: {} }))).toContain('could not reach PhonePe')
    const [after] = f.attempts(l.id)
    expect(after.state).toBe('PENDING')
    expect(after.error_code).toBe('Order status: HTTP 404 NOT_FOUND')
    expect(await (await f.req(`/staff/payment-links/${l.id}`, { cookie: f.sales.cookie })).text()).toContain('Order status: HTTP 404 NOT_FOUND')
  })
})

describe('admin PhonePe status diagnostic', () => {
  it('is admin-only, read-only, and reports each request format without showing the token', async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    const [a] = f.attempts(l.id)
    const payCalls = f.pp.calls.pay
    expect((await f.req(`/admin/payment-links/diagnose?order=${a.merchant_order_id}`, { cookie: f.sales.cookie })).status).toBe(403)
    const manager = await f.user('manager', 'diag-manager@example.test')
    f.setPerms({ manager: { manage_payments: true } })
    expect((await f.req(`/admin/payment-links/diagnose?order=${a.merchant_order_id}`, { cookie: manager.cookie })).status).toBe(403)
    const html = await (await f.req(`/admin/payment-links/diagnose?order=${a.merchant_order_id}`, { cookie: f.admin.cookie })).text()
    expect(html).toContain('Sign-in: <strong>OK</strong>')
    expect(html).toContain('A. Current request')
    expect(html).toContain(`/checkout/v2/order/${a.merchant_order_id}/status?details=false`)
    expect((html.match(/<strong>200<\/strong>/g) ?? []).length).toBeGreaterThanOrEqual(6)
    expect(html).not.toMatch(/tok-\d/)
    expect(html).not.toContain('test-secret')
    expect(f.pp.calls.pay).toBe(payCalls) // nothing created
    expect(f.link().status).toBe('pending') // nothing changed
  })
})

describe('PhonePe refusals are reported in full', () => {
  it('keeps the start of a non-JSON refusal (e.g. a firewall page) and the server header', async () => {
    const f = await setup()
    vi.stubGlobal('fetch', async () => new Response('<html><body><h1>Access Denied</h1>You don\'t have permission. Reference #18.abc</body></html>', { status: 403, headers: { server: 'AkamaiGHost' } }))
    await f.create({})
    const l = f.link()
    await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    expect(f.attempts(l.id)[0].error_code).toBe("Sign-in (auth token): HTTP 403 [server: AkamaiGHost] Access Denied You don't have permission. Reference #18.abc")
  })
})


describe('the guest payment page may hand the browser over to PhonePe', () => {
  it("allows PhonePe in form-action on /pay/:token only", async () => {
    const f = await setup()
    await f.create({})
    const l = f.link()
    const pay = await f.req(`/pay/${l.token}`)
    expect(pay.headers.get('content-security-policy')).toContain("form-action 'self' https://*.phonepe.com;")
    expect(pay.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    const post = await f.req(`/pay/${l.token}`, { method: 'POST', body: {} })
    expect(post.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    const home = await f.req('/')
    expect(home.headers.get('content-security-policy')).toContain("form-action 'self';")
    expect(home.headers.get('referrer-policy')).toBe('no-referrer')
  })
})
