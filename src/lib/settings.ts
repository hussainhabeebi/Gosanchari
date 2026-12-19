// Settings and website content, stored in D1 and cached in KV.

import type { Env } from '../env'
import { DEFAULT_TAX_SLABS, type TaxSlab } from './pricing'
import type { Permissions, Role } from './permissions'
import { parseJson } from './util'
import { DEFAULT_PACKAGE_BUILDER, type PackageBuilderSettings } from './package-builder'

export const AI_FEATURES = {
  smart_search: 'Smart search (sentence → filters)',
  recommended: 'Recommended sort & similar properties (Vectorize)',
  property_qa: 'Property Q&A chat',
  review_summary: 'Daily review summary on property pages',
  enquiry_ai: 'Enquiry auto-tags and staff summary',
  quote_explainer: 'Quote explainer for guests',
  review_check: 'Review check (rude / spam)',
  help_chat: 'Help chat assistant',
  staff_summary: 'Enquiry summary on staff workspace',
  property_matches: 'Top 3 property matches for staff',
  reply_suggest: 'Reply suggestions for staff',
  voice_notes: 'Voice note transcription (Whisper)',
  translate: 'Malayalam ↔ English translate button',
  quote_fill: 'Quote builder "Fill from enquiry" and message draft',
  guest_prefs: 'Guest preference notes from chats',
  followup_drafts: 'Morning follow-up drafts',
  daily_summary: 'Admin daily summary (+ WhatsApp to owner)',
  lost_insights: 'Weekly lost-reason insights',
  ask_ai: 'Ask AI (business questions)',
  review_insights: 'Review problem alerts and reply drafts',
  description_writer: 'Property description writer',
  resort_email: 'Resort email writer (drafts emails to resorts in Resort contacts)',
  property_extract: 'Property quick fill (paste details, AI fills the form)',
  rate_sheet: 'Read B2B rate sheets (PDF / Word) into room and season rates',
  staff_assistant: 'Staff AI assistant (find properties and exact prices for a client)',
  photo_tags: 'Photo tag suggestions',
  seo_suggest: 'SEO title & description suggestions',
  package_ai: 'Package builder "Ask AI" trip tips',
} as const
export type AiFeature = keyof typeof AI_FEATURES

/** Automatic messages to guests and resorts (see src/lib/journey.ts). */
export const JOURNEY_KINDS = ['availability_check', 'voucher_guest', 'checkin_day', 'stay_check', 'review_request'] as const
export type JourneyKind = (typeof JOURNEY_KINDS)[number]
/** Messages that can have an automatically created Meta template. */
export type WaTemplateKind = JourneyKind | 'staff_alert' | 'otp'
export interface WaTemplateInfo {
  name: string
  /** PENDING, APPROVED, REJECTED, PAUSED, DISABLED, or ERROR when Meta refused to create it. */
  status: string
  category?: string
  /** Our {placeholders}, in the order of the template's {{1}}, {{2}}… */
  params: string[]
  /** Template has a Document header (the voucher PDF). */
  document: boolean
  /** Short hash of the text the template was made from, so a changed text gets a new template. */
  hash: string
  reason?: string
  created_at: string
}
export type NotifyEvent = 'new_enquiry' | 'booking' | 'quote_accepted' | 'refund_request' | 'low_review' | 'daily_summary' | 'rate_expiry' | 'voucher_request' | 'availability_check'

export interface Settings {
  business: {
    name: string
    tagline: string
    phone: string
    whatsapp: string
    email: string
    address: string
    gstin: string
    legal_name: string
    invoice_prefix: string
    logo_key: string | null
    social: { instagram?: string; facebook?: string; youtube?: string }
  }
  meta_pixel: { enabled: boolean; pixel_id: string; lead: boolean; book_now: boolean }
  tax_slabs: TaxSlab[]
  booking: {
    hold_minutes: number // how long an unconfirmed (pending) booking keeps its rooms
    quote_validity_days: number
  }
  whatsapp_templates: Record<'confirmation' | 'reminder' | 'quote' | 'followup' | 'otp' | 'checkin' | 'staff_alert' | JourneyKind, string>
  /** Templates created in Meta from Admin → WhatsApp, with their approval status. */
  wa_templates: Partial<Record<WaTemplateKind, WaTemplateInfo>>
  /** On/off switch per automatic guest message (all on by default). */
  journey_enabled: Partial<Record<JourneyKind, boolean>>
  /** Meta-approved WhatsApp template name per automatic message (optional). Needed when the guest/resort has not
   *  messaged us in the last 24 hours; without a name the plain text above is sent. */
  whatsapp_meta_templates: Partial<Record<JourneyKind, string>>
  owner_whatsapp: string
  email: { from: string; reply_to: string }
  notifications: Record<NotifyEvent, Role[]>
  ai: {
    features: Record<AiFeature, boolean>
    assistant_welcome: string
    assistant_tone: string
    handoff_topics: string[]
    daily_limit: number
    models: { small: string; large: string; embed: string; whisper: string; translate: string; vision: string; fallback: string; gemini: string; gemini_pro: string }
    /** 'auto' = Gemini for text when an API key is saved, else Workers AI; 'workers' = always Workers AI. */
    provider: 'auto' | 'workers'
  }
  role_permissions: Partial<Record<Role, Partial<Permissions>>>
  images_transform: boolean
  package_builder: PackageBuilderSettings
}

export const DEFAULT_SETTINGS: Settings = {
  business: {
    name: 'Go Sanchari',
    tagline: 'Travel more, worry less. Handpicked stays across Kerala.',
    phone: '+91 90000 00000',
    whatsapp: '+919000000000',
    email: 'hello@gosanchari.com',
    address: 'Kattappana, Idukki, Kerala, India',
    gstin: '',
    legal_name: 'Go Sanchari',
    invoice_prefix: 'GSINV',
    logo_key: null,
    social: { instagram: 'https://www.instagram.com/gosanchari.official' },
  },
  meta_pixel: { enabled: true, pixel_id: '1373267341618684', lead: true, book_now: true },
  tax_slabs: DEFAULT_TAX_SLABS,
  booking: { hold_minutes: 1440, quote_validity_days: 3 },
  whatsapp_templates: {
    confirmation: 'Hi {name}, your booking {code} at {property} for {dates} is confirmed. Total: {amount}. Our team will share payment details. – Go Sanchari',
    reminder: 'Hi {name}, a reminder that your stay at {property} starts on {date}. Check-in from {time}. Directions: {map}',
    checkin: 'Hi {name}, check-in details for {property}: {address}. Contact: {contact}. Directions: {map}',
    quote: 'Hi {name}, here is your quote from Go Sanchari: {link} (valid till {valid}).',
    followup: 'Hi {name}, just checking if you had a chance to look at the quote for {property}. Happy to help!',
    otp: 'Your Go Sanchari login code is {code}. It expires in 10 minutes.',
    availability_check: 'Hello {property} team, this is Go Sanchari. Please confirm room availability:\n\nRef: {code}\nCheck-in: {checkin}\nCheck-out: {checkout} ({nights} nights)\nAdults: {adults}\nKids: {kids} (age: {kids_ages})\nRooms: {rooms}\nRemarks: {remarks}\n\nPlease reply with availability and rates. Thank you! – {staff}, Go Sanchari',
    staff_alert: 'Go Sanchari team update:\n\n{text}\n\nOpen the portal for details.',
    voucher_guest: 'Hi {name}, your booking at {property} ({dates}) is CONFIRMED. Your booking confirmation voucher (PDF) is attached. View online: {link} – Go Sanchari',
    checkin_day: 'Good morning {name}! Today is your check-in at {property}. Check-in from {time}. Location: {map}. Resort contact: {contact}. Have a wonderful stay! – Go Sanchari',
    stay_check: 'Hi {name}, hope you have settled in well at {property}. Is the room okay and is everything fine with your stay? Just reply here if you need anything – we are happy to help. – Go Sanchari',
    review_request: 'Hi {name}, thank you for staying at {property} with Go Sanchari! We hope everything was good. Could you spare a minute to share your experience? Review link: {link}',
  },
  whatsapp_meta_templates: {},
  wa_templates: {},
  journey_enabled: {},
  owner_whatsapp: '',
  email: { from: 'Go Sanchari <hello@gosanchari.com>', reply_to: 'hello@gosanchari.com' },
  notifications: {
    new_enquiry: ['manager', 'sales'],
    booking: ['admin', 'manager'],
    quote_accepted: ['manager', 'sales'],
    refund_request: ['accounts', 'admin'],
    low_review: ['admin', 'manager'],
    daily_summary: ['admin'],
    rate_expiry: ['admin'],
    voucher_request: ['admin'],
    availability_check: ['admin'],
  },
  ai: {
    features: Object.fromEntries(Object.keys(AI_FEATURES).map((k) => [k, true])) as Record<AiFeature, boolean>,
    assistant_welcome: 'Hi! I am the Go Sanchari assistant. Ask me about stays, bookings or policies. You can talk to a person any time.',
    assistant_tone: 'warm, short and helpful',
    handoff_topics: ['refund', 'complaint', 'legal', 'cancel', 'change booking', 'police', 'injury', 'harassment'],
    daily_limit: 2000,
    models: {
      small: '@cf/meta/llama-3.2-3b-instruct',
      large: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      embed: '@cf/baai/bge-m3',
      whisper: '@cf/openai/whisper-large-v3-turbo',
      translate: '@cf/meta/m2m100-1.2b',
      vision: '@cf/llava-hf/llava-1.5-7b-hf',
      fallback: '@cf/meta/llama-3.1-8b-instruct-fast',
      gemini: 'gemini-2.5-flash',
      /** "Read carefully" in property quick fill: slower, better on messy scanned brochures. */
      gemini_pro: 'gemini-2.5-pro',
    },
    provider: 'auto',
  },
  role_permissions: {},
  images_transform: false,
  package_builder: DEFAULT_PACKAGE_BUILDER,
}

const CACHE_KEY = 'cache:settings:v1'

function deepMerge<T>(base: T, over: unknown): T {
  if (!over || typeof over !== 'object' || Array.isArray(over) || base == null || typeof base !== 'object' || Array.isArray(base)) {
    return (over === undefined ? base : (over as T))
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) out[k] = deepMerge((base as Record<string, unknown>)[k], v)
  return out as T
}

export async function getSettings(env: Env): Promise<Settings> {
  const cached = await env.KV.get(CACHE_KEY, 'json').catch(() => null)
  if (cached) return upgrade(deepMerge(DEFAULT_SETTINGS, cached))
  const rows = await env.DB.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>()
  const stored: Record<string, unknown> = {}
  for (const r of rows.results) stored[r.key] = parseJson(r.value, null)
  await env.KV.put(CACHE_KEY, JSON.stringify(stored), { expirationTtl: 300 }).catch(() => {})
  return upgrade(deepMerge(DEFAULT_SETTINGS, stored))
}

/** Older saved texts: "{kids}{kids_ages}" put two variables side by side, which Meta templates do not allow. */
function upgrade(s: Settings): Settings {
  const t = s.whatsapp_templates.availability_check
  if (t?.includes('{kids}{kids_ages}')) s.whatsapp_templates = { ...s.whatsapp_templates, availability_check: t.replace('{kids}{kids_ages}', '{kids} (age: {kids_ages})') }
  return s
}

export async function saveSetting(env: Env, key: keyof Settings, value: unknown): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  )
    .bind(key, JSON.stringify(value))
    .run()
  await env.KV.delete(CACHE_KEY)
}

// ---- Website content ----

export interface Faq { q: string; a: string }
export interface Banner { title: string; text: string; link: string; image?: string }
export interface Content {
  hero: { title: string; subtitle: string; image: string; script?: string; kicker?: string }
  /** Photo per "mood" hero (replaces the drawn scene), R2 keys or URLs. */
  mood_photos: Partial<Record<string, string>>
  banners: Banner[]
  why_us: { title: string; text: string; icon: string }[]
  faqs: Faq[]
  about: string
  policies: { privacy: string; cancellation: string; terms: string }
  recommended_property_ids: number[]
  featured_review_ids: number[]
}

export const DEFAULT_ABOUT = `More Than a Stay. A Friend for Every Journey.

At *Go Sanchari*, we believe every journey deserves to be special. With over 10 years of experience in the travel industry, we started with one mission: to help people enjoy quality stays at affordable prices, with trust and peace of mind.

We personally check our properties and choose stays with good guest reviews. From families and couples to groups, we help everyone find the right stay for their budget, backed by booking confirmation and *24/7 customer support*.

Our AI-powered website makes travel planning feel like talking to a friend. Share your ideas, ask questions, discuss your budget, and let us help you find a stay that suits your dreams.

Today, we serve destinations like Munnar, Vagamon, Wayanad, Ooty, Kodaikanal, and Alappuzha. Tomorrow, wherever your dreams take you, we want to help you get there.

*Our relationship doesn't end at checkout.* We want to be your family friend, your travel companion, and the helping hand behind your dream journeys.

We don't just want to show you the way. We want to walk beside you, help you discover beautiful places, and make every journey memorable.

Your Dreams. Your Journey. Our Happiness.

*Go Sanchari — Your Travel Friend, Wherever You Go.*`

export const DEFAULT_CONTENT: Content = {
  hero: {
    title: 'Discover Kerala,',
    script: 'Your Way',
    kicker: 'Explore · Stay · Unwind',
    subtitle: 'Handpicked stays, scenic destinations and unforgettable experiences across Kerala.',
    image: '',
  },
  mood_photos: {},
  banners: [],
  why_us: [
    { icon: '✔', title: 'Personally checked stays', text: 'Our team visits every property before it goes live.' },
    { icon: '₹', title: 'Best direct prices', text: 'No hidden fees. GST shown upfront.' },
    { icon: '💬', title: 'Real people on WhatsApp', text: 'Talk to us before, during and after your trip.' },
    { icon: '📝', title: 'Free, no-obligation quotes', text: 'Send an enquiry — no payment needed until you confirm.' },
  ],
  faqs: [],
  about: DEFAULT_ABOUT,
  policies: { privacy: '', cancellation: '', terms: '' },
  recommended_property_ids: [],
  featured_review_ids: [],
}

const CONTENT_CACHE = 'cache:content:v1'

export async function getContent(env: Env): Promise<Content> {
  const cached = await env.KV.get(CONTENT_CACHE, 'json').catch(() => null)
  if (cached) return { ...DEFAULT_CONTENT, ...(cached as Partial<Content>) }
  const rows = await env.DB.prepare('SELECT key, value FROM content').all<{ key: string; value: string }>()
  const stored: Record<string, unknown> = {}
  for (const r of rows.results) stored[r.key] = parseJson(r.value, null)
  await env.KV.put(CONTENT_CACHE, JSON.stringify(stored), { expirationTtl: 300 }).catch(() => {})
  return { ...DEFAULT_CONTENT, ...(stored as Partial<Content>) }
}

export async function saveContent(env: Env, key: keyof Content, value: unknown): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO content (key, value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  )
    .bind(key, JSON.stringify(value))
    .run()
  await env.KV.delete(CONTENT_CACHE)
}
