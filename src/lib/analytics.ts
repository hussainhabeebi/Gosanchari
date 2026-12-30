/** Fail closed until the policy and GA4 account configuration have been reviewed. */
export const GA4_ID = 'G-GKM3ZDK7XT'
export const GA4_READINESS = `privacy-approved-enhanced-measurement-off:${GA4_ID}`

export function analyticsPage(input: {
  readiness?: string; policy: string; origin: string; path: string
  area: string; authenticated: boolean; noindex?: boolean; embedded?: boolean; status: number
}): string | undefined {
  // The enquiry thank-you page is noindex but is where an enquiry (generate_lead) is counted: it is tracked under a
  // fixed category, never the enquiry number.
  const thanks = /^\/enquiry\/thanks\/[A-Za-z0-9-]{4,40}$/.test(input.path)
  // Filtered search results are noindex for Google Search, but they are still visits: counted as "/search".
  const search = input.path === '/search'
  // Destination pages: filtered views are noindex but still visits, counted under the page's own path.
  const destination = /^\/destinations\/[a-z0-9-]{2,60}$/.test(input.path)
  if (input.readiness !== GA4_READINESS || input.origin !== 'https://gosanchari.com' ||
      input.area !== 'public' || input.authenticated || (input.noindex && !thanks && !search && !destination) || input.embedded || input.status !== 200) return
  if (thanks) return /Google Analytics|GA4/i.test(input.policy) && /consent/i.test(input.policy) && !/policy is being updated/i.test(input.policy) ? '/enquiry/thanks' : undefined
  // This is a sanity check, not legal approval. The readiness flag attests to the manual review.
  if (!/Google Analytics|GA4/i.test(input.policy) || !/consent/i.test(input.policy) ||
      /policy is being updated/i.test(input.policy)) return
  const pages: Record<string, string> = {
    '/': 'Home', '/search': 'Find a stay', '/offers': 'Packages', '/about': 'About',
    '/contact': 'Contact', '/policies/privacy': 'Privacy policy',
    '/policies/terms': 'Terms', '/policies/cancellation': 'Cancellation policy', '/blog': 'Blog', '/plan': 'Package builder',
    '/stays': 'All stays',
  }
  // Use a fixed public page category, never a slug, customer token, title or search input.
  if (/^\/stay\/[a-z0-9-]+$/.test(input.path)) return '/stay/property'
  // Blog posts are public, editor-chosen URLs (no user input), tracked one by one so each post's traffic shows.
  if (/^\/blog\/[a-z0-9-]{1,100}$/.test(input.path)) return input.path
  // Destination pages are editor-made public URLs: each one tracked separately.
  if (destination) return input.path
  return Object.hasOwn(pages, input.path) ? input.path : undefined
}

/** Where an enquiry came from, for GA4 (generate_lead / purchase "lead_source") and the internal blog report. */
export const LEAD_CHANNELS = ['enquiry_form', 'property_page', 'blog', 'package_builder', 'chat', 'quote_link'] as const
export type LeadChannel = (typeof LEAD_CHANNELS)[number]
