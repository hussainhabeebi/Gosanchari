// Admin → WhatsApp: connect the WhatsApp Cloud API in one form, create the Meta message templates with one click,
// and manage every automatic notification (on/off, text, preview, approval status, test send) on one page.

import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { page } from '../views/layout'
import { Field } from '../views/components'
import { requirePerm } from '../lib/auth'
import { all, logActivity } from '../lib/db'
import { fillTemplate, sendWhatsApp } from '../lib/integrations'
import { JOURNEY_LABELS } from '../lib/journey'
import { getSettings, saveSetting, type JourneyKind, type Settings, type WaTemplateKind } from '../lib/settings'
import { maskKey } from '../lib/gemini'
import { fmtDateTime, normalizePhone, randomToken, str } from '../lib/util'
import {
  approvedTemplate, clearWaConfig, sampleVoucherPdf, connectWebhook, createTemplates, paramValue, refreshTemplateStatus, SAMPLE_VARS, saveWaConfig, templateBody,
  TEMPLATE_KINDS, testWaConfig, diagnoseWa, waConfig, waReady, type WaPhoneInfo,
} from '../lib/whatsapp'
import { form, redirectMsg } from './helpers'

export const whatsappAdminRoutes = new Hono<AppEnv>()
const BASE = '/admin/whatsapp'

const LABELS: Record<WaTemplateKind, string> = {
  ...JOURNEY_LABELS,
  staff_alert: 'Staff & owner alerts (new enquiry, approvals, daily summary, availability copies)',
  otp: 'Login code (OTP) for guests',
}
const WHO: Record<WaTemplateKind, string> = {
  availability_check: 'To the resort', voucher_guest: 'To the guest', checkin_day: 'To the guest', stay_check: 'To the guest', review_request: 'To the guest', staff_alert: 'To your team', otp: 'To the guest',
}
/** Messages that go out on their own and can be switched off. */
const SWITCHABLE: JourneyKind[] = ['voucher_guest', 'checkin_day', 'stay_check', 'review_request']

const statusPill = (status: string | undefined) => {
  const s = status ?? 'NOT CREATED'
  const tone = s === 'APPROVED' ? 'confirmed' : s === 'PENDING' || s === 'IN_APPEAL' ? 'pending' : s === 'NOT CREATED' ? 'draft' : 'cancelled'
  return <span class={`pill pill-${tone}`}>{s.toLowerCase().replace(/_/g, ' ')}</span>
}

whatsappAdminRoutes.get(BASE, requirePerm('manage_settings'), async (c) => {
  const [cfg, s0] = await Promise.all([waConfig(c.env), getSettings(c.env)])
  let phone: WaPhoneInfo | undefined
  let problem: string | undefined
  if (waReady(cfg)) {
    const t = await testWaConfig(cfg)
    phone = t.phone
    problem = t.error
    if (t.ok && cfg.waba_id) await refreshTemplateStatus(c.env)
  }
  const s = waReady(cfg) && cfg.waba_id ? await getSettings(c.env) : s0
  const verify = cfg.verify_token || randomToken(16)
  const webhook = `${c.env.SITE_URL}/webhooks/whatsapp`
  const approved = TEMPLATE_KINDS.filter((k) => approvedTemplate(s, k)).length
  const recent = await all<{ to_phone: string; ref: string | null; template: string | null; status: string; error: string | null; created_at: string; updated_at: string }>(c.env,
    'SELECT to_phone, ref, template, status, error, created_at, updated_at FROM whatsapp_log ORDER BY id DESC LIMIT 40').catch(() => [])
  return page(c, { title: 'WhatsApp', area: 'admin', active: 'whatsapp' }, (
    <div class="stack-lg">
      <h1>WhatsApp</h1>

      <section class="card stack" id="connect">
        <h2>1. Connect WhatsApp Business (Meta Cloud API)</h2>
        {waReady(cfg)
          ? problem
            ? <p class="error">Saved, but Meta refused the connection: {problem}</p>
            : <p class="ok">✓ Connected: <strong>{phone?.verified_name ?? ''}</strong> {phone?.display_phone_number ?? ''}{phone?.quality_rating ? ` · quality ${phone.quality_rating.toLowerCase()}` : ''}{cfg.waba_id ? '' : ' · add the WhatsApp Business Account ID to create templates'}</p>
          : <p class="error">Not connected — messages are only logged, nobody receives them.</p>}
        <details open={!waReady(cfg)}>
          <summary>How to get these details (one time, ~10 minutes)</summary>
          <ol class="small">
            <li>Open <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com/apps</a> → <em>Create app</em> → type <em>Business</em> → add the <strong>WhatsApp</strong> product. Add and verify your business phone number under WhatsApp → API Setup.</li>
            <li>Copy the <strong>Phone number ID</strong> and the <strong>WhatsApp Business Account ID</strong> from WhatsApp → API Setup.</li>
            <li>For a token that does not expire: <a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noopener">Business settings → System users</a> → add an Admin system user → <em>Add assets</em> (your app and the WhatsApp account, full control) → <em>Generate token</em> with <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>.</li>
            <li>Copy the <strong>App secret</strong> from App settings → Basic. With it, the webhook below is connected for you.</li>
            <li>Paste everything here and click <em>Save &amp; connect</em>. Then create the message templates in step 2.</li>
          </ol>
        </details>
        <form method="post" action={`${BASE}/connect`} class="stack">
          <div class="row wrap-row">
            <Field label={cfg.token ? `Access token (saved: ${maskKey(cfg.token)})` : 'Access token *'}><input type="password" name="token" autocomplete="off" placeholder={cfg.token ? 'Leave blank to keep' : 'EAAG…'} required={!cfg.token} /></Field>
            <Field label="Phone number ID *"><input name="phone_number_id" value={cfg.phone_number_id} inputmode="numeric" required /></Field>
            <Field label="WhatsApp Business Account ID" hint="Found automatically when the token allows it."><input name="waba_id" value={cfg.waba_id} inputmode="numeric" /></Field>
          </div>
          <div class="row wrap-row">
            <Field label={cfg.app_secret ? `App secret (saved: ${maskKey(cfg.app_secret)})` : 'App secret'}><input type="password" name="app_secret" autocomplete="off" placeholder={cfg.app_secret ? 'Leave blank to keep' : ''} /></Field>
            <Field label="Webhook verify token" hint="Any random text; already filled in for you."><input name="verify_token" value={verify} maxlength={80} /></Field>
          </div>
          <p class="small">Webhook callback URL (if you set it by hand in the Meta app → WhatsApp → Configuration): <code>{webhook}</code> · verify token as above · subscribe to <code>messages</code> and <code>message_template_status_update</code>.</p>
          <div class="row"><button class="btn">Save &amp; connect</button></div>
        </form>
        {waReady(cfg) && <form method="post" action={`${BASE}/disconnect`}><button class="btn btn-sm btn-outline" data-confirm="Remove the saved WhatsApp credentials?">Remove saved credentials</button></form>}
      </section>

      <section class="card stack" id="templates">
        <div class="row-between">
          <h2>2. Message templates</h2>
          <span class="small muted">{approved} of {TEMPLATE_KINDS.length} approved</span>
        </div>
        <p class="small muted">WhatsApp only delivers a message the business starts (reminders, vouchers, alerts) if it uses a template Meta has approved. One click creates all of them from the texts below; Meta usually approves utility templates within minutes to a few hours. Until a template is approved, the plain text is sent, which only reaches people who messaged you in the last 24 hours. If you change a text, click the button again — a new template is created for the new text.</p>
        <div class="row">
          <form method="post" action={`${BASE}/templates`}><button class="btn" disabled={!waReady(cfg) || !cfg.waba_id}>Create / update all templates in Meta</button></form>
          <form method="post" action={`${BASE}/refresh`}><button class="btn btn-outline" disabled={!waReady(cfg) || !cfg.waba_id}>Refresh approval status</button></form>
          {waReady(cfg) && cfg.waba_id && <a class="btn btn-outline" href={`${BASE}/diagnose`}>Check the WhatsApp account with Meta</a>}
        </div>
      </section>

      <form method="post" action={`${BASE}/messages`} class="stack-lg" id="messages">
        <section class="card stack">
          <h2>3. Notification messages</h2>
          <p class="small muted">Switch each automatic message on or off and edit its words. Use the {'{placeholders}'} shown; they are filled in for every guest. The preview uses sample details.</p>
          {TEMPLATE_KINDS.map((k) => {
            const info = s.wa_templates?.[k]
            const text = k === 'otp' ? s.whatsapp_templates.otp : s.whatsapp_templates[k]
            const placeholders = k === 'otp' ? ['code'] : [...new Set([...(text.match(/\{(\w+)\}/g) ?? []).map((x) => x.slice(1, -1)), ...templateBody(DEFAULT_PLACEHOLDERS[k]).params])]
            return (
              <div class="upload-box stack" id={`msg-${k}`}>
                <div class="row-between">
                  <div><strong>{LABELS[k]}</strong> <span class="muted small">· {WHO[k]}</span></div>
                  <div class="row">
                    {statusPill(info?.status)}
                    {(SWITCHABLE as string[]).includes(k) && <label class="check"><input type="checkbox" name="on" value={k} checked={s.journey_enabled?.[k as JourneyKind] !== false} /> On</label>}
                  </div>
                </div>
                {info?.reason && <p class="small error">Meta: {info.reason}</p>}
                {k === 'otp'
                  ? <p class="small muted">Meta writes the wording of login-code messages itself (“{'{code}'} is your verification code…” with a Copy code button).</p>
                  : <>
                    <Field label="Message" hint={`Placeholders: ${placeholders.map((p) => `{${p}}`).join(' ')}`}><textarea name={`wa_${k}`} rows={k === 'availability_check' ? 8 : 3} maxlength={1000}>{text}</textarea></Field>
                    <div class="small"><span class="muted">Preview:</span><div class="wa-preview">{fillTemplate(text, SAMPLE_VARS)}</div></div>
                  </>}
              </div>
            )
          })}
          <div class="sticky-actions"><button class="btn">Save messages</button></div>
        </section>
      </form>

      <section class="card stack" id="log">
        <h2>Recent messages sent</h2>
        <p class="small muted">What WhatsApp reported for each message the website sent. “Not delivered” shows Meta’s reason (for example a wrong number, a number not on WhatsApp, or a message outside the 24-hour window without an approved template).</p>
        {recent.length === 0 ? <p class="small muted">No messages recorded yet.</p> : (
          <div class="table-wrap"><table class="table small">
            <thead><tr><th>Time</th><th>To</th><th>What</th><th>Status</th></tr></thead>
            <tbody>{recent.map((r) => (
              <tr>
                <td class="nowrap">{fmtDateTime(r.created_at)}</td>
                <td class="nowrap">{r.to_phone}</td>
                <td>{r.ref ?? r.template ?? 'text'}</td>
                <td class={r.status === 'failed' ? 'error' : ''}>{r.status === 'failed' ? 'Not delivered' : r.status}{r.error ? ` – ${r.error}` : ''}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>

      <section class="card stack" id="test">
        <h2>4. Send a test</h2>
        <form method="post" action={`${BASE}/test`} class="row wrap-row">
          <Field label="WhatsApp number"><input name="to" type="tel" required placeholder="+91 9xxxxxxxxx" /></Field>
          <Field label="Message">
            <select name="kind">{TEMPLATE_KINDS.filter((k) => k !== 'otp').map((k) => <option value={k}>{LABELS[k]}</option>)}</select>
          </Field>
          <button class="btn btn-outline">Send test</button>
        </form>
        <p class="small muted">Sends the message with sample details right away (using the approved template when there is one) and shows Meta’s answer.</p>
      </section>
    </div>
  ))
})

/** Built-in texts, so placeholders stay listed even if someone deletes one from the message. */
const DEFAULT_PLACEHOLDERS: Record<WaTemplateKind, string> = {
  availability_check: '{property} {code} {checkin} {checkout} {nights} {adults} {kids} {kids_ages} {rooms} {remarks} {staff}',
  voucher_guest: '{name} {property} {dates} {link}',
  checkin_day: '{name} {property} {time} {map} {contact}',
  stay_check: '{name} {property}',
  review_request: '{name} {property} {link}',
  staff_alert: '{text}',
  otp: '{code}',
}

whatsappAdminRoutes.post(`${BASE}/connect`, requirePerm('manage_settings'), async (c) => {
  const f = await form(c)
  const cur = await waConfig(c.env)
  const next = {
    ...cur,
    token: str(f.token, 1000).trim() || cur.token,
    phone_number_id: str(f.phone_number_id, 40).replace(/\D/g, ''),
    waba_id: str(f.waba_id, 40).replace(/\D/g, ''),
    app_secret: str(f.app_secret, 200).trim() || cur.app_secret,
    verify_token: str(f.verify_token, 80).trim() || cur.verify_token || randomToken(16),
  }
  const t = await testWaConfig(next)
  if (!t.ok) return redirectMsg(c, `${BASE}#connect`, { err: `Meta did not accept these details: ${t.error}` })
  const saved = await saveWaConfig(c.env, { ...next, waba_id: next.waba_id || t.waba_id || '', app_id: t.app_id || cur.app_id })
  await logActivity(c.env, c.get('user')!.id, 'settings.whatsapp_connected', 'settings', null, { phone: t.phone?.display_phone_number, waba: saved.waba_id })
  const notes = await connectWebhook(c.env, saved)
  return redirectMsg(c, `${BASE}#templates`, {
    ok: `Connected to ${t.phone?.verified_name ?? 'WhatsApp'} ${t.phone?.display_phone_number ?? ''}. ${notes.join(' ')}${saved.waba_id ? ' Next: create the templates.' : ''}`,
    ...(saved.waba_id ? {} : { err: 'Enter the WhatsApp Business Account ID to create templates.' }),
  })
})

whatsappAdminRoutes.post(`${BASE}/disconnect`, requirePerm('manage_settings'), async (c) => {
  await clearWaConfig(c.env)
  await logActivity(c.env, c.get('user')!.id, 'settings.whatsapp_removed', 'settings', null)
  return redirectMsg(c, BASE, { ok: 'Saved WhatsApp credentials removed (Worker secrets, if any, still apply).' })
})

whatsappAdminRoutes.post(`${BASE}/templates`, requirePerm('manage_settings'), async (c) => {
  const results = await createTemplates(c.env)
  await logActivity(c.env, c.get('user')!.id, 'settings.whatsapp_templates_created', 'settings', null, { results })
  const failed = results.filter((r) => !r.ok)
  return redirectMsg(c, `${BASE}#templates`, failed.length
    ? { ok: `${results.length - failed.length} template(s) created or already there.`, err: failed.map((r) => `${LABELS[r.kind]}: ${r.message}`).join(' · ').slice(0, 600) }
    : { ok: 'All templates sent to Meta for approval. Status updates here automatically; use “Refresh approval status” to check now.' })
})

/** Read-only: what Meta allows the saved token to do with the saved account, with Meta's full error details. */
whatsappAdminRoutes.get(`${BASE}/diagnose`, requirePerm('manage_settings'), async (c) => {
  const cfg = await waConfig(c.env)
  if (!waReady(cfg) || !cfg.waba_id) return redirectMsg(c, BASE, { err: 'Connect WhatsApp first.' })
  const probes = await diagnoseWa(cfg)
  const s = await getSettings(c.env)
  const lastErrors = TEMPLATE_KINDS.map((k) => s.wa_templates?.[k]).filter((x) => x?.reason).map((x) => `${x!.name}: ${x!.reason} (${x!.created_at ?? ''})`)
  return page(c, { title: 'WhatsApp check', area: 'admin', active: 'whatsapp' }, (
    <div class="stack-lg">
      <h1>WhatsApp account check</h1>
      <p class="small muted">Read-only questions to Meta with the saved access token. Nothing is created or changed. Phone number ID {cfg.phone_number_id} · WhatsApp Business Account ID {cfg.waba_id}.</p>
      <section class="card stack">
        {probes.map((p) => (
          <div class="stack">
            <strong>{p.ok ? '✓' : '✗'} {p.label}</strong>
            <pre class="small" style="white-space:pre-wrap;word-break:break-all">{p.detail}</pre>
          </div>
        ))}
      </section>
      {lastErrors.length > 0 && <section class="card stack"><h2>Last template errors saved</h2>{lastErrors.map((e) => <p class="small">{e}</p>)}</section>}
      <p><a href={BASE}>← Back to WhatsApp</a></p>
    </div>
  ))
})

whatsappAdminRoutes.post(`${BASE}/refresh`, requirePerm('manage_settings'), async (c) => {
  const ok = await refreshTemplateStatus(c.env)
  return redirectMsg(c, `${BASE}#messages`, ok ? { ok: 'Approval status updated.' } : { err: 'Could not read the templates from Meta. Check the connection.' })
})

whatsappAdminRoutes.post(`${BASE}/messages`, requirePerm('manage_settings'), async (c) => {
  const f = await form(c)
  const s = await getSettings(c.env)
  const templates: Settings['whatsapp_templates'] = { ...s.whatsapp_templates }
  const changed: string[] = []
  for (const k of TEMPLATE_KINDS) {
    if (k === 'otp' || f[`wa_${k}`] == null) continue
    const v = str(f[`wa_${k}`], 1000).replace(/\r/g, '').trim()
    if (v && v !== templates[k]) { templates[k] = v; changed.push(k) }
  }
  const on = f.__all.on ?? []
  const enabled = Object.fromEntries(SWITCHABLE.map((k) => [k, on.includes(k)])) as Settings['journey_enabled']
  await saveSetting(c.env, 'whatsapp_templates', templates)
  await saveSetting(c.env, 'journey_enabled', { ...s.journey_enabled, ...enabled })
  await logActivity(c.env, c.get('user')!.id, 'settings.whatsapp_messages', 'settings', null, { changed, enabled })
  const needsTemplate = changed.filter((k) => s.wa_templates?.[k as WaTemplateKind])
  return redirectMsg(c, `${BASE}#messages`, { ok: `Messages saved.${needsTemplate.length ? ' You changed the text of a message that has a template — click “Create / update all templates” so Meta approves the new wording (the old approved one is used until then).' : ''}` })
})

whatsappAdminRoutes.post(`${BASE}/test`, requirePerm('manage_settings'), async (c) => {
  const f = await form(c)
  const to = normalizePhone(f.to)
  const kind = TEMPLATE_KINDS.find((k) => k === f.kind && k !== 'otp')
  if (!to || !kind) return redirectMsg(c, `${BASE}#test`, { err: 'Enter a valid WhatsApp number.' })
  const s = await getSettings(c.env)
  const text = fillTemplate(s.whatsapp_templates[kind], SAMPLE_VARS)
  const t = approvedTemplate(s, kind)
  const doc = kind === 'voucher_guest' && t?.document ? { link: `${c.env.SITE_URL}/whatsapp-sample-voucher.pdf`, filename: 'Booking-Confirmed-SAMPLE.pdf' } : undefined
  const params = t ? (t.params.length ? t.params : templateBody(DEFAULT_PLACEHOLDERS[kind]).params).map((p) => paramValue(SAMPLE_VARS[p])) : []
  const r = await sendWhatsApp(c.env, to, text, t ? { name: t.name, params } : undefined, doc)
  return redirectMsg(c, `${BASE}#test`, r.ok
    ? { ok: `Test sent${t ? ` with template ${t.name}` : ' as plain text (no approved template yet — it only arrives if this number messaged you in the last 24 hours)'}${r.id === 'dry-run' ? ' — WhatsApp is not connected, so it was only logged' : ''}.` }
    : { err: `Meta refused the message: ${r.error}` })
})

// Sample voucher for template tests (no guest data).
whatsappAdminRoutes.get('/whatsapp-sample-voucher.pdf', () =>
  new Response(sampleVoucherPdf(), { headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'public, max-age=3600' } }))
