// Resort name privacy at the final checkout: the guest paying for a stay, and the guest's own confirmed bookings,
// see the real resort name; every other page and every other resort stays masked (lib/privacy.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appFixture } from './helpers/app-fixture'
import { bustMasker } from '../src/lib/privacy'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))
beforeEach(() => bustMasker())

function setup() {
  const f = appFixture()
  const prop = (slug: string, name: string, alias: string) => Number(f.db.prepare("INSERT INTO properties(slug,name,public_name,public_slug,type,destination,address,status) VALUES(?,?,?,?,'resort','Munnar','Chithirapuram Road, Munnar','live')").run(slug, name, alias, slug + '-gs').lastInsertRowid)
  const pid = prop('emerald-crest', 'Emerald Crest Resort', 'Munnar Hill Resort GS-901')
  const other = prop('silver-oak', 'Silver Oak Retreat', 'Munnar Valley Resort GS-902')
  const rid = Number(f.db.prepare("INSERT INTO rooms(property_id,name,base_rate) VALUES(?,'Deluxe',5000)").run(pid).lastInsertRowid)
  const booking = (code: string, status: string, paid: number, userId: number | null = null) => Number(f.db.prepare(
    "INSERT INTO bookings(code,property_id,room_id,check_in,check_out,nights,subtotal,total,amount_paid,status,payment_status,source,guest_name,guest_phone,user_id) VALUES(?,?,?,'2030-01-10','2030-01-12',2,20000,20000,?,?,'partial','staff','Asha Guest','+919800000001',?)",
  ).run(code, pid, rid, paid, status, userId).lastInsertRowid)
  const link = (bookingId: number, token: string) => f.db.prepare(
    "INSERT INTO payment_links(token,booking_ref,booking_id,guest_name,amount,mode,expires_at) VALUES(?,?,?,'Asha Guest',3000,'production','2099-01-01T00:00:00Z')",
  ).run(token, 'BK-' + bookingId, bookingId)
  return { ...f, pid, other, booking, link }
}

describe('final checkout shows the real resort name', () => {
  it('payment page: the stay being paid for, with its real name, location and dates', async () => {
    const f = setup()
    f.link(f.booking('BK-CO1', 'confirmed', 0), 'tok-checkout-0000000000001')
    const html = await (await f.req('/pay/tok-checkout-0000000000001')).text()
    expect(html).toContain('Your stay')
    expect(html).toContain('Emerald Crest Resort')
    expect(html).toContain('Chithirapuram Road, Munnar')
    expect(html).toContain('10 Jan 2030')
  })

  it('elsewhere the same guest still sees only aliases', async () => {
    const f = setup()
    const search = await (await f.req('/search?destination=Munnar')).text()
    expect(search).not.toContain('Emerald Crest Resort')
    expect(search).not.toContain('Silver Oak Retreat')
    expect(search).toContain('Munnar Hill Resort GS-901')
  })

  it('reveals only the resort being paid for', async () => {
    const f = setup()
    f.link(f.booking('BK-CO2', 'confirmed', 0), 'tok-checkout-0000000000002')
    f.db.prepare("UPDATE payment_links SET note = 'Upgrade compared with Silver Oak Retreat' WHERE token = 'tok-checkout-0000000000002'").run()
    const html = await (await f.req('/pay/tok-checkout-0000000000002')).text()
    expect(html).toContain('Emerald Crest Resort')
    expect(html).not.toContain('Silver Oak Retreat')
    expect(html).toContain('Munnar Valley Resort GS-902')
  })

  it("non-admin staff still see the alias on the guest's invoice; the paying guest sees the real name", async () => {
    const f = setup()
    const guest = await f.user('guest', 'checkout-guest@example.test')
    const sales = await f.user('sales', 'checkout-sales@example.test')
    f.booking('BK-CO3', 'confirmed', 5000, guest.id)
    expect(guest.cookie).toBeTruthy()
    const mine = await (await f.req('/my/bookings', { cookie: guest.cookie })).text()
    expect(mine).toContain('Emerald Crest Resort')
    const invoice = await (await f.req('/invoice/BK-CO3', { cookie: guest.cookie })).text()
    expect(invoice).toContain('Emerald Crest Resort')
    const staffInvoice = await (await f.req('/invoice/BK-CO3', { cookie: sales.cookie })).text()
    expect(staffInvoice).not.toContain('Emerald Crest Resort')
  })

  it('a booking still on hold stays masked for the guest', async () => {
    const f = setup()
    const guest = await f.user('guest', 'hold-guest@example.test')
    expect(guest.cookie).toBeTruthy()
    const id = f.booking('BK-CO4', 'pending', 0, guest.id)
    const html = await (await f.req(`/my/bookings/${id}`, { cookie: guest.cookie })).text()
    expect(html).not.toContain('Emerald Crest Resort')
    expect(html).not.toContain('Chithirapuram Road')
  })
})
