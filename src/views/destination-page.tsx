// Destination landing page sections around the normal search results (routes/public.tsx searchPage).
import type { FC } from 'hono/jsx'
import type { DestinationFaq, DestinationPage, StayCategory } from '../lib/destination-pages'
import { contentBlocks, destinationPath } from '../lib/destination-pages'
import { faqSchema } from '../lib/property-seo'
import { mediaUrl } from '../lib/integrations'
import type { PublicDestination } from '../lib/public-destinations'
import type { SearchFilters } from '../lib/search'
import type { PropertyCard } from '../lib/types'
import { todayIST } from '../lib/util'
import { jsonScript } from './components'

export interface LandingExtras {
  count: number
  categories: StayCategory[]
  top: PropertyCard[]
  posts: { title: string; slug: string }[]
  others: Pick<DestinationPage, 'name' | 'slug'>[]
  banner: string | null
  faqs: DestinationFaq[]
  whatsapp: string
  packageBuilder: boolean
  transform: boolean
  site: string
}

type Props = { landing: { page: DestinationPage; entry: PublicDestination; preview: boolean }; extra: LandingExtras }

export const LandingTop: FC<Props & { f: SearchFilters }> = ({ landing: { page, entry, preview }, extra, f }) => {
  const path = destinationPath(page.slug)
  const today = todayIST()
  return (
    <>
      <section class={`landing-hero${extra.banner ? '' : ' landing-hero-plain'}`}>
        {extra.banner && <img class="landing-hero-bg" src={mediaUrl(extra.banner, 1600, extra.transform)} alt="" width="1600" height="600" fetchpriority="high" />}
        <div class="wrap landing-hero-in">
          {preview && <p class="landing-preview" role="status">Preview: this page is off and hidden from Google. Switch it on in Admin → Content → Destinations.</p>}
          <h1>{page.h1?.trim() || `Resorts & Stays in ${page.name}`}</h1>
          <p class="landing-tagline">{page.tagline?.trim() || page.blurb?.trim() || `${extra.count} handpicked stays. Compare prices and enquire on WhatsApp.`}</p>
          <form method="get" action="/search" class="landing-search" aria-label={`Search stays in ${page.name}`}>
            <input type="hidden" name="destination" value={entry.label} />
            <label><span>Check-in</span><input type="date" name="checkIn" value={f.checkIn} min={today} /></label>
            <label><span>Check-out</span><input type="date" name="checkOut" value={f.checkOut} min={today} /></label>
            <label><span>Guests</span><input type="number" name="guests" min="1" max="40" value={f.guests ?? ''} placeholder="2" /></label>
            <button class="btn">Find stays</button>
          </form>
        </div>
      </section>
      <div class="wrap landing-top">
        {extra.categories.length > 0 && (
          <nav class="landing-cats" aria-label={`Popular stay types in ${page.name}`}>
            {extra.categories.slice(0, 6).map((cat) => (
              <a class="landing-cat" href={`${path}?${cat.query}`}>
                <img src={mediaUrl(cat.photo, 400, extra.transform)} alt="" loading="lazy" width="400" height="300" />
                <span><strong>{cat.label}</strong><small>{cat.count} stay{cat.count === 1 ? '' : 's'}{cat.note ? ` · ${cat.note}` : ''}</small></span>
              </a>
            ))}
          </nav>
        )}
        {page.intro?.trim() && <p class="landing-intro">{page.intro.trim()}</p>}
      </div>
    </>
  )
}

export const LandingBottom: FC<Props> = ({ landing: { page, preview }, extra }) => {
  const name = page.name
  const blocks = contentBlocks(page.content)
  const wa = `https://wa.me/${extra.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi Go Sanchari, I'm looking for a stay in ${name}.`)}`
  const abs = (p: string) => new URL(p, extra.site).href
  const breadcrumb = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: abs('/') },
      { '@type': 'ListItem', position: 2, name: 'All stays', item: abs('/stays') },
      { '@type': 'ListItem', position: 3, name, item: abs(destinationPath(page.slug)) },
    ],
  }
  return (
    <div class="wrap landing-bottom">
      <section class="landing-cta">
        <div>
          <h2>Need help choosing a stay in {name}?</h2>
          <p>Tell us your dates, group and budget. Our team replies on WhatsApp with the best options.</p>
        </div>
        <div class="landing-cta-actions">
          <a class="btn btn-wa" href={wa} target="_blank" rel="noopener" data-wa="destination_page">WhatsApp us</a>
          <a class="btn btn-outline" href={`/enquiry?destination=${encodeURIComponent(name)}`}>Send an enquiry</a>
        </div>
      </section>
      {blocks.length > 0 && (
        <section class="landing-content">
          <h2>{name} travel guide</h2>
          {blocks.map((b) => (b.h ? <h3>{b.h}</h3> : <p>{b.p}</p>))}
        </section>
      )}
      {extra.faqs.length > 0 && (
        <section class="landing-faqs">
          <h2>{name}: frequently asked questions</h2>
          {extra.faqs.map((q) => <details><summary>{q.q}</summary><p>{q.a}</p></details>)}
        </section>
      )}
      <section class="landing-links">
        {extra.top.length > 0 && (
          <div>
            <h3>Top-rated stays in {name}</h3>
            <ul>{extra.top.map((p) => <li><a href={`/stay/${p.slug}`}>{p.name}</a> <span class="muted small">{p.rating_avg.toFixed(1)}★</span></li>)}</ul>
          </div>
        )}
        <div>
          <h3>Plan your trip</h3>
          <ul>
            {extra.packageBuilder && <li><a href="/plan">Build a {name} holiday package</a></li>}
            <li><a href="/offers">Current offers and deals</a></li>
            <li><a href="/stays">All stays by destination</a></li>
          </ul>
        </div>
        {extra.posts.length > 0 && (
          <div>
            <h3>{name} travel tips</h3>
            <ul>{extra.posts.map((p) => <li><a href={`/blog/${p.slug}`}>{p.title}</a></li>)}</ul>
          </div>
        )}
        {extra.others.length > 0 && (
          <div>
            <h3>More destinations</h3>
            <ul>{extra.others.map((d) => <li><a href={destinationPath(d.slug)}>Stays in {d.name}</a></li>)}</ul>
          </div>
        )}
      </section>
      {!preview && jsonScript('ld-breadcrumb', breadcrumb, 'application/ld+json')}
      {!preview && extra.faqs.length > 0 && jsonScript('ld-faq', faqSchema(extra.faqs), 'application/ld+json')}
    </div>
  )
}
