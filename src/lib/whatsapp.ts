// WhatsApp Cloud API (Meta Graph API) set-up: credentials pasted in Admin → WhatsApp (stored privately in KV, or the
// WHATSAPP_* Worker secrets), connection test, webhook subscription, and automatic creation of the message templates
// Meta requires before a business can message someone first.

import type { Env } from '../env'
import { getSettings, saveSetting, type JourneyKind, type Settings, type WaTemplateInfo, type WaTemplateKind } from './settings'
import { voucherPdf } from './voucher-pdf'

export const GRAPH = 'https://graph.facebook.com/v21.0'
const KV_KEY = 'secret:whatsapp'

export interface WaConfig {
  token: string
  phone_number_id: string
  waba_id: string
  app_secret: string
  verify_token: string
  app_id: string
}

/** Saved credentials (Admin → WhatsApp) win; otherwise the WHATSAPP_* Worker secrets. */
export async function waConfig(env: Env): Promise<WaConfig> {
  const saved = ((await env.KV?.get(KV_KEY, 'json').catch(() => null)) ?? {}) as Partial<WaConfig>
  const pick = (k: keyof WaConfig, fallback?: string) => (saved[k] || fallback || '').trim()
  return {
    token: pick('token', env.WHATSAPP_TOKEN),
    phone_number_id: pick('phone_number_id', env.WHATSAPP_PHONE_NUMBER_ID),
    waba_id: pick('waba_id', env.WHATSAPP_BUSINESS_ACCOUNT_ID),
    app_secret: pick('app_secret', env.WHATSAPP_APP_SECRET),
    verify_token: pick('verify_token', env.WHATSAPP_VERIFY_TOKEN),
    app_id: pick('app_id'),
  }
}

export async function saveWaConfig(env: Env, patch: Partial<WaConfig>): Promise<WaConfig> {
  const saved = ((await env.KV.get(KV_KEY, 'json').catch(() => null)) ?? {}) as Partial<WaConfig>
  const next = { ...saved, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) }
  await env.KV.put(KV_KEY, JSON.stringify(next))
  return waConfig(env)
}

export async function clearWaConfig(env: Env) {
  await env.KV.delete(KV_KEY)
}

export const waReady = (cfg: WaConfig) => !!(cfg.token && cfg.phone_number_id)

type GraphResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: number; subcode?: number; trace?: string }

export async function graph<T = Record<string, unknown>>(path: string, token: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; raw?: BodyInit } = {}): Promise<GraphResult<T>> {
  const r = await fetch(path.startsWith('http') ? path : `${GRAPH}/${path.replace(/^\//, '')}`, {
    method: init.method ?? (init.body || init.raw ? 'POST' : 'GET'),
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    body: init.raw ?? (init.body ? JSON.stringify(init.body) : undefined),
    signal: AbortSignal.timeout(15_000),
  }).catch((e: unknown) => e as Error)
  if (r instanceof Error) return { ok: false, error: r.name === 'TimeoutError' ? 'Meta did not respond in time' : r.message }
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; error_user_msg?: string; error_user_title?: string; code?: number; error_subcode?: number; fbtrace_id?: string } }
  if (!r.ok || j.error) return { ok: false, error: j.error?.error_user_msg || j.error?.message || `HTTP ${r.status}`, code: j.error?.code, subcode: j.error?.error_subcode, trace: j.error?.fbtrace_id }
  return { ok: true, data: j }
}

export interface WaPhoneInfo { display_phone_number?: string; verified_name?: string; quality_rating?: string; name_status?: string }

/** Checks the token and phone number id; also finds the WhatsApp Business Account and app ids when they are missing. */
export async function testWaConfig(cfg: WaConfig): Promise<{ ok: boolean; error?: string; phone?: WaPhoneInfo; waba_id?: string; app_id?: string }> {
  if (!cfg.token || !cfg.phone_number_id) return { ok: false, error: 'Enter the access token and the phone number ID.' }
  const phone = await graph<WaPhoneInfo>(`${cfg.phone_number_id}?fields=display_phone_number,verified_name,quality_rating,name_status`, cfg.token)
  if (!phone.ok) return { ok: false, error: phone.error }
  let waba = cfg.waba_id, app = cfg.app_id
  if (!waba || !app) {
    const dbg = await graph<{ data?: { app_id?: string; granular_scopes?: { scope: string; target_ids?: string[] }[] } }>(`debug_token?input_token=${encodeURIComponent(cfg.token)}`, cfg.token)
    if (dbg.ok) {
      app ||= dbg.data.data?.app_id ?? ''
      waba ||= dbg.data.data?.granular_scopes?.find((s) => s.scope === 'whatsapp_business_management')?.target_ids?.[0] ?? ''
    }
  }
  if (!app) {
    const a = await graph<{ id?: string }>('app', cfg.token)
    if (a.ok) app = a.data.id ?? ''
  }
  return { ok: true, phone: phone.data, waba_id: waba, app_id: app }
}

/** Subscribes the app to the business account and points the webhook at this site (needs app id + app secret). */
export async function connectWebhook(env: Env, cfg: WaConfig): Promise<string[]> {
  const notes: string[] = []
  if (cfg.waba_id) {
    const sub = await graph(`${cfg.waba_id}/subscribed_apps`, cfg.token, { method: 'POST' })
    notes.push(sub.ok ? 'App subscribed to the WhatsApp Business Account ✓' : `Could not subscribe the app: ${sub.error}`)
  }
  if (cfg.app_id && cfg.app_secret && cfg.verify_token) {
    const qs = new URLSearchParams({
      object: 'whatsapp_business_account',
      callback_url: `${env.SITE_URL}/webhooks/whatsapp`,
      verify_token: cfg.verify_token,
      fields: 'messages,message_template_status_update',
      access_token: `${cfg.app_id}|${cfg.app_secret}`,
    })
    const r = await fetch(`${GRAPH}/${cfg.app_id}/subscriptions?${qs}`, { method: 'POST', signal: AbortSignal.timeout(20_000) }).catch((e: unknown) => e as Error)
    const j = r instanceof Error ? { error: { message: r.message } } : ((await r.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string } })
    notes.push('success' in j && j.success ? 'Webhook connected (incoming messages and template approvals) ✓' : `Webhook not connected automatically: ${j.error?.message ?? 'unknown error'} — set it in the Meta app dashboard.`)
  } else {
    notes.push('Add the App secret to connect the webhook automatically, or set it in the Meta app dashboard.')
  }
  return notes
}

// ---------- Templates ----------

export const TEMPLATE_KINDS: WaTemplateKind[] = ['availability_check', 'voucher_guest', 'checkin_day', 'stay_check', 'review_request', 'staff_alert', 'otp']

export const SAMPLE_VARS: Record<string, string> = {
  name: 'Anu Thomas', property: 'Ice Hills Resort', code: 'AV-7K2Q9', checkin: '24 Dec 2026', checkout: '26 Dec 2026', nights: '2', adults: '2', kids: '1',
  kids_ages: '6', rooms: '1 x Deluxe Room', remarks: 'Honeymoon couple', staff: 'Priya', dates: '24 Dec 2026 - 26 Dec 2026', link: 'https://gosanchari.com/v/abc123',
  time: '2:00 PM', map: 'https://maps.app.goo.gl/abc', contact: '+91 94470 11111', date: '24 Dec 2026', text: 'New enquiry from Anu Thomas for Munnar, 24-26 Dec.',
}

/** Meta's rules for a template body: numbered {{1}}… variables, not at the very start or end, never side by side. */
export function templateBody(text: string): { body: string; params: string[]; examples: string[] } {
  const params: string[] = []
  let body = text.replace(/\{(\w+)\}/g, (_, k: string) => {
    let i = params.indexOf(k)
    if (i < 0) { params.push(k); i = params.length - 1 }
    return `{{${i + 1}}}`
  })
  body = body.replace(/\}\}\{\{/g, '}} {{').replace(/\n{3,}/g, '\n\n').trim()
  if (body.startsWith('{{')) body = `Hi ${body}`
  if (/\}\}[\s.!,]*$/.test(body)) body = `${body.replace(/[\s]+$/, '')}\nThank you.`
  return { body: body.slice(0, 1024), params, examples: params.map((p) => SAMPLE_VARS[p] ?? 'Sample') }
}

async function hashText(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].slice(0, 3).map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** A voucher with made-up details, for Meta's template example and test sends. */
export function sampleVoucherPdf(): Uint8Array {
  return voucherPdf({
    booking_code: 'SAMPLE', status: 'Confirmed', guest_name: 'Sample Guest', guest_phone: '+91 90000 00000', adults: 2, children: 0, kids_ages: '', resort_name: 'Sample Resort', resort_phone: '', location: 'Kerala',
    map_url: null, check_in: '2026-12-24', check_out: '2026-12-26', nights: 2, checkin_time: '14:00', checkout_time: '11:00', rooms: 'Deluxe x 1', meal_plan: 'Breakfast', amenities: [], payments: [],
    total: 10000, paid: 5000, balance: 5000, staff_remarks: '', admin_remarks: '',
  }, { code: 'SAMPLE', issued: null })
}

/** Upload a sample voucher PDF so the voucher template can carry a Document header (Meta needs an example file). */
async function sampleDocumentHandle(cfg: WaConfig): Promise<string | null> {
  if (!cfg.app_id) return null
  const pdf = sampleVoucherPdf()
  const start = await graph<{ id?: string }>(`${cfg.app_id}/uploads?file_name=voucher.pdf&file_length=${pdf.length}&file_type=application/pdf`, cfg.token, { method: 'POST' })
  if (!start.ok || !start.data.id) return null
  const up = await graph<{ h?: string }>(start.data.id, cfg.token, { raw: pdf, headers: { Authorization: `OAuth ${cfg.token}`, file_offset: '0' } })
  return up.ok ? up.data.h ?? null : null
}

function templatePayload(kind: WaTemplateKind, name: string, s: Settings, docHandle: string | null) {
  if (kind === 'otp') {
    return {
      name, language: 'en', category: 'AUTHENTICATION',
      components: [
        { type: 'BODY', add_security_recommendation: true },
        { type: 'FOOTER', code_expiration_minutes: 10 },
        { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] },
      ],
    }
  }
  const t = templateBody(s.whatsapp_templates[kind])
  return {
    name, language: 'en', category: 'UTILITY',
    components: [
      ...(docHandle ? [{ type: 'HEADER', format: 'DOCUMENT', example: { header_handle: [docHandle] } }] : []),
      { type: 'BODY', text: t.body, ...(t.params.length ? { example: { body_text: [t.examples] } } : {}) },
    ],
  }
}

/** Create (or re-create after the text changed) the Meta templates for the given messages. */
export async function createTemplates(env: Env, kinds: WaTemplateKind[] = TEMPLATE_KINDS): Promise<{ kind: WaTemplateKind; ok: boolean; message: string }[]> {
  const cfg = await waConfig(env)
  if (!cfg.token || !cfg.waba_id) return kinds.map((kind) => ({ kind, ok: false, message: 'Connect WhatsApp first (access token and WhatsApp Business Account ID).' }))
  const s = await getSettings(env)
  const infos: Partial<Record<WaTemplateKind, WaTemplateInfo>> = { ...s.wa_templates }
  const out: { kind: WaTemplateKind; ok: boolean; message: string }[] = []
  let docHandle: string | null | undefined
  for (const kind of kinds) {
    const source = kind === 'otp' ? 'otp-v1' : s.whatsapp_templates[kind]
    const hash = await hashText(source)
    const cur = infos[kind]
    if (cur && cur.hash === hash && cur.status !== 'REJECTED' && cur.status !== 'ERROR') {
      out.push({ kind, ok: true, message: `Already created (${cur.status.toLowerCase()})` })
      continue
    }
    if (kind === 'voucher_guest' && docHandle === undefined) docHandle = await sampleDocumentHandle(cfg)
    const name = kind === 'otp' ? 'gs_login_otp' : `gs_${kind}_${hash}`
    const payload = templatePayload(kind, name, s, kind === 'voucher_guest' ? docHandle ?? null : null)
    const r = await graph<{ id?: string; status?: string; category?: string }>(`${cfg.waba_id}/message_templates`, cfg.token, { body: payload })
    const params = kind === 'otp' ? ['code'] : templateBody(s.whatsapp_templates[kind]).params
    const document = kind === 'voucher_guest' && !!docHandle
    if (r.ok) {
      infos[kind] = { name, status: (r.data.status ?? 'PENDING').toUpperCase(), category: r.data.category, params, document, hash, created_at: new Date().toISOString() }
      out.push({ kind, ok: true, message: `Created ${name} — ${(r.data.status ?? 'PENDING').toLowerCase()}` })
    } else if (/already exists|2388024|2388023/i.test(r.error) || r.code === 2388024) {
      // Same text already submitted earlier: pick it up and read its status.
      infos[kind] = { name, status: 'PENDING', params, document, hash, created_at: new Date().toISOString() }
      out.push({ kind, ok: true, message: `${name} already exists — status will refresh` })
    } else {
      infos[kind] = { name, status: 'ERROR', params, document, hash, reason: `${r.error.slice(0, 240)}${r.code ? ` (code ${r.code}${r.subcode ? `, subcode ${r.subcode}` : ''}${r.trace ? `, trace ${r.trace}` : ''})` : ''}`, created_at: new Date().toISOString() }
      out.push({ kind, ok: false, message: r.error })
    }
  }
  await saveSetting(env, 'wa_templates', infos)
  await refreshTemplateStatus(env)
  return out
}

/** Read the current approval status of our templates from Meta. */
export async function refreshTemplateStatus(env: Env): Promise<boolean> {
  const cfg = await waConfig(env)
  if (!cfg.token || !cfg.waba_id) return false
  const r = await graph<{ data?: { name: string; status: string; category?: string; rejected_reason?: string }[] }>(`${cfg.waba_id}/message_templates?fields=name,status,category,rejected_reason&limit=250`, cfg.token)
  if (!r.ok) return false
  const s = await getSettings(env)
  const infos = { ...s.wa_templates }
  let changed = false
  for (const [k, info] of Object.entries(infos) as [WaTemplateKind, WaTemplateInfo][]) {
    const m = r.data.data?.find((t) => t.name === info.name)
    if (!m) continue
    const reason = m.rejected_reason && m.rejected_reason !== 'NONE' ? m.rejected_reason : undefined
    if (m.status !== info.status || m.category !== info.category || reason !== info.reason) {
      infos[k] = { ...info, status: m.status, category: m.category, reason }
      changed = true
    }
  }
  if (changed) await saveSetting(env, 'wa_templates', infos)
  return true
}

/** Webhook "message_template_status_update": APPROVED / REJECTED / PAUSED … */
export async function templateStatusUpdate(env: Env, name: string, event: string, reason?: string) {
  const s = await getSettings(env)
  const entry = (Object.entries(s.wa_templates) as [WaTemplateKind, WaTemplateInfo][]).find(([, v]) => v.name === name)
  if (!entry) return
  await saveSetting(env, 'wa_templates', { ...s.wa_templates, [entry[0]]: { ...entry[1], status: event.toUpperCase(), reason: reason && reason !== 'NONE' ? reason : undefined } })
}

/** The approved template to use for a message, if any. Names typed by hand in older settings still work. */
export function approvedTemplate(s: Settings, kind: WaTemplateKind): { name: string; params: string[]; document: boolean } | null {
  const info = s.wa_templates?.[kind]
  if (info && info.status === 'APPROVED') return { name: info.name, params: info.params, document: info.document }
  const manual = kind !== 'staff_alert' && kind !== 'otp' ? s.whatsapp_meta_templates?.[kind as JourneyKind]?.trim() : ''
  return manual ? { name: manual, params: [], document: kind === 'voucher_guest' } : null
}

/** Template parameters must be single-line and not empty. */
export const paramValue = (v: unknown) => String(v ?? '').replace(/[\t\n\r]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 900) || '-'

export interface WaProbe { label: string; ok: boolean; detail: string }

/**
 * Admin diagnostic: read-only GET calls that show what Meta allows this token to do with the saved WhatsApp account,
 * with Meta's full error (code, subcode, type, trace id). Creates and changes nothing. Never returns the token.
 */
export async function diagnoseWa(cfg: WaConfig): Promise<WaProbe[]> {
  const probes: [string, string][] = [
    ['Token: app, type, expiry, permissions', `debug_token?input_token=${encodeURIComponent(cfg.token)}`],
    ['Phone number', `${cfg.phone_number_id}?fields=display_phone_number,verified_name,platform_type,status`],
    ['WhatsApp Business Account: name', `${cfg.waba_id}?fields=id,name`],
    ['WhatsApp Business Account: review, verification, ownership', `${cfg.waba_id}?fields=account_review_status,business_verification_status,ownership_type,message_template_namespace,currency`],
    ['Numbers in this WhatsApp Business Account', `${cfg.waba_id}/phone_numbers?fields=id,display_phone_number,platform_type`],
    ['Read templates', `${cfg.waba_id}/message_templates?fields=name,status&limit=5`],
    ['Apps subscribed to this account', `${cfg.waba_id}/subscribed_apps`],
  ]
  const out: WaProbe[] = []
  for (const [label, path] of probes) {
    try {
      const r = await fetch(`${GRAPH}/${path}`, { headers: { Authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(15_000) })
      let j: any = {}
      try { j = await r.json() } catch { /* not JSON */ }
      if (label.startsWith('Token') && j?.data) {
        const d = j.data
        j = { app_id: d.app_id, application: d.application, type: d.type, is_valid: d.is_valid, expires_at: d.expires_at, scopes: d.scopes, granular_scopes: d.granular_scopes, error: d.error }
      }
      const ok = r.ok && !j?.error
      const detail = JSON.stringify(ok ? j : { http: r.status, ...(j?.error ?? {}) }).split(cfg.token).join('[token]').slice(0, 1200)
      out.push({ label, ok, detail })
    } catch (e) {
      out.push({ label, ok: false, detail: e instanceof Error ? e.name : 'network error' })
    }
  }
  console.log('WhatsApp diagnostic', JSON.stringify(out.map((x) => [x.label, x.ok])))
  return out
}

