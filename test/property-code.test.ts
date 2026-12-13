// Property codes for admins: every property has a fixed code "GS-<id>" that admins can see, copy and search by,
// even when its guest-facing alias is a custom name without the code.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appFixture } from './helpers/app-fixture'
import { bustMasker, idFromPropertyCode, propertyCode } from '../src/lib/privacy'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))
beforeEach(() => bustMasker())

async function setup() {
  const f = appFixture()
  const add = (slug: string, name: string, alias: string) => Number(f.db.prepare("INSERT INTO properties(slug,name,public_name,public_slug,type,destination,status) VALUES(?,?,?,?,'resort','Munnar','live')").run(slug, name, alias, slug + '-pub').lastInsertRowid)
  const a = add('emerald-crest', 'Emerald Crest Resort', 'Lakeside Pool Villa')
  const b = add('silver-oak', 'Silver Oak Retreat', 'Munnar Valley Resort ' + 'GS-999')
  const admin = await f.user('admin', 'code-admin@example.test')
  const manager = await f.user('manager', 'code-manager@example.test')
  return { ...f, a, b, admin, manager }
}

describe('property codes', () => {
  it('formats and parses codes', () => {
    expect(propertyCode(7)).toBe('GS-007')
    expect(propertyCode(1234)).toBe('GS-1234')
    for (const q of ['GS-014', 'gs14', 'GS 0014', ' gs-14 ']) expect(idFromPropertyCode(q)).toBe(14)
    for (const q of ['14', 'GS-', 'GS-0', 'Munnar GS-014', 'BK-14', '']) expect(idFromPropertyCode(q)).toBeNull()
  })

  it('admin property list shows the code chip and finds a property by code, even with a custom alias', async () => {
    const f = await setup()
    const code = propertyCode(f.a)
    for (const q of [code, code.replace('-', ''), `gs${f.a}`]) {
      const html = await (await f.req(`/admin/properties?q=${encodeURIComponent(q)}`, { cookie: f.admin.cookie })).text()
      expect(html).toContain('Emerald Crest Resort')
      expect(html).not.toContain('Silver Oak Retreat')
    }
    const all = await (await f.req('/admin/properties', { cookie: f.admin.cookie })).text()
    expect(all).toContain(`data-copy-code="${code}"`)
    expect(all).toContain('Lakeside Pool Villa')
  })

  it('top-bar search jumps straight to the property for an exact code', async () => {
    const f = await setup()
    const r = await f.req(`/admin/search?q=${encodeURIComponent(propertyCode(f.a).toLowerCase())}`, { cookie: f.admin.cookie })
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toBe(`/admin/properties/${f.a}/setup/1`)
    const missing = await f.req('/admin/search?q=GS-98765', { cookie: f.admin.cookie })
    expect(missing.status).toBe(200)
    expect(await missing.text()).toContain('Nothing found.')
  })

  it('edit page shows the code next to the title', async () => {
    const f = await setup()
    const html = await (await f.req(`/admin/properties/${f.a}/setup/1`, { cookie: f.admin.cookie })).text()
    expect(html).toContain(`data-copy-code="${propertyCode(f.a)}"`)
    expect(html).toContain('shown as Lakeside Pool Villa')
  })

  it('non-admin staff can search by code but still never see the real name', async () => {
    const f = await setup()
    const html = await (await f.req(`/staff/rooms?q=${encodeURIComponent(propertyCode(f.a))}`, { cookie: f.manager.cookie })).text()
    expect(html).toContain('Lakeside Pool Villa')
    expect(html).not.toContain('Emerald Crest Resort')
    expect(html).not.toContain('Munnar Valley Resort')
  })
})
