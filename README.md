# Go Sanchari — web portal

Booking, enquiry and back-office portal for Kerala stays (homestays, villas, resorts, houseboats, cottages).
One Cloudflare Worker serves every page, the API, the queue consumer and the cron jobs.

- **Stack:** Cloudflare Workers + [Hono](https://hono.dev) (server-rendered JSX), D1, KV, R2, Durable Objects, Queues, Cron Triggers,
  Workers AI, Vectorize, AI Search (AutoRAG), AI Gateway, Turnstile.
- **Enquiry-only site:** guests browse stays and send enquiries — there is no online booking or payment.
  Staff send quotes; when a guest accepts, staff confirm the booking and record payments collected offline (UPI, bank transfer, cash).
- **Messaging:** WhatsApp Cloud API. **Email:** Resend.
- **Rule:** AI suggests, people decide. Prices, quotes, bookings, payments, refunds and lead scores are plain code. Every AI feature
  can be switched off in *Admin → Settings*, and the portal keeps working without it.

## Run it locally (no Cloudflare account needed)

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:offline
python3 seed/generate.py && npm run db:seed:offline   # demo data
npm run dev:offline                                    # http://localhost:8787
```

`dev:offline` uses `wrangler.offline.toml`, which leaves out the remote-only bindings (Workers AI, Vectorize, AI Search).
The AI features then fall back to their rule-based paths:
- Smart search uses the built-in sentence parser.
- Property Q&A and the help chat hand over to staff.
- Summaries use plain text.

Use `npm run dev` with `wrangler login` to work against the real AI services.

Without keys, the following integrations run in dry-run mode:

| Missing key | What happens instead |
|---|---|
| WhatsApp | Messages are logged |
| Email | Messages are logged |
| Turnstile | The bot check is skipped |

Phone-OTP login shows the code on screen when WhatsApp isn't configured (development only).

**Demo logins.** Every staff account uses the password `GoSanchari@2026`. Remove these accounts or change their passwords before going live.

| Role | Email |
|---|---|
| Admin | admin@gosanchari.com |
| Manager | manager@gosanchari.com |
| Sales | priya@gosanchari.com, arjun@gosanchari.com |
| Data Entry (stored role `accounts`) | accounts@gosanchari.com |

Guests log in with any phone number (OTP). Demo quote link: `/q/demo-quote-token-1234567890`.

**Resort name privacy (only admins see real names):** so customers can't look a resort up and book it direct, every property has a public name (alias, e.g. *Munnar Resort GS-014*) and a public URL (`/stay/munnar-resort-gs14`). Guests and every staff role except admin see only these: on the website, quotes, search, maps, the AI chat and assistant, WhatsApp and email. Admins set them in *Properties → Edit → Basics → Name privacy*, with a list of extra words to hide (short brand name, website, Instagram handle). Guests see only the area on the map (rounded to about 1 km, drawn as a circle), never the address or the Google Maps link, and photos are served without their EXIF/GPS data. Searching for a real name only finds properties for admins. At the final checkout the guest sees the real name of the resort they are paying for: on the payment page (`/pay/…`, with location and dates), on their own confirmed or paid bookings in *My bookings*, and on its invoice and calendar file. Only that resort is revealed; every other resort on the page stays masked, and non-admin staff still see the alias. The real name, contact and exact location are also on the admin-approved booking voucher. Non-admins can't rename a property. See `src/lib/privacy.ts`.

**Booking confirmation voucher (after the advance payment):** a quotation is not a confirmation. Once the guest's advance is recorded on the booking, staff fill in the kids' ages and any remarks and click *Send voucher for admin approval*. Admins approve it in *Bookings → Voucher approvals*, adding their own remarks, or send it back with a reason. The approved voucher, headed **Booking Confirmed**, appears in the requesting staff member's *Bookings → My vouchers* (and on WhatsApp) with a PDF download. It shows the guest, kids' ages, resort name, contact number and location, dates, room categories, amenities, payments, total, advance paid, the balance payable at check-in, and all remarks. Approved vouchers are frozen snapshots; to change one, send an updated voucher for approval. Only admins can approve by default (*Approve booking confirmation vouchers* in Staff & roles).

**WhatsApp set-up (Admin → WhatsApp):** paste the access token and phone number ID (plus the App secret) and click *Save & connect* — the WhatsApp Business Account is found, the app is subscribed and the webhook is connected for you. *Create / update all templates in Meta* then creates every message template (guest reminders, voucher PDF with a Document header, availability check, staff alerts, login OTP); approval status updates by webhook, daily, or with *Refresh*. Each notification can be switched on/off, edited with a live preview, and test-sent. Credentials are stored privately in KV; the `WHATSAPP_*` Worker secrets (and `WHATSAPP_BUSINESS_ACCOUNT_ID`) still work as a fallback. Staff alerts use the approved staff template so they arrive even outside WhatsApp's 24-hour window.

**Automatic guest & resort messages (WhatsApp):**
- *Check with resort* (`/staff/availability-check`, staff and admins): enter property, check-in / check-out, adults, kids, kids' ages, rooms and remarks, then *Check availability*. The request goes to the resort's contact number on WhatsApp and to its email addresses (Properties → Contact details); the owner's WhatsApp (Settings) and admins get a copy. Record the resort's answer on the same page.
- When an admin approves a booking voucher (*Voucher approvals*) or a quotation confirmation (*Booking Approvals*), the guest gets the **Booking Confirmed** voucher as a PDF on WhatsApp, with a private link to view it online (`/v/<token>`). Staff can resend it from the booking / request page.
- 07:00 IST on the check-in day: a good-morning reminder with check-in time, map and resort contact.
- 19:00 IST on the check-in day: "Is the room okay and is everything fine with your stay?".
- 19:00 IST on the check-out day: thank-you message with the property's **Google review link** (Properties → Location → *Google review link*; falls back to the website review page).
- Each message goes out once (`guest_journey_messages`). Texts are editable in *Admin → Settings → WhatsApp → Automatic guest & resort messages*. WhatsApp only lets a business start a conversation with a Meta-approved template, so create templates in Meta Business Manager and enter their names there (the voucher template needs a *Document* header); without a name, plain text is sent, which only reaches people who messaged you in the last 24 hours.

**B2B partner portal (travel agents, ₹2,000/month):** agents sign up at `/b2b/register` (or an admin adds them in *Customers → B2B partners*) and log in at `/b2b/login` (*Portal Login → Travel Agent Login*). They see properties only while their account is **approved** and **paid up to today**. Payments are collected offline (UPI / bank) and recorded by an admin on the partner's page (*Record subscription payment*), which extends *paid until* by whole months; a renewal before expiry continues from the current end date, and the latest payment can be undone. For each partner the admin chooses the monthly fee, **which properties** they see (all live properties, or ticked ones), **which prices** (none, website, agent/staff or net/B2B rates), whether resort contacts are shown, and can suspend the account or log it out of all devices. Partners have their own login table and cookie, so a partner account can never open staff or guest pages. Admin access needs the *Manage B2B partners* permission (admins only by default).

**Combining room categories in one quote option:** under *Rooms*, click *+ Add another room category* (e.g. 4 Standard Non-AC + 2 Standard AC = 6 rooms). Each category is priced by its own rates and GST slab and the option shows the combined total. Guests are shared across the rooms, and the discount is checked against the combined Staff Rate floor. Converting such a quote makes one booking for the combined price and also reserves the extra categories' rooms (released if the booking is cancelled). To change a combined booking's dates, cancel it and send a new quote.

**Sharing properties with external services (e.g. LeadVyne):** *Admin → API & integrations* (needs *Manage settings*). Two ways to connect:
- **Push:** enter the service's endpoint URL and API token. We POST `{ "source": "gosanchari", "event": "properties.sync", "properties": [...] }` (batches of 20) with `Authorization: Bearer <token>` or `X-API-Key: <token>`. Send all or one property on demand, and optionally every day at 07:00 IST.
- **Pull:** create an API key and give the service `GET /api/v1/properties` (`?page`, `?limit` ≤ 50, `?destination`, `?updated_since`) and `GET /api/v1/properties/<id or slug>`, called with `Authorization: Bearer <key>`. Keys are stored hashed and can be revoked.

Each property includes prices (from-price, per-room base/weekend/extra-guest rates, upcoming season rates), absolute photo URLs (cover, gallery, per room), videos, location (address, lat/lng, map link), rooms, facilities, meal plans, dining, policies, add-ons and the stay page link. Only live properties are shared, and never owner contacts, B2B net/staff rates, commission or internal notes.

**Booking flow:** enquiry → staff quote (WhatsApp link) → guest clicks *Accept* → staff get an alert and a task →
*Convert to booking* (confirms it, blocks the rooms and sends the guest a WhatsApp confirmation) → staff *Record payment* on the booking.

```bash
npm test          # unit tests: pricing, coupons, GST, SQL guard, search parsing, lead score
npm run typecheck
```

Trigger cron jobs locally: `curl "http://localhost:8787/cdn-cgi/handler/scheduled?cron=30+1+*+*+*"` (daily), `cron=30+13+*+*+*` (evening guest messages) or `cron=30+2+*+*+1` (weekly).

## Deploy to Cloudflare

| | Command |
|---|---|
| Build | `npm run build` (type check + tests; Wrangler bundles the Worker itself) |
| Deploy | `npm run deploy` (applies D1 migrations, then `wrangler deploy`) |

For a Cloudflare dashboard Git connection (Workers & Pages → Create → Import a repository), use those same two commands. The root directory is `/`.

**What `npm run deploy` does, in order:** looks up the D1 database `gosanchari` by name (it creates one only when Cloudflare answers "not found"; any other error, such as missing token permissions, stops the deploy), finds the KV namespace, applies pending D1 migrations to the live database, and only then runs `wrangler deploy`. If a migration fails, the new code is not published and the old version keeps running. Migrations are additive, so the old code works with the new columns. The Workers Builds API token needs D1 Edit, Workers KV Storage Edit and Workers Scripts Edit.

**First deploy.** No IDs need editing: the deploy script creates the D1 database if needed and applies migrations. `wrangler deploy` then creates the KV namespace, R2 buckets and queue by name.

1. Change `SITE_URL` in `wrangler.toml` to your address, then commit.
2. Deploy, either:
   - **from the Cloudflare dashboard** (Git-connected): build command `npm run build`, deploy command `npm run deploy`; or
   - **from your computer**: `npm install`, `npx wrangler login`, then `npm run deploy`.
3. Set a session secret: `npx wrangler secret put SESSION_SECRET` (or Worker → Settings → Variables and Secrets).
4. Create your admin login, either:
   - **from Cloudflare:** add a secret `SETUP_CODE` (Worker → Settings → Variables and Secrets), open `https://<site>/setup`, enter the code and your details, then delete the secret. The page only works while no admin exists.
   - **from a terminal:** `npm run admin:create -- you@example.com "Your Name"`.

Demo data is optional: `npm run db:seed:remote`. Don't load it on a live site without changing the demo passwords.

**Optional, turn on when ready** (all have safe fallbacks):
1. **AI Gateway (recommended, optional):** in the dashboard, create a gateway named `gosanchari` (matches `AI_GATEWAY_ID`). If it is missing, AI calls fall back to Workers AI directly. Turn on caching and rate limiting, and set a spend alert.
2. **Vectorize** ("Recommended" sorting and similar properties): run `npm run setup:cloudflare`, then uncomment the `[[vectorize]]` block in `wrangler.toml`.
   **AI Search:** create the instance `gosanchari-kb` with the `gosanchari-kb` R2 bucket as its source, then uncomment the `[[ai_search]]` block.
   Deploys fail if either block is on but its resource doesn't exist.
3. **Turnstile:** set the widget site key in `TURNSTILE_SITE_KEY` (`[vars]`) and the secret with `wrangler secret put TURNSTILE_SECRET`. Until then, forms work without the bot check (rate limits still apply).
4. **WhatsApp:** set the secrets `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_APP_SECRET`. Point the Meta webhook to `https://<site>/webhooks/whatsapp` and create the approved templates (`otp` and the others). Until then, phone login is unavailable (use email login) and messages are only logged.
5. **Email:** set `RESEND_API_KEY`. **Google login:** set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
6. **Images:** enable Image Transformations on the zone, then tick the option in *Admin → Settings*.
7. **Custom domain:** Workers → gosanchari → Settings → Domains & Routes. Update `SITE_URL` to match.

## Adding a property (Admin → Properties → Add property)

The editor is split into sections. Sections 1–10 are filled in first; sections 11–13 open after the first save.

| # | Section | Notes |
|---|---|---|
| 1 | Basics | Name, type (villa, cottage, resort, homestay, houseboat, hotel, treehouse, glamping…), destination, star category, year, "best for" themes, languages, highlights |
| 2 | Location | Complete address, **Google Maps link** (the map pin is filled in from it), pin on map, how to reach, best time to visit |
| 3 | Description | English and Malayalam (AI writer optional), "good to know" notes |
| 4 | Dining | Restaurant, cuisines, menu types, meal timings, meal-plan prices per person, children's meals |
| 5 | Facilities | Pool, parking, Wi-Fi, spa, bonfire, activities… |
| 6 | Policies | Check-in/out, cancellation, pets, children, extra bed, ID, couples, smoking, alcohol, visitors, payment |
| 7 | Contact & direct booking | Owner and property contacts, direct booking link, GSTIN, bank details. **Staff only:** shown in the property finder, never on the website |
| 8 | Nearby | `Name \| type \| km \| travel time`, one per line |
| 9 | SEO | Title and description (AI suggestions optional) |
| 10 | Remarks | Internal notes for staff |
| 11 | Room categories | Inventory (rooms of each type), guests/adults/children, bed, size, view, weekday/weekend/net rates, extra bed, inclusions, **room amenities** (AC, TV, kettle, balcony…) |
| 12 | Photos & videos | Upload into sections: common areas, facade, **each room category**, pool, views, restaurant, activities. Videos are MP4/WebM files up to 90 MB, or YouTube/Vimeo links. **Thumbnail** (wizard Images & Media step): upload one or pick any photo; it becomes the main image on search results, the home page and the resort page (*Automatic* = exterior photo first) |
| 13 | Tariff & seasons | One block per season (Onam, Christmas & New Year, summer…) with dates, minimum nights and a rate for each room category |

## Where each page lives

| # | Page | URL | Code |
|---|---|---|---|
| 1 | Home | `/` | `src/routes/public.tsx` |
| 2 | Search results | `/search` (`?ai=` for the AI line, `?view=map`) | public.tsx |
| 3 | Property details (+ enquiry box with estimated price, Q&A chat, availability, similar) | `/stay/:slug` | public.tsx |
| 4 | Enquiry form | `/enquiry` (`?offer=CODE`) | public.tsx |
| 5–6 | *(No online checkout — removed.)* Invoice and calendar file for confirmed stays | `/invoice/:code`, `/booking/:code/calendar.ics` | booking-docs.ts |
| 7 | Login / sign up / Google / forgot password | `/login`, `/signup`, `/auth/google`, `/forgot` | auth.tsx |
| — | B2B partner portal: login, sign-up, properties, account & subscription | `/b2b…` | b2b.tsx, `src/lib/b2b.ts` |
| — | Admin: B2B partners (approve, access, prices, payments) | `/admin/b2b` | admin-b2b.tsx |
| 8 | Offers | `/offers` | public.tsx |
| 9 | About / Contact / Policies | `/about`, `/contact`, `/policies/:kind` | public.tsx |
| 10–17 | My trips, stays confirmed by the team, enquiries & quotes, saved, review, profile | `/my…` | guest.tsx |
| 14 | Quotation (no login, from WhatsApp): Accept / Ask for changes / Decline | `/q/:token` | public.tsx |
| 18 | Help & live chat | `/help` (WebSocket `/chat/ws` → `ChatRoom` Durable Object) | guest.tsx, `src/do/chat.ts` |
| 19–21, 28–30 | Staff dashboard, inbox, enquiry workspace, guests, follow-ups, profile | `/staff…` | staff.tsx |
| 22–27 | Property finder, quote builder, quotes, bookings, booking detail, availability | `/staff/finder`, `/staff/quotes…`, `/staff/bookings…`, `/staff/calendar` | staff-ops.tsx |
| 31–40 | Admin dashboard, properties, rates, offers, all enquiries/quotes/bookings, payments, guests | `/admin…` | admin.tsx |
| — | Expiring season rates (season / off-season / holiday periods ending in 30 days with no newer rates) | `/admin/rates/expiring` | admin.tsx, `src/lib/rate-expiry.ts` |
| — | Resort contacts: instant search by location and resort name (admin only, `view_property_contacts`) | `/admin/contacts` | admin-contacts.tsx |
| 41–47 | Staff & roles, reports, Ask AI, reviews, website content, settings, activity log | `/admin…` | admin2.tsx |

Background work: `src/jobs/queue.ts` (Queues) and `src/jobs/cron.ts` (daily 07:00 IST, weekly Monday 08:00 IST).
The daily job also sends a WhatsApp **season rate reminder** 30 days and 7 days before a rate period ends, and on its last day (event *Season rates ending* in *Admin → Settings → Notifications*, admins by default).
WhatsApp inbound (text, voice notes, photos): `src/routes/webhooks.ts`.

## AI features and where they run

All AI calls go through `src/lib/ai.ts`. Each call is checked against its on/off switch and the daily limit, routed through AI Gateway, retried on a fallback model, and logged in `ai_usage`.

| Feature | Service | When it runs | Without AI |
|---|---|---|---|
| Smart search (sentence → filters) | Workers AI small model; KV + Gateway cache | AI search line | Rule parser (`parseQueryRules`) |
| Recommended sort, similar, close matches, staff top 3 | bge-m3 embeddings + Vectorize | Embedding on property save (queue); search is a vector query | Rating / destination ordering |
| Property Q&A | AI Search filtered to the property's folder (or its D1 details) | On question; cached per property | Hand-over to staff (creates an enquiry) |
| Help chat (EN / ML) | AI Search over FAQs and policies | Live chat (Durable Object) | Hand-over to staff |
| Enquiry tags, language and summary | Workers AI | Queue, once per enquiry | Rule tags, Malayalam script detection |
| Reply suggestion, summary refresh, translate | Workers AI, m2m100 | On staff click | Buttons say AI is off |
| Voice notes → text | Whisper | Queue, when a voice note arrives | Audio player only |
| Quote "Fill from enquiry", message draft, explainer | Workers AI (prices are always computed by `pricing.ts`) | On click / once on send | Plain facts stored |
| Guest preference notes | Workers AI | Queue, at most hourly per enquiry | Staff notes |
| Review check, reply draft, daily summary, problem alerts | Workers AI | Queue / Cron | Rule checks (links, phones), plain-number summary |
| Follow-up drafts | Workers AI | Cron (daily) + Queue | Template text |
| Description writer (EN + ML), photo tags, SEO | Workers AI (llava for photos) | On click / photo upload | Manual |
| Property quick fill (paste a paragraph or attach PDF / Word → fields, room categories, seasons) | Gemini if a key is saved, else Workers AI | On click; staff review, nothing saved until Save | Fill fields by hand |
| Staff AI assistant (/staff/assistant): client need → matching properties, free rooms, cheapest room mix for groups, exact prices for the dates | Rules + Gemini / Workers AI for wording; prices from the pricing engine | On question | Calculated options without the written summary |
| B2B rate sheet import (PDF / Word → net, staff and guest rates, seasons) | Gemini reads PDFs directly; without it Word is read in the Worker and PDFs via Workers AI toMarkdown | On upload (management only); review screen before saving | Enter rates by hand |

**Gemini:** Admin → Settings → AI → paste a key from aistudio.google.com/apikey (tested on save, stored in KV, never shown again). Or set the Worker secret `GEMINI_API_KEY`. Every text AI call then tries Gemini first and falls back to Workers AI.

**Season types:** each season is *Peak season*, *Off-season* or *Special / holiday*. On overlapping dates special beats season beats off-season. Seasons can carry their own staff and net rates.
**Peak charges per room category:** each Peak Time Charge (Christmas, New Year…) has a common extra charge, and under *Different charge for each room category (optional)* a separate amount can be set for any category (e.g. Standard +₹1,000, Deluxe +₹1,500, Suite +₹3,000). A blank box means that category pays the common charge. Per-category amounts follow the peak's dates and are removed with it.
**Several date ranges, one rate table:** in *Room Rates* (wizard step 3), Season and Off-season each take any number of date ranges (*+ Add another date range*); all of them use the same rates. Each range can be limited to recurring nights (*Applies on*: every Saturday, Fri & Sat…). A recurring-night rate beats an every-night rate of the same type, so "Season, every Saturday" inside an off-season charges Saturdays at the season rate. Rows saved together share `rate_group_key`; recurring nights are in `applicable_weekdays` (migration 0011).
| Ask AI | Workers AI → SQL guard → read-only views | On question; cached 1 hour | Disabled message |

Ask AI safety:
- Only single `SELECT`/`WITH` statements are allowed, over allow-listed tables plus the secret-free views `people` and `quotes` (`migrations/0002_ai_views.sql`).
- No quoted identifiers, write keywords or `sqlite_*` tables.
- Results are wrapped in a row limit, and the page requires the `ask_ai` permission.

## Roles

| Role | Default access |
|---|---|
| Admin | Everything |
| Manager | Everything except staff management and settings; 15% discount limit |
| Sales | Enquiries, quotes and bookings; no net rates; 5% discount limit |
| Data Entry (stored role `accounts`, formerly Accounts) | B2B rates page (view, enter, edit), plus the former Accounts access: payments, refunds, reports |

Admins can change these defaults in *Admin → Staff & roles*, including the three B2B rate permissions (view, enter new, change existing) used by *Properties → B2B rates*. Give every staff member their own login there; never share the admin login. Discounts above a staff member's limit wait for approval in *All quotations*. Cancellations and date changes by staff without the approval permission become requests. Price changes, discounts, cancellations, refunds, deletions, exports, logins and settings changes go to the activity log.
