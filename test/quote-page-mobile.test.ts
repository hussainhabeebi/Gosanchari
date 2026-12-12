// Guest quote page (/q/:token): app-style phone layout — option tabs, fact tiles, collapsible sections and a
// sticky accept bar — while keeping the same accept/feedback/decline forms and resort-name masking.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appFixture } from './helpers/app-fixture'
import { bustMasker } from '../src/lib/privacy'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))
beforeEach(() => bustMasker())

function setup(options = 2) {
  const f = appFixture()
  const pid = Number(f.db.prepare("INSERT INTO properties(slug,name,public_name,public_slug,type,destination,status) VALUES('emerald-crest','Emerald Crest Resort','Munnar Hill Resort GS-901','munnar-hill-resort-gs901','resort','Munnar','live')").run().lastInsertRowid)
  const rid = Number(f.db.prepare("INSERT INTO rooms(property_id,name,base_rate) VALUES(?,'Deluxe',5000)").run(pid).lastInsertRowid)
  const qid = Number(f.db.prepare("INSERT INTO quotations(code,token,staff_id,guest_name,phone,status,valid_till,inclusions,payment_terms) VALUES('QT-M1','tok-mobile-quote-000000001',1,'Asha Guest','919999999999','sent','2099-12-31','Breakfast','UPI only')").run().lastInsertRowid)
  const ids: number[] = []
  for (let i = 0; i < options; i++) ids.push(Number(f.db.prepare("INSERT INTO quotation_options(quotation_id,property_id,room_id,check_in,check_out,adults,rooms_count,meal_plan,subtotal,taxes,total) VALUES(?,?,?,'2099-01-10','2099-01-12',2,1,'CP',?,0,?)").run(qid, pid, rid, 10000 + i * 2000, 10000 + i * 2000).lastInsertRowid))
  return { ...f, qid, ids }
}

describe('guest quote page on phones', () => {
  it('renders the app layout: header, option tabs, fact tiles, accordions and a sticky accept bar', async () => {
    const f = setup(2)
    const html = await (await f.req('/q/tok-mobile-quote-000000001')).text()
    expect(html).toContain('class="qapp"')
    expect(html).toContain('Hi Asha')
    expect(html).toContain('This quotation is an offer, not a confirmed booking.')
    expect(html).toContain('data-qtabs')
    for (const id of f.ids) expect(html).toContain(`data-qtab="${id}"`)
    expect(html).toContain('class="qfacts"')
    expect(html).toContain('<summary>Price breakdown</summary>')
    expect(html).toContain('<summary>Included</summary>')
    expect(html).toContain('<summary>Ask a question or request changes</summary>')
    expect(html).toContain('data-qbar')
    expect(html).toContain(`value="${f.ids[0]}" data-qbar-option`)
    // Each option keeps its own accept form; the hero banner is gone.
    expect(html.match(/action="\/q\/tok-mobile-quote-000000001\/accept"/g)).toHaveLength(3)
    expect(html).not.toContain('journey-banner')
    expect(html).toContain('Balance amount to be paid at the hotel at check-in time.')
  })

  it('keeps the resort name masked and accepts the chosen option from the sticky bar', async () => {
    const f = setup(2)
    const html = await (await f.req('/q/tok-mobile-quote-000000001')).text()
    expect(html).not.toContain('Emerald Crest Resort')
    expect(html).toContain('Munnar Hill Resort GS-901')
    const r = await f.req('/q/tok-mobile-quote-000000001/accept', { method: 'POST', body: { option: String(f.ids[1]) } })
    expect(r.status).toBe(303)
    expect((f.db.prepare('SELECT status, accepted_option_id FROM quotations WHERE id=?').get(f.qid) as any)).toMatchObject({ status: 'accepted', accepted_option_id: f.ids[1] })
    const after = await (await f.req('/q/tok-mobile-quote-000000001')).text()
    expect(after).toContain('qchip-ok')
    expect(after).not.toContain('data-qbar-option')
    expect(after).toContain('Chat with our team')
  })

  it('single option: no tabs, bar labelled Total', async () => {
    const f = setup(1)
    const html = await (await f.req('/q/tok-mobile-quote-000000001')).text()
    expect(html).not.toContain('data-qtabs')
    expect(html).toMatch(/data-qbar-label="true">Total</)
  })
})
