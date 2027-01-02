import { canSeeRealNames, nameMatchSql } from '../lib/privacy'
// Admin pages 41–47: staff & roles, reports, Ask AI, reviews, website content, settings, activity log.

import { recommendedState, saveRecommended } from '../lib/recommended'
import { Hono, type MiddlewareHandler } from 'hono'
import type { AppEnv } from '../env'
import { page } from '../views/layout'
import { AiNote, ChartHead, Empty, Field, jsonScript, Pager, Pill, Select, Stat, Table } from '../views/components'
import { hashPassword, logOutEverywhere, permissionsFor, requirePerm, requireStaff } from '../lib/auth'
import { all, enqueue, first, insertId, logActivity, run } from '../lib/db'
import { askAi } from '../lib/assist'
import { DEFAULT_PERMISSIONS, PERMISSION_LABELS, ROLE_LABELS, STAFF_ROLES, type PermissionKey, type Permissions, type Role } from '../lib/permissions'
import { AI_FEATURES, DEFAULT_SETTINGS, getContent, getSettings, JOURNEY_KINDS, saveContent, saveSetting, type AiFeature, type Settings } from '../lib/settings'
import { mediaUrl, resendKey, setResendKey, testResendKey, whatsappConfigured } from '../lib/integrations'
import type { TaxSlab } from '../lib/pricing'
import { cabLines, parseCabLines } from '../lib/package-builder'
import type { ReviewRow } from '../lib/types'
import { csvDownload, ExportButton, exportHref, wantsCsv, canExport } from '../lib/csv-export'
import { addDays, fmtDate, fmtDateTime, int, isDate, money, normalizePhone, parseJson, randomToken, slugify, str, toCsv, todayIST } from '../lib/util'
import { form, pageNum, redirectMsg } from './helpers'
import { clearDestinationsCache, destinations } from '../lib/properties'
import { destinationFaqs, destinationPath, faqText, parseFaqText, type DestinationPage } from '../lib/destination-pages'
import { MOODS, sceneSvg, type Mood } from '../views/moods'
import { raw } from 'hono/html'
import { geminiKey, maskKey, setGeminiKey, testGeminiKey } from '../lib/gemini'

export const admin2Routes = new Hono<AppEnv>()
admin2Routes.use('/admin/*', requireStaff)

const CONFIRMED = "status IN ('confirmed','checked_in','completed')"

// ---------- 41. Staff and roles ----------
const staffAdminOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('user')?.role !== 'admin') return c.text('Admin only', 403)
  await next()
}
type StaffAccount = { id: number; name: string; phone: string | null; email: string | null; role: Role; active: number }
const staffAccount = (c: import('hono').Context<AppEnv>, id: number) => first<StaffAccount>(c.env, "SELECT id, name, phone, email, role, active FROM users WHERE id = ? AND role != 'guest' AND merged_into IS NULL", id)
const activeAdminCount = (c: import('hono').Context<AppEnv>) => first<{ n: number }>(c.env, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND blocked = 0 AND merged_into IS NULL")

admin2Routes.get('/admin/staff', requirePerm('manage_staff'), async (c) => {
  const s = await getSettings(c.env)
  const staff = await all<{ id: number; name: string; phone: string | null; email: string | null; role: Role; active: number; created_at: string }>(c.env, "SELECT id, name, phone, email, role, active, created_at FROM users WHERE role != 'guest' ORDER BY active DESC, role, name")
  const dests = await all<{ user_id: number; destination: string }>(c.env, 'SELECT * FROM staff_destinations')
  const editable: Role[] = ['manager', 'sales', 'accounts']
  const keys = Object.keys(PERMISSION_LABELS) as PermissionKey[]
  const effective = (r: Role) => ({ ...DEFAULT_PERMISSIONS[r], ...(s.role_permissions[r] ?? {}) }) as Permissions
  if (wantsCsv(c)) return csvDownload(c, 'staff', staff.map((u) => ({
    Name: u.name, Phone: u.phone ?? '', Email: u.email ?? '', Role: ROLE_LABELS[u.role] ?? u.role,
    Destinations: dests.filter((d) => d.user_id === u.id).map((d) => d.destination).join('; '), Status: u.active ? 'Active' : 'Disabled', Added: u.created_at,
  })))
  const exportable = await canExport(c)
  return page(c, { title: 'Staff & roles', area: 'admin', active: 'staff' }, (
    <div class="stack-lg">
      <div class="row-between wrap-row"><h1>Staff and roles</h1>{exportable && <ExportButton href={exportHref(c)} />}</div>
      <Table head={['Name', 'Phone / email', 'Role', 'Destinations', 'Status', '']}>
        {staff.map((u) => (
          <tr class={u.active ? '' : 'muted'}>
            <td><strong>{u.name}</strong></td>
            <td>{u.phone ?? '—'}<br />{u.email ?? '—'}</td>
            <td>{ROLE_LABELS[u.role]}</td>
            <td>{dests.filter((d) => d.user_id === u.id).map((d) => d.destination).join(', ') || '—'}</td>
            <td>{u.active ? 'Active' : 'Inactive'}</td>
            <td>{c.get('user')?.role === 'admin' && <div class="row wrap-row">
              <a class="btn btn-sm btn-outline" href={`/admin/staff/${u.id}/edit`}>Edit</a>
              <form method="post" action={`/admin/staff/${u.id}/delete`} data-confirm={`Delete ${u.name} (${u.email || u.phone || u.id})? This deactivates login and preserves historical records.`}>
                <button class="btn btn-sm btn-outline" disabled={!u.active || u.id === c.get('user')!.id} title="Deactivate staff; historical records are preserved">Delete</button>
              </form>
            </div>}</td>
          </tr>
        ))}
      </Table>
      <form method="post" action="/admin/staff" class="card stack">
        <h2>Add staff member</h2>
        <div class="row">
          <Field label="Name"><input name="name" required /></Field>
          <Field label="Mobile (for login code & alerts)"><input name="phone" inputmode="tel" /></Field>
          <Field label="Email (their login)"><input type="email" name="email" /></Field>
        </div>
        <div class="row">
          <Field label="Role"><Select name="role" value="sales" options={STAFF_ROLES.map((r) => [r, ROLE_LABELS[r]])} /></Field>
          <Field label="Password (8+ characters; give each person their own — never share the admin login)"><input type="password" name="password" minlength={8} maxlength={128} autocomplete="new-password" /></Field>
        </div>
        <button class="btn">Add staff</button>
      </form>
      <form method="post" action="/admin/staff/permissions" class="card stack">
        <h2>Permissions by role</h2>
        <p class="muted small">Admins always have every permission. Example: Sales can't see net rates and can give at most 5% discount.</p>
        <Table head={['Permission', ...editable.map((r) => ROLE_LABELS[r])]}>
          {keys.map((k) => (
            <tr>
              <td>{PERMISSION_LABELS[k]}<input type="hidden" name="perm_shown" value={k} /></td>
              {editable.map((r) => (
                <td>{k === 'max_discount_pct'
                  ? <input type="number" name={`${r}.${k}`} value={effective(r)[k]} min="0" max="100" class="w-sm" />
                  : <input type="checkbox" name={`${r}.${k}`} value="1" checked={!!effective(r)[k]} aria-label={`${ROLE_LABELS[r]}: ${PERMISSION_LABELS[k]}`} />}
                </td>
              ))}
            </tr>
          ))}
        </Table>
        <button class="btn">Save permissions</button>
      </form>
    </div>
  ))
})

admin2Routes.post('/admin/staff', requirePerm('manage_staff'), async (c) => {
  const f = await form(c)
  const phone = normalizePhone(f.phone)
  const email = str(f.email, 120).toLowerCase() || null
  if (!str(f.name) || (!phone && !email)) return redirectMsg(c, '/admin/staff', { err: 'Name and a phone or email are required.' })
  if ((str(f.phone) && (!phone || !/^\+[1-9]\d{7,14}$/.test(phone))) || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return redirectMsg(c, '/admin/staff', { err: 'Enter a valid phone number and email address.' })
  if (f.password && (f.password.length < 8 || f.password.length > 128)) return redirectMsg(c, '/admin/staff', { err: 'Password must contain 8–128 characters.' })
  const role = (STAFF_ROLES as string[]).includes(f.role) ? (f.role as Role) : 'sales'
  // Only an admin can create another admin.
  if (role === 'admin' && c.get('user')!.role !== 'admin') return redirectMsg(c, '/admin/staff', { err: 'Only an admin can add another admin.' })
  const existing = await first<{ id: number; role: string }>(c.env, 'SELECT id, role FROM users WHERE (phone = ? AND ? IS NOT NULL) OR (lower(email) = ? AND ? IS NOT NULL)', phone, phone, email, email)
  // Each staff member has their own login. Never re-use or re-role another staff member's account from here.
  if (existing && existing.role !== 'guest') return redirectMsg(c, '/admin/staff', { err: 'That phone or email already belongs to a staff account. Use a different one, or edit that account.' })
  const passwordHash = f.password ? await hashPassword(f.password) : null
  let id: number
  if (existing) {
    await run(c.env, 'UPDATE users SET role = ?, name = ?, active = 1, password_hash = COALESCE(?, password_hash), session_version = session_version + 1 WHERE id = ?', role, str(f.name, 80), passwordHash, existing.id)
    id = existing.id
  } else {
    id = await insertId(c.env, 'INSERT INTO users (role, name, phone, email, password_hash) VALUES (?, ?, ?, ?, ?)', role, str(f.name, 80), phone, email, passwordHash)
  }
  await logActivity(c.env, c.get('user')!.id, 'staff.added', 'user', id, { role, promoted_guest: !!existing, password_set: !!passwordHash })
  return redirectMsg(c, '/admin/staff', { ok: existing ? 'Existing guest account promoted to staff.' : 'Staff member added.' })
})

admin2Routes.post('/admin/staff/permissions', requirePerm('manage_staff'), async (c) => {
  const f = await form(c)
  // Only the permissions that were on the submitted page are changed. A page opened before a new permission
  // existed must not switch that permission off; everything not shown keeps its saved value or default.
  const shown = new Set(f.__all.perm_shown ?? [])
  if (!shown.size) return redirectMsg(c, '/admin/staff', { err: 'This page is out of date. Reload it and save the permissions again.' })
  const saved = (await getSettings(c.env)).role_permissions
  const out: Partial<Record<Role, Partial<Permissions>>> = {}
  for (const r of ['manager', 'sales', 'accounts'] as Role[]) {
    const p: Partial<Permissions> = { ...(saved[r] ?? {}) }
    for (const k of (Object.keys(PERMISSION_LABELS) as PermissionKey[]).filter((k) => shown.has(k))) {
      if (k === 'max_discount_pct') p.max_discount_pct = Math.max(0, Math.min(100, parseFloat(f[`${r}.${k}`]) || 0))
      else (p as Record<string, boolean>)[k] = f[`${r}.${k}`] === '1'
    }
    out[r] = p
  }
  await saveSetting(c.env, 'role_permissions', out)
  await logActivity(c.env, c.get('user')!.id, 'permissions.updated', 'settings', 'role_permissions', out)
  return redirectMsg(c, '/admin/staff', { ok: 'Permissions saved.' })
})

admin2Routes.get('/admin/staff/:id/edit', requirePerm('manage_staff'), staffAdminOnly, async (c) => {
  const u = await staffAccount(c, int(c.req.param('id')))
  if (!u) return c.notFound()
  const assigned = await all<{ destination: string }>(c.env, 'SELECT destination FROM staff_destinations WHERE user_id = ?', u.id)
  const options = [...new Set([...(await destinations(c.env)), ...assigned.map((d) => d.destination)])]
  return page(c, { title: 'Edit staff', area: 'admin', active: 'staff' }, (
    <div class="stack-lg">
    <form method="post" action={`/admin/staff/${u.id}`} class="card stack">
      <h1>Edit staff — {u.name}</h1>
      <div class="grid grid-2">
        <Field label="Name"><input name="name" value={u.name} required maxlength={80} /></Field>
        <Field label="Phone"><input name="phone" value={u.phone ?? ''} inputmode="tel" /></Field>
        <Field label="Email"><input name="email" type="email" value={u.email ?? ''} maxlength={120} /></Field>
        <Field label="Role"><Select name="role" value={u.role} options={STAFF_ROLES.map((r) => [r, ROLE_LABELS[r]])} /></Field>
        <Field label="Assigned destinations" hint="Select all destinations assigned to this staff member."><select name="destinations" multiple size={5}>{options.map((d) => <option value={d} selected={assigned.some((x) => x.destination === d)}>{d}</option>)}</select></Field>
        <Field label="Reset password (optional)" hint="Leave blank to keep the current password."><input name="password" type="password" minlength={8} maxlength={128} autocomplete="new-password" /></Field>
      </div>
      <label class="check"><input name="active" type="checkbox" value="1" checked={!!u.active} /> Active — allow login</label>
      <div class="row wrap-row"><button class="btn">Save Changes</button><a class="btn btn-outline" href="/admin/staff">Cancel</a></div>
    </form>
    <form method="post" action={`/admin/staff/${u.id}/logout-everywhere`} class="card stack" data-confirm={`Log ${u.name} out on every phone and computer?`}>
      <h2>Lost or shared phone?</h2>
      <p class="muted small">Staff stay logged in for 7 days on each device. This ends all of {u.name}’s sessions straight away; they can log in again with their password or phone code. Resetting the password above does this too.</p>
      <div><button class="btn btn-outline btn-danger">Log out of all devices</button></div>
    </form>
    </div>
  ))
})

admin2Routes.post('/admin/staff/:id/logout-everywhere', requirePerm('manage_staff'), staffAdminOnly, async (c) => {
  const u = await staffAccount(c, int(c.req.param('id')))
  if (!u) return c.notFound()
  await logOutEverywhere(c.env, u.id)
  await logActivity(c.env, c.get('user')!.id, 'staff.logged_out_everywhere', 'user', u.id)
  return redirectMsg(c, u.id === c.get('user')!.id ? '/login' : `/admin/staff/${u.id}/edit`, { ok: `${u.name} has been logged out of all devices.` })
})

admin2Routes.post('/admin/staff/:id', requirePerm('manage_staff'), staffAdminOnly, async (c) => {
  const id = int(c.req.param('id'))
  const me = c.get('user')!
  const before = await staffAccount(c, id)
  if (!before) return c.notFound()
  const back = `/admin/staff/${id}/edit`
  const f = await form(c)
  const name = str(f.name, 80), phone = normalizePhone(f.phone), email = str(f.email, 120).toLowerCase() || null
  const active = f.active === '1' ? 1 : 0
  if (!name || (!phone && !email)) return redirectMsg(c, back, { err: 'Name and a phone or email are required.' })
  if ((str(f.phone) && (!phone || !/^\+[1-9]\d{7,14}$/.test(phone))) || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return redirectMsg(c, back, { err: 'Enter a valid phone number and email address.' })
  if (!(STAFF_ROLES as string[]).includes(f.role)) return redirectMsg(c, back, { err: 'Choose a valid staff role.' })
  const role = f.role as Role
  if (f.password && (f.password.length < 8 || f.password.length > 128)) return redirectMsg(c, back, { err: 'Password must contain 8–128 characters.' })
  if (id === me.id && (role !== 'admin' || !active)) return redirectMsg(c, back, { err: "You can't remove your own admin access." })
  if (before.role === 'admin' && before.active && (role !== 'admin' || !active) && (await activeAdminCount(c))!.n <= 1) return redirectMsg(c, back, { err: "You can't deactivate or demote the last active Admin." })
  const conflict = await first(c.env, 'SELECT id FROM users WHERE id != ? AND ((phone = ? AND ? IS NOT NULL) OR (lower(email) = ? AND ? IS NOT NULL))', id, phone, phone, email, email)
  if (conflict) return redirectMsg(c, back, { err: 'That phone or email belongs to another account.' })
  const assigned = [...new Set(f.__all.destinations ?? [])]
  const existingDests = await all<{ destination: string }>(c.env, 'SELECT destination FROM staff_destinations WHERE user_id = ?', id)
  const allowed = new Set([...(await destinations(c.env)), ...existingDests.map((d) => d.destination)])
  if (assigned.some((d) => !allowed.has(d))) return redirectMsg(c, back, { err: 'Choose valid assigned destinations.' })
  const passwordHash = f.password ? await hashPassword(f.password) : null
  const audit = JSON.stringify({ operation_id: randomToken(16), before, after: { name, phone, email, role, active }, destinations: assigned, password_reset: !!f.password })
  // Keep account, assignments and audit together. The audit gate prevents a
  // concurrent last-Admin guard failure from touching destination assignments.
  const auditGate = "EXISTS (SELECT 1 FROM activity_log WHERE user_id = ? AND action = 'staff.updated' AND entity_id = ? AND details = ?)"
  let results: D1Result[]
  try {
    results = await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET name = ?, phone = ?, email = ?, role = ?, active = ?, password_hash = COALESCE(?, password_hash), session_version = session_version + (? IS NOT NULL) WHERE id = ? AND role != 'guest' AND (role != 'admin' OR active != 1 OR (? = 'admin' AND ? = 1) OR (SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1 AND blocked = 0 AND merged_into IS NULL) > 1)").bind(name, phone, email, role, active, passwordHash, passwordHash, id, role, active),
      c.env.DB.prepare("INSERT INTO activity_log (user_id, action, entity, entity_id, details) SELECT ?, 'staff.updated', 'user', ?, ? WHERE changes() = 1").bind(me.id, String(id), audit),
      c.env.DB.prepare(`DELETE FROM staff_destinations WHERE user_id = ? AND ${auditGate}`).bind(id, me.id, String(id), audit),
      ...assigned.map((d) => c.env.DB.prepare(`INSERT INTO staff_destinations (user_id, destination) SELECT ?, ? WHERE ${auditGate}`).bind(id, d, me.id, String(id), audit)),
    ])
  } catch (e) {
    if (/UNIQUE constraint/i.test(String(e))) return redirectMsg(c, back, { err: 'That phone or email belongs to another account.' })
    throw e
  }
  if (!results[0].meta.changes) return redirectMsg(c, back, { err: "Staff access changed. The last active Admin cannot be removed." })
  return redirectMsg(c, '/admin/staff', { ok: 'Staff changes saved.' })
})

admin2Routes.post('/admin/staff/:id/delete', requirePerm('manage_staff'), staffAdminOnly, async (c) => {
  const id = int(c.req.param('id')), me = c.get('user')!
  const before = await staffAccount(c, id)
  if (!before) return c.notFound()
  if (id === me.id) return redirectMsg(c, '/admin/staff', { err: "You can't delete your own Admin account." })
  if (!before.active) return redirectMsg(c, '/admin/staff', { ok: 'Staff member is already inactive.' })
  // Atomic guard also protects against concurrent Admin deactivations.
  const results = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET active = 0 WHERE id = ? AND active = 1 AND role != 'guest' AND (role != 'admin' OR (SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1 AND blocked = 0 AND merged_into IS NULL) > 1)").bind(id),
    c.env.DB.prepare("INSERT INTO activity_log (user_id, action, entity, entity_id, details) SELECT ?, 'staff.deactivated', 'user', ?, ? WHERE changes() = 1").bind(me.id, String(id), JSON.stringify({ before, active: false, method: 'soft_delete' })),
  ])
  if (!results[0].meta.changes) return redirectMsg(c, '/admin/staff', { err: "You can't deactivate the last active Admin." })
  return redirectMsg(c, '/admin/staff', { ok: 'Staff member deactivated. Login is disabled; historical records are preserved.' })
})

// ---------- 42. Reports ----------
admin2Routes.get('/admin/reports', requirePerm('view_reports'), async (c) => {
  const from = isDate(c.req.query('from')) ? c.req.query('from')! : addDays(todayIST(), -29)
  const to = isDate(c.req.query('to')) ? c.req.query('to')! : todayIST()
  const fromTs = new Date(Date.parse(from + 'T00:00:00+05:30')).toISOString()
  const toTs = new Date(Date.parse(to + 'T23:59:59+05:30')).toISOString()
  const nights = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1)
  const [summary, occupancy, staffPerf, sources, funnel, cancellations, daily] = await Promise.all([
    first<{ bookings: number; revenue: number; nights: number; avg: number }>(c.env, `SELECT COUNT(*) AS bookings, COALESCE(SUM(total),0) AS revenue, COALESCE(SUM(nights * rooms_count),0) AS nights, COALESCE(AVG(total),0) AS avg FROM bookings WHERE ${CONFIRMED} AND created_at BETWEEN ? AND ?`, fromTs, toTs),
    all<{ name: string; units: number; sold: number; revenue: number }>(
      c.env,
      `SELECT p.name, (SELECT COALESCE(SUM(units),0) FROM rooms r WHERE r.property_id = p.id AND r.active = 1) AS units,
         COALESCE(SUM(MAX(0, julianday(MIN(b.check_out, ?)) - julianday(MAX(b.check_in, ?))) * b.rooms_count), 0) AS sold, COALESCE(SUM(b.total), 0) AS revenue
       FROM properties p LEFT JOIN bookings b ON b.property_id = p.id AND b.${CONFIRMED} AND b.check_in <= ? AND b.check_out > ?
       WHERE p.status = 'live' GROUP BY p.id ORDER BY revenue DESC`,
      addDays(to, 1), from, to, from,
    ),
    all<{ name: string; enquiries: number; booked: number; quotes: number; revenue: number }>(
      c.env,
      `SELECT u.name,
         (SELECT COUNT(*) FROM enquiries e WHERE e.assigned_to = u.id AND e.created_at BETWEEN ? AND ?) AS enquiries,
         (SELECT COUNT(*) FROM enquiries e WHERE e.assigned_to = u.id AND e.created_at BETWEEN ? AND ? AND e.status = 'booked') AS booked,
         (SELECT COUNT(*) FROM quotations q WHERE q.staff_id = u.id AND q.sent_at BETWEEN ? AND ?) AS quotes,
         (SELECT COALESCE(SUM(total),0) FROM bookings b WHERE b.staff_id = u.id AND b.${CONFIRMED} AND b.created_at BETWEEN ? AND ?) AS revenue
       FROM users u WHERE u.role IN ('sales','manager','admin') AND u.active = 1 ORDER BY revenue DESC`,
      fromTs, toTs, fromTs, toTs, fromTs, toTs, fromTs, toTs,
    ),
    all<{ source: string; n: number; booked: number }>(c.env, "SELECT source, COUNT(*) AS n, SUM(status = 'booked') AS booked FROM enquiries WHERE created_at BETWEEN ? AND ? GROUP BY source ORDER BY n DESC", fromTs, toTs),
    first<{ enquiries: number; quoted: number; booked: number }>(
      c.env,
      `SELECT COUNT(*) AS enquiries, SUM(EXISTS (SELECT 1 FROM quotations q WHERE q.enquiry_id = e.id AND q.sent_at IS NOT NULL)) AS quoted, SUM(e.status = 'booked') AS booked FROM enquiries e WHERE e.created_at BETWEEN ? AND ?`,
      fromTs, toTs,
    ),
    all<{ name: string; n: number; value: number }>(c.env, "SELECT p.name, COUNT(*) AS n, SUM(b.total) AS value FROM bookings b JOIN properties p ON p.id = b.property_id WHERE b.status = 'cancelled' AND b.amount_paid > 0 AND b.cancelled_at BETWEEN ? AND ? GROUP BY p.id ORDER BY n DESC", fromTs, toTs),
    all<{ d: string; n: number; rev: number }>(c.env, `SELECT substr(created_at,1,10) AS d, COUNT(*) AS n, SUM(total) AS rev FROM bookings WHERE ${CONFIRMED} AND created_at BETWEEN ? AND ? GROUP BY d ORDER BY d`, fromTs, toTs),
  ])
  const exportName = c.req.query('export')
  if (exportName) {
    const map: Record<string, Record<string, unknown>[]> = { occupancy, staff: staffPerf, sources, cancellations, daily }
    const rows = map[exportName]
    if (!rows) return c.notFound()
    return new Response('\uFEFF' + toCsv(rows), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${exportName}-${from}-${to}.csv"` } })
  }
  const qs = `from=${from}&to=${to}`
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—')
  return page(c, { title: 'Reports', area: 'admin', active: 'reports', head: <ChartHead /> }, (
    <div class="stack-lg">
      <h1>Reports</h1>
      <form method="get" class="row filters-inline">
        <Field label="From"><input type="date" name="from" value={from} /></Field>
        <Field label="To"><input type="date" name="to" value={to} /></Field>
        <button class="btn btn-sm">Apply</button>
      </form>
      <div class="stats">
        <Stat label="Bookings" value={summary?.bookings ?? 0} />
        <Stat label="Revenue" value={money(summary?.revenue ?? 0)} />
        <Stat label="Room-nights sold" value={summary?.nights ?? 0} />
        <Stat label="Average booking" value={money(summary?.avg ?? 0)} />
      </div>
      <section class="card">
        <div class="row-between"><h2>Bookings and revenue</h2><a class="small" href={`/admin/reports?${qs}&export=daily`}>Export</a></div>
        <canvas id="ch-report" height="120"></canvas>
        {jsonScript('report-data', { labels: daily.map((d) => d.d.slice(5)), bookings: daily.map((d) => d.n), revenue: daily.map((d) => d.rev) })}
      </section>
      <section class="card">
        <h2>Conversion funnel</h2>
        <div class="funnel">
          <div><strong>{funnel?.enquiries ?? 0}</strong> enquiries</div>
          <div>→ <strong>{funnel?.quoted ?? 0}</strong> quoted ({pct(funnel?.quoted ?? 0, funnel?.enquiries ?? 0)})</div>
          <div>→ <strong>{funnel?.booked ?? 0}</strong> booked ({pct(funnel?.booked ?? 0, funnel?.enquiries ?? 0)})</div>
        </div>
      </section>
      <section class="card">
        <div class="row-between"><h2>Occupancy per property</h2><a class="small" href={`/admin/reports?${qs}&export=occupancy`}>Export</a></div>
        <Table head={['Property', 'Room-nights sold', 'Available', 'Occupancy', 'Revenue']}>
          {occupancy.map((o) => <tr><td>{o.name}</td><td>{Math.round(o.sold)}</td><td>{o.units * nights}</td><td>{pct(o.sold, o.units * nights)}</td><td>{money(o.revenue)}</td></tr>)}
        </Table>
      </section>
      <div class="grid grid-2">
        <section class="card">
          <div class="row-between"><h2>Staff performance</h2><a class="small" href={`/admin/reports?${qs}&export=staff`}>Export</a></div>
          <Table head={['Staff', 'Enquiries', 'Quotes', 'Booked', 'Conversion', 'Revenue']}>
            {staffPerf.map((s) => <tr><td>{s.name}</td><td>{s.enquiries}</td><td>{s.quotes}</td><td>{s.booked}</td><td>{pct(s.booked, s.enquiries)}</td><td>{money(s.revenue)}</td></tr>)}
          </Table>
        </section>
        <section class="card">
          <div class="row-between"><h2>Enquiry sources</h2><a class="small" href={`/admin/reports?${qs}&export=sources`}>Export</a></div>
          <Table head={['Source', 'Enquiries', 'Booked', 'Conversion']}>{sources.map((s) => <tr><td>{s.source}</td><td>{s.n}</td><td>{s.booked}</td><td>{pct(s.booked, s.n)}</td></tr>)}</Table>
        </section>
      </div>
      <section class="card">
        <div class="row-between"><h2>Cancellations</h2><a class="small" href={`/admin/reports?${qs}&export=cancellations`}>Export</a></div>
        {cancellations.length === 0 ? <p class="muted">None in this period.</p> : <Table head={['Property', 'Cancelled', 'Value']}>{cancellations.map((x) => <tr><td>{x.name}</td><td>{x.n}</td><td>{money(x.value)}</td></tr>)}</Table>}
      </section>
    </div>
  ))
})

// ---------- 43. Ask AI ----------
admin2Routes.get('/admin/ask', requirePerm('ask_ai'), async (c) => {
  const u = c.get('user')!
  const q = str(c.req.query('q'), 300)
  const result = q ? await askAi(c.env, q) : null
  const historyKey = `askai:history:${u.id}`
  const history = (await c.env.KV.get<string[]>(historyKey, 'json')) ?? []
  if (q && result && !result.error) await c.env.KV.put(historyKey, JSON.stringify([q, ...history.filter((h) => h !== q)].slice(0, 10)), { expirationTtl: 30 * 86400 })
  if (q) await logActivity(c.env, u.id, 'ask_ai', 'ai', null, { question: q, sql: result?.sql, error: result?.error })
  const examples = ['Which property earned the most in the last 30 days?', 'Which staff member closed the most bookings last week?', 'How many enquiries came from Instagram this month?', 'Average booking value by destination this year']
  return page(c, { title: 'Ask AI', area: 'admin', active: 'ask', head: result?.chart ? <ChartHead /> : undefined }, (
    <div class="stack-lg">
      <h1>Ask AI <span class="ai-badge">AI</span></h1>
      <p class="muted">Ask a business question in plain words. The AI writes a safe, read-only query on your data and explains the result.</p>
      <form method="get" class="row ask-form">
        <input name="q" value={q} maxlength={300} placeholder="Which property earned the most in November?" required autofocus />
        <button class="btn">Ask</button>
      </form>
      <div class="chips">{[...history, ...examples].slice(0, 8).map((e) => <a class="chip" href={`/admin/ask?q=${encodeURIComponent(e)}`}>{e}</a>)}</div>
      {result && (
        <section class="card stack">
          {result.error ? <p class="error">{result.error}</p> : <AiNote>{result.explanation}</AiNote>}
          {result.rows.length === 1 && result.columns.length <= 2 ? (
            <div class="big-number">{result.columns.map((col) => <div><span class="muted small">{col}</span><strong>{String(result.rows[0][col] ?? '')}</strong></div>)}</div>
          ) : result.rows.length > 0 && (
            <Table head={result.columns}>{result.rows.slice(0, 50).map((r) => <tr>{result.columns.map((col) => <td>{typeof r[col] === 'number' && /total|revenue|amount|earn|value|spent/i.test(col) ? money(r[col] as number) : String(r[col] ?? '')}</td>)}</tr>)}</Table>
          )}
          {result.chart && <><canvas id="ch-ask" height="140"></canvas>{jsonScript('ask-data', result.chart)}</>}
          {result.sql && <details><summary class="small muted">Show query</summary><pre class="sql">{result.sql}</pre></details>}
        </section>
      )}
    </div>
  ))
})

// ---------- 44. Reviews ----------
admin2Routes.get('/admin/reviews', requirePerm('manage_reviews'), async (c) => {
  const status = c.req.query('status') ?? 'pending'
  const pg = pageNum(c)
  if (wantsCsv(c)) return csvDownload(c, 'reviews', await all(c.env,
    `SELECT r.created_at AS Date, p.name AS Property, r.guest_name AS Guest, r.rating AS Rating, r.body AS Review, r.status AS Status, CASE WHEN r.flagged THEN 'Yes' ELSE '' END AS Flagged, r.reply AS Reply
     FROM reviews r JOIN properties p ON p.id = r.property_id ${status === 'all' ? '' : 'WHERE r.status = ?'} ORDER BY r.id DESC`, ...(status === 'all' ? [] : [status])))
  const exportable = await canExport(c)
  const rows = await all<ReviewRow & { property_name: string; slug: string }>(
    c.env,
    `SELECT r.*, p.name AS property_name, p.slug FROM reviews r JOIN properties p ON p.id = r.property_id ${status === 'all' ? '' : 'WHERE r.status = ?'} ORDER BY r.flagged DESC, r.id DESC LIMIT 31 OFFSET ?`,
    ...(status === 'all' ? [] : [status]), (pg - 1) * 30,
  )
  const problems = await all<{ body: string; period: string; property_id: number | null }>(c.env, "SELECT body, period, property_id FROM insights WHERE kind = 'review_problems' ORDER BY id DESC LIMIT 5")
  return page(c, { title: 'Reviews', area: 'admin', active: 'reviews' }, (
    <div class="stack-lg">
      <div class="row-between wrap-row"><h1>Reviews</h1><div class="row">{exportable && <ExportButton href={exportHref(c)} />}<a class="btn btn-outline" href="/staff/review-links">Generate Review Link</a></div></div>
      {problems.map((p) => <AiNote label={`Problem alert (${p.period})`}>{p.body}</AiNote>)}
      <nav class="tabs">{[['pending', 'Waiting'], ['approved', 'Live'], ['hidden', 'Hidden'], ['all', 'All']].map(([k, l]) => <a href={`/admin/reviews?status=${k}`} class={status === k ? 'active' : ''}>{l}</a>)}</nav>
      {rows.length === 0 && <Empty>No reviews here.</Empty>}
      {rows.slice(0, 30).map((r) => (
        <div class={`card review-admin ${r.flagged ? 'flagged' : ''}`}>
          <div class="row-between">
            <div><strong>{r.guest_name}</strong> on <a href={`/stay/${r.slug}`} target="_blank">{r.property_name}</a> · {'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)} · {fmtDate(r.created_at)}</div>
            <div><Pill s={r.status} />{r.flagged ? <span class="pill pill-urgent" title={r.flag_reason ?? ''}>⚑ flagged: {r.flag_reason}</span> : null}</div>
          </div>
          <p>{r.body}</p>
          {parseJson<string[]>(r.photos, []).length > 0 && <div class="review-photos">{parseJson<string[]>(r.photos, []).map((k) => <img src={mediaUrl(k, 200)} alt="" />)}</div>}
          <form method="post" action={`/admin/reviews/${r.id}`} class="stack">
            <Field label="Public reply">
              <textarea name="reply" rows={2} placeholder={r.reply_draft ? '' : 'Write a reply (optional)'}>{r.reply ?? r.reply_draft ?? ''}</textarea>
            </Field>
            {!r.reply && r.reply_draft && <span class="small muted"><span class="ai-badge sm">AI</span> Draft reply — edit before saving.</span>}
            <div class="row">
              <button class="btn btn-sm" name="action" value="approve">Approve{r.status === 'approved' ? ' & save reply' : ''}</button>
              <button class="btn btn-sm btn-outline" name="action" value="hide">Hide</button>
            </div>
          </form>
        </div>
      ))}
      <Pager page={pg} hasMore={rows.length > 30} base={`/admin/reviews?status=${status}`} />
    </div>
  ))
})

admin2Routes.post('/admin/reviews/:id', requirePerm('manage_reviews'), async (c) => {
  const id = int(c.req.param('id'))
  const f = await form(c)
  const r = await first<ReviewRow>(c.env, 'SELECT * FROM reviews WHERE id = ?', id)
  if (!r) return c.notFound()
  const status = f.action === 'hide' ? 'hidden' : 'approved'
  await run(c.env, 'UPDATE reviews SET status = ?, reply = ? WHERE id = ?', status, str(f.reply, 1000) || null, id)
  await run(
    c.env,
    "UPDATE properties SET rating_avg = COALESCE((SELECT AVG(rating) FROM reviews WHERE property_id = ? AND status = 'approved'), 0), rating_count = (SELECT COUNT(*) FROM reviews WHERE property_id = ? AND status = 'approved') WHERE id = ?",
    r.property_id, r.property_id, r.property_id,
  )
  await logActivity(c.env, c.get('user')!.id, `review.${status}`, 'review', id)
  return c.redirect(c.req.header('referer') ?? '/admin/reviews', 303)
})

// Curated homepage recommendations use the existing content table; never property duplicates.
admin2Routes.get('/admin/recommended-properties', staffAdminOnly, requirePerm('manage_content'), async c => {
  const state = await recommendedState(c.env)
  const q = str(c.req.query('q'), 100)
  const selectedRows = state.ids.length ? await all<{ id: number; name: string; destination: string; status: string }>(c.env,
    `SELECT id,name,destination,status FROM properties WHERE id IN (${state.ids.map(() => '?').join(',')})`, ...state.ids) : []
  const selected = state.ids.map(id => selectedRows.find(p => p.id === id) ?? {id,name:'Unavailable property',destination:'',status:'missing'})
  const search = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'
  const choices = await all<{ id: number; name: string; destination: string }>(c.env,
    `SELECT id,name,destination FROM properties WHERE status = 'live' AND (${nameMatchSql(canSeeRealNames(c.get('user')), '').replace('LIKE ?', "LIKE ? ESCAPE '\\'")} OR destination LIKE ? ESCAPE '\\') ORDER BY name,id LIMIT 30`, search, search)
  const fields = <><input type="hidden" name="revision" value={state.revision} /><input type="hidden" name="q" value={q} /></>
  return page(c, {title:'Recommended Properties',area:'admin',active:'recommended'}, <div class="stack-lg recommended-manager">
    <div><h1>Recommended Properties</h1><p class="muted">Choose up to 6 Live properties for the homepage. Changes save immediately. Hidden or inactive properties are never displayed publicly; removing a selection also clears other unavailable entries.</p></div>
    <section class="card stack"><h2>Selected properties ({selected.length}/6)</h2>
      {selected.length === 0 && <p class="muted">No properties selected. The homepage section is hidden.</p>}
      <ol class="recommended-selected">{selected.map((p,index) => <li><div class="recommended-property-name"><strong>{p.name}</strong><span class="muted small">{p.destination}{p.status !== 'live' ? ' · Unavailable publicly — remove this selection' : ''}</span></div>
        <form method="post" action="/admin/recommended-properties" class="recommended-actions">{fields}<input type="hidden" name="property_id" value={p.id} />
          <button class="btn btn-sm btn-outline" name="action" value="up" disabled={index === 0} aria-label={`Move ${p.name} up`}>↑</button>
          <button class="btn btn-sm btn-outline" name="action" value="down" disabled={index === selected.length-1} aria-label={`Move ${p.name} down`}>↓</button>
          <button class="btn btn-sm btn-outline" name="action" value="remove" aria-label={`Remove ${p.name}`}>Remove</button>
        </form></li>)}</ol>
    </section>
    <section class="card stack"><h2>Add a property</h2>
      <form method="get" action="/admin/recommended-properties" class="recommended-search"><Field label="Search properties or destinations"><input name="q" value={q} maxlength={100} placeholder="Property name or destination" /></Field><button class="btn">Search</button></form>
      <p class="muted small">Showing up to 30 Live properties. Refine your search to find another stay.</p>
      {choices.length === 0 && <p class="muted">No matching Live properties.</p>}
      <ul class="recommended-candidates">{choices.map(p => <li><div class="recommended-property-name"><strong>{p.name}</strong><span class="muted small">{p.destination}</span></div>
        <form method="post" action="/admin/recommended-properties">{fields}<input type="hidden" name="property_id" value={p.id}/><button class="btn btn-sm" name="action" value="add" disabled={state.ids.includes(p.id) || state.ids.length >= 6} aria-label={`Add ${p.name}`}>{state.ids.includes(p.id) ? 'Selected' : 'Add'}</button></form>
      </li>)}</ul>
    </section>
  </div>)
})
admin2Routes.post('/admin/recommended-properties', staffAdminOnly, requirePerm('manage_content'), async c => {
  const f = await form(c), state = await recommendedState(c.env)
  const target = '/admin/recommended-properties' + (f.q ? '?q=' + encodeURIComponent(str(f.q,100)) : '')
  const fail = (err: string) => redirectMsg(c,target,{err})
  if (f.revision !== state.revision) return fail('Selections changed in another session. Review the latest list and try again.')
  if (!/^[1-9]\d*$/.test(String(f.property_id ?? '')) || !Number.isSafeInteger(Number(f.property_id))) return fail('Choose a valid property.')
  const id = Number(f.property_id), next = [...state.ids], index = next.indexOf(id)
  if (f.action === 'add') {
    if (index >= 0) return fail('This property is already selected.')
    if (next.length >= 6) return fail('Select no more than 6 recommended properties.')
    next.push(id)
  } else if (f.action === 'remove' && index >= 0) next.splice(index,1)
  else if ((f.action === 'up' || f.action === 'down') && index >= 0) {
    const other = index + (f.action === 'up' ? -1 : 1)
    if (other < 0 || other >= next.length) return fail('This property cannot move any further.')
    ;[next[index],next[other]] = [next[other],next[index]]
  } else return fail('Invalid recommendation action.')
  if (f.action === 'remove' && next.length) {
    const live = await all<{id:number}>(c.env, `SELECT id FROM properties WHERE status = 'live' AND id IN (${next.map(() => '?').join(',')})`, ...next)
    const keep = new Set(live.map(p => p.id)); next.splice(0,next.length,...next.filter(id => keep.has(id)))
  }
  if (!await saveRecommended(c.env,next,state.revision)) return fail('The list or property visibility changed. Remove unavailable properties and try again.')
  await logActivity(c.env,c.get('user')!.id,'recommendations.updated','content','recommended_property_ids',{ids:next,action:f.action})
  return redirectMsg(c,target,{ok:'Recommended properties saved.'})
})

// ---------- 45. Website content ----------
admin2Routes.get('/admin/content', requirePerm('manage_content'), async (c) => {
  const content = await getContent(c.env)
  const [dests, props, reviews] = await Promise.all([
    all<DestinationPage & { popular: number; sort: number }>(c.env, 'SELECT * FROM destinations ORDER BY sort, name'),
    all<{ id: number; name: string; featured: number; status: string }>(c.env, "SELECT id, name, featured, status FROM properties WHERE status = 'live' ORDER BY name"),
    all<{ id: number; guest_name: string; rating: number; body: string; property_name: string }>(c.env, "SELECT r.id, r.guest_name, r.rating, r.body, p.name AS property_name FROM reviews r JOIN properties p ON p.id = r.property_id WHERE r.status = 'approved' AND r.rating >= 4 ORDER BY r.id DESC LIMIT 30"),
  ])
  return page(c, { title: 'Website content', area: 'admin', active: 'content' }, (
    <div class="stack-lg">
      <h1>Website content</h1>
      <section class="card stack" id="moods">
        <h2>Page moods — the solo traveller</h2>
        <p class="muted small">Each page opens with the same solo traveller in a different mood. They are drawn by default; upload a photo (wide, at least 1600 px, the traveller on the left) to use it instead.</p>
        <div class="mood-admin">
          {(Object.keys(MOODS) as Mood[]).map((m) => (
            <form method="post" action={`/admin/content/mood/${m}`} enctype="multipart/form-data" class="mood-card">
              <div class="mood-thumb">{content.mood_photos[m] ? <img src={mediaUrl(content.mood_photos[m]!, 600)} alt="" /> : raw(sceneSvg(m))}</div>
              <strong class="small">{MOODS[m].label}</strong>
              <input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/avif,.avif" />
              <div class="row wrap-row">
                <button class="btn btn-sm">Upload</button>
                {content.mood_photos[m] && <button class="btn btn-sm btn-outline" name="remove" value="1">Use drawing</button>}
              </div>
            </form>
          ))}
        </div>
      </section>
      <form method="post" action="/admin/content" class="stack">
        <section class="card stack">
          <h2>Home page banner</h2>
          <div class="row wrap-row">
            <Field label="Small line above"><input name="hero_kicker" value={content.hero.kicker ?? ''} placeholder="Explore · Stay · Unwind" /></Field>
            <Field label="Title" class="grow"><input name="hero_title" value={content.hero.title} /></Field>
            <Field label="Handwritten words"><input name="hero_script" value={content.hero.script ?? ''} placeholder="Your Way" /></Field>
          </div>
          <Field label="Subtitle"><input name="hero_subtitle" value={content.hero.subtitle} /></Field>
          <input type="hidden" name="hero_image" value={content.hero.image} />
          <Field label="Offer banners (one per line: Title | text | link)"><textarea name="banners" rows={3}>{content.banners.map((b) => `${b.title} | ${b.text} | ${b.link}`).join('\n')}</textarea></Field>
          <Field label="Why book with us (one per line: icon | title | text)"><textarea name="why_us" rows={4}>{content.why_us.map((w) => `${w.icon} | ${w.title} | ${w.text}`).join('\n')}</textarea></Field>
        </section>
        <section class="card stack">
          <h2>Featured properties</h2>
          <div class="facility-grid">{props.map((p) => <label class="check"><input type="checkbox" name="featured" value={p.id} checked={!!p.featured} /> {p.name}</label>)}</div>
          <h2>Guest reviews on the home page</h2>
          <p class="muted small">Pick 3–4; if none are picked, the latest 4–5★ reviews are shown.</p>
          {reviews.map((r) => <label class="check"><input type="checkbox" name="featured_reviews" value={r.id} checked={content.featured_review_ids.includes(r.id)} /> {r.guest_name} · {r.property_name} · {'★'.repeat(r.rating)} “{r.body.slice(0, 80)}…”</label>)}
        </section>
        <section class="card stack">
          <h2>FAQs</h2>
          <p class="muted small">Format: a line starting with “Q:” then a line starting with “A:”. The chat assistant re-reads these automatically.</p>
          <textarea name="faqs" rows={12}>{content.faqs.map((f) => `Q: ${f.q}\nA: ${f.a}`).join('\n\n')}</textarea>
        </section>
        <section class="card stack">
          <h2>About and policies</h2>
          <Field label="About us"><textarea name="about" rows={5}>{content.about}</textarea></Field>
          <Field label="Cancellation and refund policy"><textarea name="policy_cancellation" rows={6}>{content.policies.cancellation}</textarea></Field>
          <Field label="Privacy policy"><textarea name="policy_privacy" rows={6}>{content.policies.privacy}</textarea></Field>
          <Field label="Terms"><textarea name="policy_terms" rows={6}>{content.policies.terms}</textarea></Field>
        </section>
        <div class="sticky-actions"><button class="btn">Save content</button></div>
      </form>
      <section class="card stack">
        <h2>Popular destinations</h2>
        <p class="muted small">Click <strong>Edit</strong> to change a destination's photo and text, or its Google landing page (/destinations/name).</p>
        <div class="table-wrap"><table class="table dest-table">
          <thead><tr><th></th><th>Destination</th><th>On home page</th><th>Landing page</th><th></th></tr></thead>
          <tbody>
            {dests.map((d) => (
              <tr>
                <td><img class="thumb" src={mediaUrl(d.image, 120)} alt="" /></td>
                <td><strong>{d.name}</strong>{d.blurb && <div class="muted small">{d.blurb}</div>}</td>
                <td>{d.popular ? 'Shown' : <span class="muted">Hidden</span>}</td>
                <td>{d.page_enabled ? <span class="pill pill-live">Live</span> : <span class="pill">Off</span>}</td>
                <td class="right"><a class="btn btn-sm" href={`/admin/destinations/${d.id}`}>Edit</a></td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <form method="post" action="/admin/destinations" class="row"><input name="name" placeholder="New destination" required /><button class="btn btn-sm">Add</button></form>
      </section>
    </div>
  ))
})

admin2Routes.post('/admin/content', requirePerm('manage_content'), async (c) => {
  const f = await form(c)
  const lines = (s: string | undefined) => (s ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
  const faqs: { q: string; a: string }[] = []
  let cur: { q: string; a: string } | null = null
  for (const l of lines(f.faqs)) {
    if (/^Q:/i.test(l)) { if (cur) faqs.push(cur); cur = { q: l.slice(2).trim(), a: '' } }
    else if (/^A:/i.test(l) && cur) cur.a = l.slice(2).trim()
    else if (cur) cur.a += (cur.a ? ' ' : '') + l
  }
  if (cur) faqs.push(cur)
  await saveContent(c.env, 'hero', { title: str(f.hero_title, 120), script: str(f.hero_script, 40), kicker: str(f.hero_kicker, 60), subtitle: str(f.hero_subtitle, 240), image: str(f.hero_image, 500) })
  await saveContent(c.env, 'banners', lines(f.banners).map((l) => { const [title, text, link] = l.split('|').map((x) => x.trim()); return { title, text: text ?? '', link: link || '/offers' } }))
  await saveContent(c.env, 'why_us', lines(f.why_us).map((l) => { const [icon, title, text] = l.split('|').map((x) => x.trim()); return { icon, title, text: text ?? '' } }))
  await saveContent(c.env, 'faqs', faqs.filter((x) => x.q && x.a))
  await saveContent(c.env, 'about', str(f.about, 8000))
  await saveContent(c.env, 'policies', { cancellation: str(f.policy_cancellation, 20000), privacy: str(f.policy_privacy, 20000), terms: str(f.policy_terms, 20000) })
  await saveContent(c.env, 'featured_review_ids', (f.__all.featured_reviews ?? []).map(Number).filter(Boolean).slice(0, 4))
  const featured = (f.__all.featured ?? []).map(Number).filter(Boolean)
  await run(c.env, 'UPDATE properties SET featured = 0')
  for (const id of featured) await run(c.env, 'UPDATE properties SET featured = 1 WHERE id = ?', id)
  // FAQs/policies changed → AI Search re-reads them.
  await enqueue(c.env, { type: 'sync_kb', what: 'content' })
  await logActivity(c.env, c.get('user')!.id, 'content.updated', 'content', null, { faqs: faqs.length, featured })
  return redirectMsg(c, '/admin/content', { ok: 'Saved. The chat assistant will use the new FAQs and policies shortly.' })
})

admin2Routes.post('/admin/destinations', requirePerm('manage_content'), async (c) => {
  const f = await form(c)
  if (str(f.name)) await run(c.env, 'INSERT OR IGNORE INTO destinations (name, slug) VALUES (?, ?)', str(f.name, 60), slugify(f.name))
  await clearDestinationsCache(c.env)
  return c.redirect('/admin/content', 303)
})

admin2Routes.get('/admin/destinations/:id', requirePerm('manage_content'), async (c) => {
  const d = await first<DestinationPage & { popular: number; sort: number }>(c.env, 'SELECT * FROM destinations WHERE id = ?', int(c.req.param('id')))
  if (!d) return c.notFound()
  return page(c, { title: `Destination: ${d.name}`, area: 'admin', active: 'content' }, (
    <form method="post" action={`/admin/destinations/${d.id}`} enctype="multipart/form-data" class="stack-lg dest-edit">
      <p><a href="/admin/content">← Website content</a></p>
      <div class="row-between"><h1>{d.name}</h1><a class="btn btn-outline btn-sm" href={destinationPath(d.slug)} target="_blank">{d.page_enabled ? 'View page' : 'Preview page'} ↗</a></div>
      <section class="card stack">
        <h2>1. Home page tile</h2>
        <div class="grid grid-2">
          <Field label="Name"><input name="name" value={d.name} required maxlength={60} /></Field>
          <Field label="Short line"><input name="blurb" value={d.blurb ?? ''} maxlength={200} placeholder="e.g. Tea hills and misty mornings" /></Field>
          <Field label="Tile photo"><div class="row">{d.image && <img class="thumb" src={mediaUrl(d.image, 120)} alt="" />}<input type="file" name="upload" accept="image/*" /></div><input type="hidden" name="image" value={d.image ?? ''} /></Field>
          <div class="row"><Field label="Order"><input type="number" name="sort" value={d.sort} class="w-sm" /></Field><label class="check"><input type="checkbox" name="popular" value="1" checked={!!d.popular} /> Show on home page</label></div>
        </div>
      </section>
      <section class="card stack">
        <h2>2. Landing page <span class="muted small">{destinationPath(d.slug)}</span></h2>
        <label class="check dest-live"><input type="checkbox" name="page_enabled" value="1" checked={!!d.page_enabled} /> <span><strong>Page is live</strong><br /><span class="muted small">Visible to visitors and Google. Leave off while you prepare it, and use Preview to check.</span></span></label>
        <Field label="Share image (shown when the page is shared on WhatsApp, Facebook or Google; wide, at least 1600 px)"><div class="row">{d.banner && <img class="thumb" src={mediaUrl(d.banner, 240)} alt="" />}<input type="file" name="banner_upload" accept="image/*" /></div><input type="hidden" name="banner" value={d.banner ?? ''} /></Field>
        <div class="grid grid-2">
          <Field label="Heading (H1)"><input name="h1" value={d.h1 ?? ''} maxlength={90} placeholder={`Resorts & Stays in ${d.name}`} /></Field>
          <Field label="Line under the heading"><input name="tagline" value={d.tagline ?? ''} maxlength={160} placeholder="e.g. Find your perfect hill-station getaway" /></Field>
        </div>
        <Field label="Short introduction (above the listings)"><textarea name="intro" rows={3} maxlength={600}>{d.intro ?? ''}</textarea></Field>
      </section>
      <section class="card stack">
        <h2>3. Google search result</h2>
        <Field label="SEO title (50–60 characters)"><input name="seo_title" value={d.seo_title ?? ''} maxlength={70} placeholder={`Resorts & Stays in ${d.name} – handpicked stays`} /></Field>
        <Field label="Meta description (140–160 characters)"><textarea name="seo_description" rows={2} maxlength={170}>{d.seo_description ?? ''}</textarea></Field>
      </section>
      <section class="card stack">
        <h2>4. Travel guide and FAQs</h2>
        <Field label="Travel guide"><textarea name="content" rows={10} maxlength={12000} placeholder={'## Best time to visit\nSeptember to March…\n\n## How to reach\n…'}>{d.content ?? ''}</textarea></Field>
        <p class="muted small">Leave a blank line between paragraphs. Start a line with ## for a sub-heading.</p>
        <Field label="FAQs"><textarea name="faqs" rows={8} placeholder={'Q: How far is Munnar from Kochi?\nA: About 130 km, a 4-hour drive.'}>{faqText(destinationFaqs(d))}</textarea></Field>
        <p class="muted small">Write each question on a line starting Q: and its answer on the next line starting A: (up to 15). Use resort codes or public names only, never real resort names.</p>
      </section>
      <div class="sticky-actions"><button class="btn">Save</button></div>
    </form>
  ))
})

admin2Routes.post('/admin/destinations/:id', requirePerm('manage_content'), async (c) => {
  const body = await c.req.parseBody()
  let image = str(body.image as string, 500) || null
  const up = body.upload
  if (up instanceof File && up.size > 0 && up.size < 10 * 1024 * 1024 && up.type.startsWith('image/')) {
    image = `destinations/${crypto.randomUUID()}.${up.type.split('/')[1]}`
    await c.env.MEDIA.put(image, await up.arrayBuffer(), { httpMetadata: { contentType: up.type } })
  }
  await run(c.env, 'UPDATE destinations SET name = ?, blurb = ?, image = ?, sort = ?, popular = ? WHERE id = ?', str(body.name as string, 60), str(body.blurb as string, 200) || null, image, int(body.sort as string), body.popular ? 1 : 0, int(c.req.param('id')))
  // Landing page fields (only when the form has them, so older forms cannot clear them).
  if ('h1' in body) {
    const text = (k: string, max: number) => str(body[k] as string, max) || null
    let banner = text('banner', 500)
    const bup = body.banner_upload
    if (bup instanceof File && bup.size > 0 && bup.size < 10 * 1024 * 1024 && bup.type.startsWith('image/')) {
      banner = `destinations/${crypto.randomUUID()}.${bup.type.split('/')[1]}`
      await c.env.MEDIA.put(banner, await bup.arrayBuffer(), { httpMetadata: { contentType: bup.type } })
    }
    const content = typeof body.content === 'string' ? body.content.replace(/\r\n/g, '\n').trim().slice(0, 12000) || null : null
    const faqs = parseFaqText(body.faqs as string)
    await run(c.env, `UPDATE destinations SET page_enabled = ?, banner = ?, h1 = ?, tagline = ?, seo_title = ?, seo_description = ?, intro = ?, content = ?, faqs = ?, page_updated_at = datetime('now') WHERE id = ?`,
      body.page_enabled ? 1 : 0, banner, text('h1', 90), text('tagline', 160), text('seo_title', 70), text('seo_description', 170), text('intro', 600), content, JSON.stringify(faqs), int(c.req.param('id')))
    await logActivity(c.env, c.get('user')!.id, 'destination.page_saved', 'destination', int(c.req.param('id')), { enabled: !!body.page_enabled, faqs: faqs.length })
  }
  await clearDestinationsCache(c.env)
  return 'h1' in body ? redirectMsg(c, `/admin/destinations/${int(c.req.param('id'))}`, { ok: 'Saved.' }) : c.redirect('/admin/content', 303)
})

// ---------- 46. Settings ----------
admin2Routes.get('/admin/settings', requirePerm('manage_settings'), async (c) => {
  const s = await getSettings(c.env)
  const since = new Date(Date.now() - 30 * 86400_000).toISOString()
  const usage = await all<{ feature: string; n: number; failed: number; avg_ms: number }>(c.env, 'SELECT feature, COUNT(*) AS n, SUM(ok = 0) AS failed, AVG(ms) AS avg_ms FROM ai_usage WHERE created_at >= ? GROUP BY feature ORDER BY n DESC', since)
  const today = parseInt((await c.env.KV.get(`ai:count:${todayIST()}`)) ?? '0', 10)
  const gkey = await geminiKey(c.env)
  const rkey = await resendKey(c.env)
  const events = Object.keys(s.notifications) as (keyof Settings['notifications'])[]
  const eventLabel: Record<string, string> = { new_enquiry: 'New enquiry', booking: 'New booking', quote_accepted: 'Quote accepted by guest', refund_request: 'Refund request', low_review: 'Low-rated review', daily_summary: 'Daily summary', rate_expiry: 'Season rates ending (renew rates)', voucher_request: 'Booking voucher waiting for approval', availability_check: 'Availability check sent to a resort (copy)' }
  return page(c, { title: 'Settings', area: 'admin', active: 'settings' }, (
    <form method="post" action="/admin/settings" class="stack-lg">
      <h1>Settings</h1>
      <section class="card stack" id="meta-pixel">
        <h2>Meta Pixel</h2>
        <label><input type="checkbox" name="meta_enabled" value="1" checked={s.meta_pixel.enabled} /> Enable Meta Pixel on public pages</label>
        <Field label="Pixel ID"><input name="meta_pixel_id" inputmode="numeric" pattern="[0-9]{5,25}" maxlength={25} value={s.meta_pixel.pixel_id} placeholder="Paste your Meta Pixel ID" /></Field>
        <label><input type="checkbox" name="meta_lead" value="1" checked={s.meta_pixel.lead} /> Lead — successful enquiry submission</label>
        <label><input type="checkbox" name="meta_book_now" value="1" checked={s.meta_pixel.book_now} /> BookNow — guest accepts a quote</label>
        <p class="muted small">PageView is automatic when enabled. BookNow is a custom event for booking intent; staff still confirm the booking. After saving, verify events in Meta Events Manager → Test Events.</p>
      </section>
      <section class="card stack">
        <h2>Business</h2>
        <div class="row">
          <Field label="Name"><input name="b_name" value={s.business.name} /></Field>
          <Field label="Legal name (invoices)"><input name="b_legal_name" value={s.business.legal_name} /></Field>
          <Field label="Tagline"><input name="b_tagline" value={s.business.tagline} /></Field>
        </div>
        <div class="row">
          <Field label="Phone"><input name="b_phone" value={s.business.phone} /></Field>
          <Field label="WhatsApp number"><input name="b_whatsapp" value={s.business.whatsapp} /></Field>
          <Field label="Email"><input name="b_email" value={s.business.email} /></Field>
        </div>
        <Field label="Address"><input name="b_address" value={s.business.address} /></Field>
        <div class="row">
          <Field label="GSTIN"><input name="b_gstin" value={s.business.gstin} /></Field>
          <Field label="Invoice prefix"><input name="b_invoice_prefix" value={s.business.invoice_prefix} /></Field>
          <Field label="Instagram URL"><input name="b_instagram" value={s.business.social.instagram ?? ''} /></Field>
          <Field label="Facebook URL"><input name="b_facebook" value={s.business.social.facebook ?? ''} /></Field>
        </div>
        <Field label="GST slabs (one per line: up to ₹ per room-night | rate %; blank limit = above)">
          <textarea name="tax_slabs" rows={3}>{s.tax_slabs.map((t) => `${t.upto ?? ''} | ${t.rate}`).join('\n')}</textarea>
        </Field>
        <div class="row">
          <Field label="Rooms held for an unconfirmed booking (minutes)"><input type="number" name="hold_minutes" value={s.booking.hold_minutes} min="30" max="10080" /></Field>
          <Field label="Quote validity (days)"><input type="number" name="quote_validity_days" value={s.booking.quote_validity_days} min="1" max="60" /></Field>
        </div>
        <label class="check"><input type="checkbox" name="images_transform" value="1" checked={s.images_transform} /> Cloudflare Images resizing is enabled on this zone (serve resized photos)</label>
      </section>

      <section class="card stack" id="package-builder">
        <h2>Package builder</h2>
        <p class="muted small">The public <a href="/plan" target="_blank">Package Builder</a> shows these cab rates as an indicative estimate. Staff still send the final quote.</p>
        <label class="check"><input type="checkbox" name="pb_enabled" value="1" checked={s.package_builder.enabled} /> Show the Package Builder on the website</label>
        <Field label="Cabs (one per line: Name | models | seats | bags | features | ₹ per day | ₹ per km | ₹ driver bata per day)">
          <textarea name="pb_cabs" rows={5}>{cabLines(s.package_builder.cabs)}</textarea>
        </Field>
        <div class="row">
          <Field label="Premium membership fee (₹)" hint="Paid online through PhonePe when PhonePe is set up; otherwise our team collects it."><input type="number" name="pb_fee" min="1" max="10000" value={s.package_builder.premium.fee} /></Field>
          <Field label="Premium member discount (%)" hint="0 hides the Premium Offer. Applied to the indicative package cost and confirmed by staff in the quote."><input type="number" name="pb_discount" min="0" max="50" step="1" value={s.package_builder.premium.discount_pct} /></Field>
        </div>
      </section>

      <section class="card stack">
        <h2>WhatsApp</h2>
        <p>Status: {(await whatsappConfigured(c.env)) ? <span class="ok">Connected</span> : <span class="error">Not connected — messages are logged only</span>} · <a href="/admin/whatsapp">Set up WhatsApp &amp; notifications</a></p>
        <Field label="Owner's WhatsApp (daily summary)"><input name="owner_whatsapp" value={s.owner_whatsapp} /></Field>
        {(Object.keys(s.whatsapp_templates) as (keyof Settings['whatsapp_templates'])[]).filter((k) => !(JOURNEY_KINDS as readonly string[]).includes(k) && k !== 'staff_alert').map((k) => (
          <Field label={`Template: ${k}`} hint="Placeholders: {name} {code} {property} {dates} {date} {amount} {time} {map} {address} {contact} {link} {valid}"><textarea name={`wa_${k}`} rows={2}>{s.whatsapp_templates[k]}</textarea></Field>
        ))}
        <p class="small">Connect WhatsApp, create the Meta templates and edit the automatic guest, resort and staff messages in <a href="/admin/whatsapp">Admin → WhatsApp</a>.</p>
      </section>

      <section class="card stack" id="email">
        <h2>Email (Resend)</h2>
        <div class="row">
          <Field label="From" hint="Must use a domain verified in Resend, e.g. Go Sanchari <hello@gosanchari.com>"><input name="email_from" value={s.email.from} /></Field>
          <Field label="Reply-to"><input name="email_reply_to" value={s.email.reply_to} /></Field>
        </div>
        <p class="small">Status: {rkey ? <span class="ok">Connected ({maskKey(rkey)})</span> : <span class="error">Not connected — emails are logged only</span>}</p>
        <p class="small muted">Create a key at <a href="https://resend.com/api-keys" target="_blank" rel="noopener">resend.com/api-keys</a> and paste it here. It is used for guest emails and for emailing resorts from Resort contacts. The key is stored privately and never shown again in full.</p>
        <div class="row wrap-row">
          <Field label={rkey ? 'Replace Resend API key' : 'Resend API key'}><input type="password" name="resend_key" autocomplete="off" placeholder={rkey ? 'Leave blank to keep the saved key' : 're_…'} /></Field>
        </div>
        {rkey && <label class="check small"><input type="checkbox" name="resend_remove" value="1" /> Remove the saved key</label>}
      </section>

      <section class="card stack">
        <h2>Notifications (WhatsApp alerts to staff)</h2>
        <Table head={['Event', ...STAFF_ROLES.map((r) => ROLE_LABELS[r])]}>
          {events.map((e) => <tr><td>{eventLabel[e]}</td>{STAFF_ROLES.map((r) => <td><input type="checkbox" name={`n_${e}`} value={r} checked={s.notifications[e].includes(r)} /></td>)}</tr>)}
        </Table>
      </section>

      <section class="card stack">
        <h2>AI settings</h2>
        <div class="stats">
          <Stat label="AI calls today" value={`${today} / ${s.ai.daily_limit}`} tone={today > s.ai.daily_limit * 0.8 ? 'warn' : ''} />
          <Stat label="AI calls (30 days)" value={usage.reduce((a, u) => a + u.n, 0)} />
        </div>
        <p class="small">Cost, cache hits and hard rate limits are in the AI Gateway “{c.env.AI_GATEWAY_ID}” dashboard (Cloudflare → AI → AI Gateway).</p>
        <div class="upload-box stack" id="gemini">
          <h3>Google Gemini (recommended for the staff assistant and reading PDF / Word rate sheets)</h3>
          <p class="small muted">Get a key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> and paste it here. The key is stored privately and never shown again in full.</p>
          <p class="small muted">Privacy: files, website text and notes used for AI features (e.g. property quick fill) are sent to Google for reading. Bank details are never copied into the form by AI, but they are still sent if they appear in an uploaded file — remove them from documents first if that matters.</p>
          {gkey ? <p class="small ok">✓ Gemini key saved ({maskKey(gkey)}).</p> : <p class="small">No Gemini key yet — Workers AI is used.</p>}
          <div class="row wrap-row">
            <Field label={gkey ? 'Replace Gemini API key' : 'Gemini API key'}><input type="password" name="gemini_key" autocomplete="off" placeholder={gkey ? 'Leave blank to keep the saved key' : 'AIza…'} /></Field>
            <Field label="Gemini model"><input name="model_gemini" value={s.ai.models.gemini} placeholder={DEFAULT_SETTINGS.ai.models.gemini} /></Field>
            <Field label="Gemini model for “Read carefully”"><input name="model_gemini_pro" value={s.ai.models.gemini_pro} placeholder={DEFAULT_SETTINGS.ai.models.gemini_pro} /></Field>
            <Field label="Use for AI text"><Select name="ai_provider" value={s.ai.provider} options={[['auto', 'Gemini when a key is saved (fallback: Workers AI)'], ['workers', 'Always Workers AI']]} /></Field>
          </div>
          {gkey && <label class="check small"><input type="checkbox" name="gemini_remove" value="1" /> Remove the saved key</label>}
        </div>
        <h3>Features</h3>
        <div class="facility-grid">{(Object.keys(AI_FEATURES) as AiFeature[]).map((k) => <label class="check"><input type="checkbox" name="ai_features" value={k} checked={s.ai.features[k] !== false} /> {AI_FEATURES[k]}</label>)}</div>
        <Field label="Chat assistant welcome message"><textarea name="ai_welcome" rows={2}>{s.ai.assistant_welcome}</textarea></Field>
        <Field label="Tone"><input name="ai_tone" value={s.ai.assistant_tone} /></Field>
        <Field label="Topics always handed to staff (comma separated)"><input name="ai_handoff" value={s.ai.handoff_topics.join(', ')} /></Field>
        <Field label="Daily AI call limit"><input type="number" name="ai_limit" value={s.ai.daily_limit} min="0" /></Field>
        <details>
          <summary>Models</summary>
          {(Object.keys(s.ai.models) as (keyof Settings['ai']['models'])[]).filter((k) => k !== 'gemini' && k !== 'gemini_pro').map((k) => <Field label={k}><input name={`model_${k}`} value={s.ai.models[k]} placeholder={DEFAULT_SETTINGS.ai.models[k]} /></Field>)}
        </details>
        <h3>Usage by feature (30 days)</h3>
        <Table head={['Feature', 'Calls', 'Failed', 'Avg time']}>{usage.map((u) => <tr><td>{AI_FEATURES[u.feature as AiFeature] ?? u.feature}</td><td>{u.n}</td><td>{u.failed}</td><td>{Math.round(u.avg_ms ?? 0)} ms</td></tr>)}</Table>
      </section>
      <div class="sticky-actions"><button class="btn">Save settings</button></div>
    </form>
  ))
})

admin2Routes.post('/admin/settings', requirePerm('manage_settings'), async (c) => {
  const f = await form(c)
  const s = await getSettings(c.env)
  const pixelId = str(f.meta_pixel_id, 100).trim()
  if ((pixelId && !/^\d{5,25}$/.test(pixelId)) || (f.meta_enabled === '1' && !pixelId)) return redirectMsg(c, '/admin/settings#meta-pixel', { err: 'Enter a valid numeric Meta Pixel ID before enabling tracking.' })
  await saveSetting(c.env, 'meta_pixel', { enabled: f.meta_enabled === '1', pixel_id: pixelId, lead: f.meta_lead === '1', book_now: f.meta_book_now === '1' })
  const business: Settings['business'] = {
    ...s.business,
    name: str(f.b_name, 80) || s.business.name, legal_name: str(f.b_legal_name, 120), tagline: str(f.b_tagline, 160), phone: str(f.b_phone, 30),
    whatsapp: str(f.b_whatsapp, 20), email: str(f.b_email, 120), address: str(f.b_address, 300), gstin: str(f.b_gstin, 20), invoice_prefix: str(f.b_invoice_prefix, 10) || 'GSINV',
    social: { ...s.business.social, instagram: str(f.b_instagram, 200) || undefined, facebook: str(f.b_facebook, 200) || undefined },
  }
  const slabs: TaxSlab[] = (f.tax_slabs ?? '').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x.length === 2 && x[1] !== '').map(([upto, rate]) => ({ upto: upto ? parseInt(upto, 10) : null, rate: parseFloat(rate) }))
  const templates = { ...s.whatsapp_templates }
  for (const k of Object.keys(templates) as (keyof typeof templates)[]) if (f[`wa_${k}`] != null) templates[k] = str(f[`wa_${k}`], 1000)
  const notifications = { ...s.notifications }
  for (const k of Object.keys(notifications) as (keyof typeof notifications)[]) notifications[k] = (f.__all[`n_${k}`] ?? []).filter((r): r is Role => (STAFF_ROLES as string[]).includes(r))
  const features = Object.fromEntries((Object.keys(AI_FEATURES) as AiFeature[]).map((k) => [k, (f.__all.ai_features ?? []).includes(k)])) as Record<AiFeature, boolean>
  const models = { ...s.ai.models }
  for (const k of Object.keys(models) as (keyof typeof models)[]) if (str(f[`model_${k}`])) models[k] = str(f[`model_${k}`], 120)
  await saveSetting(c.env, 'business', business)
  if (slabs.length && slabs.every((x) => Number.isFinite(x.rate))) await saveSetting(c.env, 'tax_slabs', slabs)
  await saveSetting(c.env, 'booking', { hold_minutes: Math.max(30, int(f.hold_minutes, 1440)), quote_validity_days: Math.max(1, int(f.quote_validity_days, 3)) })
  await saveSetting(c.env, 'whatsapp_templates', templates)
  await saveSetting(c.env, 'owner_whatsapp', normalizePhone(f.owner_whatsapp) ?? '')
  await saveSetting(c.env, 'email', { from: str(f.email_from, 120), reply_to: str(f.email_reply_to, 120) })
  await saveSetting(c.env, 'notifications', notifications)
  await saveSetting(c.env, 'images_transform', f.images_transform === '1')
  const pbCabs = parseCabLines(f.pb_cabs ?? '')
  await saveSetting(c.env, 'package_builder', { enabled: f.pb_enabled === '1', cabs: pbCabs.length ? pbCabs : s.package_builder.cabs, premium: { fee: Math.min(10000, Math.max(1, int(f.pb_fee, 99))), discount_pct: Math.min(50, Math.max(0, int(f.pb_discount, 0))) } })
  await saveSetting(c.env, 'ai', {
    features, assistant_welcome: str(f.ai_welcome, 500), assistant_tone: str(f.ai_tone, 100),
    handoff_topics: (f.ai_handoff ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
    daily_limit: Math.max(0, int(f.ai_limit, 2000)), models, provider: f.ai_provider === 'workers' ? 'workers' : 'auto',
  })
  let keyMsg = ''
  const newKey = str(f.gemini_key, 200)
  if (f.gemini_remove) {
    await setGeminiKey(c.env, null)
    keyMsg = ' Gemini key removed.'
    await logActivity(c.env, c.get('user')!.id, 'settings.gemini_key_removed', 'settings', null)
  } else if (newKey) {
    const problem = await testGeminiKey(newKey, models.gemini)
    if (problem) return redirectMsg(c, '/admin/settings#gemini', { err: `Other settings saved, but the Gemini key did not work: ${problem.slice(0, 160)}` })
    await setGeminiKey(c.env, newKey)
    keyMsg = ' Gemini key saved and tested ✓.'
    await logActivity(c.env, c.get('user')!.id, 'settings.gemini_key_set', 'settings', null, { key: maskKey(newKey) })
  }
  const newResend = str(f.resend_key, 200).trim()
  if (f.resend_remove) {
    await setResendKey(c.env, null)
    keyMsg += ' Resend key removed.'
    await logActivity(c.env, c.get('user')!.id, 'settings.resend_key_removed', 'settings', null)
  } else if (newResend) {
    const problem = await testResendKey(newResend)
    if (problem) return redirectMsg(c, '/admin/settings#email', { err: `Other settings saved, but the Resend key did not work: ${problem.slice(0, 160)}` })
    await setResendKey(c.env, newResend)
    keyMsg += ' Resend key saved and tested ✓.'
    await logActivity(c.env, c.get('user')!.id, 'settings.resend_key_set', 'settings', null, { key: maskKey(newResend) })
  }
  const off = (Object.keys(features) as AiFeature[]).filter((k) => !features[k])
  await logActivity(c.env, c.get('user')!.id, 'settings.updated', 'settings', null, { aiOff: off, taxSlabs: slabs })
  return redirectMsg(c, '/admin/settings', { ok: `Settings saved.${keyMsg}` })
})

// ---------- 47. Activity log ----------
admin2Routes.get('/admin/activity', requirePerm('view_activity'), async (c) => {
  const showNet = (await permissionsFor(c.env, c.get('user')!.role)).view_net_rates
  const pg = pageNum(c)
  const userId = int(c.req.query('user'))
  const action = str(c.req.query('action'), 40)
  const date = isDate(c.req.query('date')) ? c.req.query('date')! : ''
  const where: string[] = []
  const binds: (string | number)[] = []
  if (userId) { where.push('a.user_id = ?'); binds.push(userId) }
  if (action) { where.push('a.action LIKE ?'); binds.push(`${action}%`) }
  if (date) { where.push('a.created_at >= ? AND a.created_at < ?'); binds.push(new Date(Date.parse(date + 'T00:00:00+05:30')).toISOString(), new Date(Date.parse(date + 'T00:00:00+05:30') + 86400000).toISOString()) }
  if (wantsCsv(c)) return csvDownload(c, 'activity-log', (await all<{ action: string; entity: string; entity_id: string | null; details: string; created_at: string; name: string | null; role: string | null }>(c.env,
    `SELECT a.*, u.name, u.role FROM activity_log a LEFT JOIN users u ON u.id = a.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 20000`, ...binds))
    .map((a) => ({ When: a.created_at, Who: a.name ?? 'System', Role: a.role ?? '', What: a.action, Item: a.entity, 'Item ID': a.entity_id ?? '', Details: showNet ? a.details : a.details.replace(/"(net|net_rate|cost|margin)[a-z_]*":\s*[^,}]+,?/gi, '') })))
  const exportable = await canExport(c)
  const rows = await all<{ id: number; action: string; entity: string; entity_id: string | null; details: string; created_at: string; name: string | null; role: string | null }>(
    c.env,
    `SELECT a.*, u.name, u.role FROM activity_log a LEFT JOIN users u ON u.id = a.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 101 OFFSET ?`,
    ...binds, (pg - 1) * 100,
  )
  const staff = await all<{ id: number; name: string }>(c.env, "SELECT id, name FROM users WHERE role != 'guest' ORDER BY name")
  const important = /price|discount|cancel|refund|delete|permission|settings|merged|block|staff|export/
  const link = (entity: string, id: string | null) => {
    if (!id) return null
    const map: Record<string, string> = { booking: '/staff/bookings/', enquiry: '/staff/enquiries/', quotation: '/staff/quotes/', property: '/admin/properties/', user: '/staff/guests/' }
    return map[entity] ? map[entity] + id : null
  }
  return page(c, { title: 'Activity log', area: 'admin', active: 'activity' }, (
    <div class="stack-lg">
      <div class="row-between wrap-row"><h1>Activity log</h1>{exportable && <ExportButton href={exportHref(c)} />}</div>
      <form method="get" class="row filters-inline wrap-row">
        <Select name="user" value={userId || ''} options={[['', 'Anyone'], ...staff.map((s) => [s.id, s.name] as [number, string])]} />
        <Select name="action" value={action} options={[['', 'Any action'], ['price', 'Price changes'], ['quote.discount', 'Discounts'], ['booking.cancel', 'Cancellations'], ['refund', 'Refunds'], ['photo.deleted', 'Deletions'], ['settings', 'Settings'], ['permissions', 'Permissions'], ['export', 'Exports'], ['login', 'Logins']]} />
        <input type="date" name="date" value={date} />
        <button class="btn btn-sm">Filter</button>
      </form>
      <Table head={['When', 'Who', 'What', 'Item', 'Details']}>
        {rows.slice(0, 100).map((a) => {
          const href = link(a.entity, a.entity_id)
          return (
            <tr class={important.test(a.action) ? 'row-amber' : ''}>
              <td class="nowrap small">{fmtDateTime(a.created_at)}</td>
              <td>{a.name ?? 'System / guest'}{a.role && a.role !== 'guest' ? <span class="muted small"> ({a.role})</span> : null}</td>
              <td><code>{a.action}</code></td>
              <td>{href ? <a href={href}>{a.entity} #{a.entity_id}</a> : `${a.entity}${a.entity_id ? ' #' + a.entity_id : ''}`}</td>
              <td class="small details-cell">{a.details !== '{}' ? (showNet ? a.details : a.details.replace(/"net(_rate)?":\s*-?\d+(\.\d+)?/g, '"net":"hidden"')).slice(0, 300) : ''}</td>
            </tr>
          )
        })}
      </Table>
      <Pager page={pg} hasMore={rows.length > 100} base={`/admin/activity?user=${userId || ''}&action=${action}&date=${date}`} />
    </div>
  ))
})

admin2Routes.post('/admin/content/mood/:mood', requirePerm('manage_content'), async (c) => {
  const mood = c.req.param('mood') as Mood
  if (!(mood in MOODS)) return c.notFound()
  const body = await c.req.parseBody()
  const content = await getContent(c.env)
  const photos = { ...content.mood_photos }
  const up = body.photo
  if (body.remove) delete photos[mood]
  else if (up instanceof File && up.size > 0) {
    if (!/^image\/(jpeg|png|webp|avif)$/.test(up.type) || up.size > 15 * 1024 * 1024) return redirectMsg(c, '/admin/content#moods', { err: 'Please upload a JPG, PNG, WebP or AVIF photo under 15 MB.' })
    const key = `site/moods/${mood}-${crypto.randomUUID()}.${up.type === 'image/jpeg' ? 'jpg' : up.type.split('/')[1]}`
    await c.env.MEDIA.put(key, up.stream(), { httpMetadata: { contentType: up.type } })
    photos[mood] = key
  } else return redirectMsg(c, '/admin/content#moods', { err: 'Choose a photo first.' })
  await saveContent(c.env, 'mood_photos', photos)
  await logActivity(c.env, c.get('user')!.id, 'content.mood_photo', 'content', null, { mood, removed: !!body.remove })
  return redirectMsg(c, '/admin/content#moods', { ok: body.remove ? 'Back to the drawn scene.' : 'Photo saved for this mood.' })
})
