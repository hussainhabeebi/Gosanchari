// Package builder (/plan): destinations, cab rates, sightseeing spots and the plain-code estimate.
// Prices here are indicative only. The final price always comes from staff in a quotation.

export interface CabOption { key: string; name: string; models: string; seats: number; bags: number; features: string; per_day: number; per_km: number; bata: number }
export interface PremiumSettings { /** Membership fee in rupees. */ fee: number; /** Member discount on the indicative package cost, in %. 0 hides the Premium Offer. */ discount_pct: number }
export interface PackageBuilderSettings { enabled: boolean; cabs: CabOption[]; premium: PremiumSettings }

export const DEFAULT_CABS: CabOption[] = [
  { key: 'sedan', name: 'Sedan', models: 'Etios / Dzire', seats: 4, bags: 2, features: 'AC · Driver bata included', per_day: 2500, per_km: 13, bata: 400 },
  { key: 'suv', name: 'Ertiga / SUV', models: 'Ertiga or similar', seats: 6, bags: 3, features: 'AC', per_day: 3400, per_km: 17, bata: 500 },
  { key: 'crysta', name: 'Innova Crysta', models: 'Innova Crysta', seats: 7, bags: 4, features: 'AC · Premium comfort', per_day: 4500, per_km: 22, bata: 600 },
  { key: 'tempo', name: 'Tempo Traveller', models: '12–17 seater', seats: 17, bags: 10, features: 'AC · Pushback seats', per_day: 5800, per_km: 28, bata: 700 },
]

export const DEFAULT_PACKAGE_BUILDER: PackageBuilderSettings = { enabled: true, cabs: DEFAULT_CABS, premium: { fee: 99, discount_pct: 0 } }

export const premiumActive = (p: PremiumSettings | undefined): p is PremiumSettings => !!p && p.fee > 0 && p.discount_pct > 0 && p.discount_pct < 100

/** Member price: the indicative total less the member discount, rounded down to the nearest ₹100. */
export function memberPrice(total: number, pct: number): number {
  if (total <= 0 || pct <= 0) return total
  return Math.floor((total * (1 - Math.min(pct, 99) / 100)) / 100) * 100
}

/** One cab per line: Name | models | seats | bags | features | ₹ per day | ₹ per km | ₹ driver bata per day */
export function parseCabLines(text: string): CabOption[] {
  const out: CabOption[] = []
  for (const line of text.split('\n')) {
    const p = line.split('|').map((s) => s.trim())
    if (!p[0]) continue
    const n = (i: number) => Math.max(0, Math.round(Number(p[i]) || 0))
    const key = p[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || `cab-${out.length + 1}`
    if (out.some((c) => c.key === key)) continue
    out.push({ key, name: p[0].slice(0, 40), models: (p[1] ?? '').slice(0, 60), seats: Math.max(1, n(2)), bags: n(3), features: (p[4] ?? '').slice(0, 80), per_day: n(5), per_km: n(6), bata: n(7) })
  }
  return out.slice(0, 8)
}
export function cabLines(cabs: CabOption[]): string {
  return cabs.map((c) => [c.name, c.models, c.seats, c.bags, c.features, c.per_day, c.per_km, c.bata].join(' | ')).join('\n')
}

export interface Place { name: string; lat: number; lng: number }

/** Where guests are usually picked up or dropped. */
export const PICKUP_POINTS: Place[] = [
  { name: 'Kochi Airport (COK)', lat: 10.152, lng: 76.4019 },
  { name: 'Kochi / Ernakulam city', lat: 9.9816, lng: 76.2999 },
  { name: 'Aluva Railway Station', lat: 10.1076, lng: 76.3516 },
  { name: 'Kottayam Railway Station', lat: 9.5916, lng: 76.5222 },
  { name: 'Thiruvananthapuram', lat: 8.5241, lng: 76.9366 },
  { name: 'Kozhikode', lat: 11.2588, lng: 75.7804 },
  { name: 'Coimbatore', lat: 11.0168, lng: 76.9558 },
  { name: 'Madurai', lat: 9.9252, lng: 78.1198 },
]

/** Approximate town centres, used for route order and road-distance estimates. */
export const DESTINATION_COORDS: Record<string, [number, number]> = {
  munnar: [10.0889, 77.0595], vagamon: [9.6862, 76.9052], thekkady: [9.6031, 77.1615], kumily: [9.6031, 77.1615],
  alleppey: [9.4981, 76.3388], alappuzha: [9.4981, 76.3388], kumarakom: [9.6175, 76.4301], wayanad: [11.6085, 76.083],
  ooty: [11.4102, 76.695], kodaikanal: [10.2381, 77.4892], varkala: [8.7379, 76.7163], kovalam: [8.4004, 76.9787],
  kochi: [9.9658, 76.2421], 'fort kochi': [9.9658, 76.2421], idukki: [9.8497, 76.9681], kattappana: [9.7500, 77.1167],
  thattekad: [10.1263, 76.6926], athirappilly: [10.2851, 76.5698], marari: [9.6000, 76.3000], poovar: [8.3167, 77.0667],
  kannur: [11.8745, 75.3704], kozhikode: [11.2588, 75.7804], thiruvananthapuram: [8.5241, 76.9366], ponmudi: [8.7598, 77.1167],
  nelliyampathy: [10.5350, 76.6930], peermade: [9.5700, 76.9800], ramakkalmedu: [9.8000, 77.2333], vattavada: [10.1700, 77.2500],
}

export function coordsFor(destination: string): [number, number] | null {
  const k = destination.toLowerCase().split(',')[0].trim()
  return DESTINATION_COORDS[k] ?? null
}

/** Road km between two points: straight-line distance × 1.4 for winding Kerala roads. */
export function roadKm(a: [number, number], b: [number, number]): number {
  const R = 6371, rad = Math.PI / 180
  const dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2
  return Math.round(2 * R * Math.asin(Math.sqrt(h)) * 1.4)
}

export interface Spot { name: string; blurb: string; km: number; sunrise?: boolean }

/** Popular sightseeing near each destination (km from the town centre, approximate). */
export const SPOTS: Record<string, Spot[]> = {
  munnar: [
    { name: 'Eravikulam National Park', blurb: 'Home of the Nilgiri Tahr and misty viewpoints', km: 13 },
    { name: 'Mattupetty Dam', blurb: 'Calm reservoir in the tea estates, with boating', km: 13 },
    { name: 'Echo Point', blurb: 'Lakeside hillside spot known for its echo', km: 15 },
    { name: 'Tea Museum', blurb: "Munnar's tea heritage and a working factory", km: 2 },
    { name: 'Top Station', blurb: 'Viewpoint over the Western Ghats valleys', km: 32, sunrise: true },
    { name: 'Kundala Lake', blurb: 'Pedal boats and cherry trees by a dam lake', km: 20 },
    { name: 'Attukal Waterfalls', blurb: 'Waterfall between rolling hills', km: 9 },
    { name: 'Lakkam Waterfalls', blurb: 'Stream-fed falls on the Marayoor road', km: 25 },
    { name: 'Kolukkumalai Sunrise', blurb: 'Jeep ride to one of the highest tea estates', km: 35, sunrise: true },
  ],
  vagamon: [
    { name: 'Vagamon Pine Forest', blurb: 'Tall pine trees and cool walking trails', km: 4 },
    { name: 'Vagamon Meadows', blurb: 'Rolling green grassland hills', km: 3 },
    { name: 'Thangalpara', blurb: 'Rocky hilltop shrine with wide views', km: 5, sunrise: true },
    { name: 'Kurisumala', blurb: 'Pilgrim hill walk with valley views', km: 6 },
    { name: 'Murugan Hill', blurb: 'Rock-cut temple and sunset views', km: 4 },
    { name: 'Vagamon Lake', blurb: 'Small lake for pedal boating', km: 4 },
    { name: 'Marmala Waterfalls', blurb: 'Waterfall with a short forest walk', km: 25 },
    { name: 'Paragliding point', blurb: 'Tandem paragliding (season and weather permitting)', km: 3 },
  ],
  thekkady: [
    { name: 'Periyar Lake boating', blurb: 'Boat ride in the Periyar Tiger Reserve', km: 4 },
    { name: 'Spice plantation tour', blurb: 'Cardamom, pepper and coffee up close', km: 5 },
    { name: 'Kathakali & Kalaripayattu show', blurb: "Evening shows of Kerala's art forms", km: 2 },
    { name: 'Chellarkovil viewpoint', blurb: 'Waterfall and views over Tamil Nadu plains', km: 15 },
    { name: 'Murikkady', blurb: 'Spice and coffee hill village', km: 6 },
    { name: 'Ramakkalmedu', blurb: 'Windy hilltop with the Kuravan–Kurathi statue', km: 40, sunrise: true },
  ],
  alleppey: [
    { name: 'Houseboat day cruise', blurb: 'Backwater cruise through the canals', km: 3 },
    { name: 'Alappuzha Beach', blurb: 'Old pier and sunsets by the sea', km: 2 },
    { name: 'Marari Beach', blurb: 'Quiet fishing-village beach', km: 14 },
    { name: 'Kuttanad canoe ride', blurb: 'Small boats through narrow paddy-field canals', km: 10, sunrise: true },
    { name: 'Krishnapuram Palace', blurb: 'Kerala-style palace with murals', km: 45 },
  ],
  kumarakom: [
    { name: 'Kumarakom Bird Sanctuary', blurb: 'Migratory birds on Vembanad Lake', km: 2, sunrise: true },
    { name: 'Vembanad Lake cruise', blurb: "Kerala's longest lake by boat", km: 1 },
    { name: 'Bay Island Driftwood Museum', blurb: 'Art made from driftwood', km: 3 },
    { name: 'Aruvikkuzhi Waterfall', blurb: 'Waterfall amid rubber plantations', km: 20 },
  ],
  wayanad: [
    { name: 'Edakkal Caves', blurb: 'Ancient rock carvings, a short climb up', km: 25 },
    { name: 'Banasura Sagar Dam', blurb: "India's largest earthen dam, with speed boats", km: 21 },
    { name: 'Pookode Lake', blurb: 'Freshwater lake ringed by forest', km: 15 },
    { name: 'Chembra Peak', blurb: 'Trek to a heart-shaped lake (permit needed)', km: 14, sunrise: true },
    { name: 'Soochipara Waterfalls', blurb: 'Three-tier falls in the forest', km: 22 },
    { name: 'Kuruva Island', blurb: 'River islands by bamboo raft', km: 45 },
    { name: '900 Kandi', blurb: 'Glass bridge and forest views', km: 18 },
  ],
  ooty: [
    { name: 'Government Botanical Garden', blurb: 'Terraced gardens laid out in 1848', km: 1 },
    { name: 'Ooty Lake', blurb: 'Boating on the town lake', km: 1 },
    { name: 'Doddabetta Peak', blurb: 'Highest point of the Nilgiris', km: 9, sunrise: true },
    { name: 'Rose Garden', blurb: 'Thousands of rose varieties', km: 1 },
    { name: 'Pykara Falls & Lake', blurb: 'Falls and boating on the Mysore road', km: 21 },
    { name: 'Nilgiri Mountain Railway', blurb: 'Toy train ride to Coonoor', km: 1 },
  ],
  kodaikanal: [
    { name: 'Kodai Lake', blurb: 'Star-shaped lake for boating and cycling', km: 1 },
    { name: "Coaker's Walk", blurb: 'Cliffside path above the clouds', km: 1, sunrise: true },
    { name: 'Pillar Rocks', blurb: 'Three granite pillars rising 120 m', km: 7 },
    { name: 'Bryant Park', blurb: 'Botanical park by the lake', km: 1 },
    { name: 'Guna Caves', blurb: 'Deep chasms among pine forests', km: 8 },
  ],
  kochi: [
    { name: 'Fort Kochi & Chinese fishing nets', blurb: 'Colonial streets by the harbour', km: 1 },
    { name: 'Mattancherry Palace', blurb: 'Dutch Palace with Kerala murals', km: 3 },
    { name: 'Jew Town & Paradesi Synagogue', blurb: 'Antique shops and a 1568 synagogue', km: 3 },
    { name: 'Marine Drive', blurb: 'Waterfront walkway at sunset', km: 10 },
    { name: 'Kathakali Centre show', blurb: 'Evening Kathakali performance', km: 1 },
  ],
  varkala: [
    { name: 'Varkala Cliff', blurb: 'Cliff-top cafes over the Arabian Sea', km: 1 },
    { name: 'Papanasam Beach', blurb: 'Sacred beach below the cliffs', km: 1 },
    { name: 'Janardhana Swamy Temple', blurb: '2,000-year-old temple', km: 1 },
    { name: 'Kappil Beach', blurb: 'Where the backwaters meet the sea', km: 9, sunrise: true },
  ],
  kovalam: [
    { name: 'Lighthouse Beach', blurb: 'Climb the lighthouse for coastal views', km: 1 },
    { name: 'Hawa Beach', blurb: 'Calm crescent beach', km: 1 },
    { name: 'Vizhinjam fishing harbour', blurb: 'Fishing harbour and rock-cut cave temple', km: 3, sunrise: true },
    { name: 'Padmanabhaswamy Temple', blurb: 'Famous temple in Thiruvananthapuram', km: 16 },
  ],
  idukki: [
    { name: 'Idukki Arch Dam', blurb: "Asia's first arch dam", km: 5 },
    { name: 'Hill View Park', blurb: 'Viewpoint over the reservoir', km: 4 },
    { name: 'Kalvari Mount', blurb: 'Hilltop views of the Idukki reservoir', km: 15, sunrise: true },
    { name: 'Anchuruli Tunnel', blurb: 'Tunnel mouth by the reservoir', km: 20 },
  ],
}
SPOTS.alappuzha = SPOTS.alleppey
SPOTS.kumily = SPOTS.thekkady
SPOTS['fort kochi'] = SPOTS.kochi
SPOTS.kattappana = [...SPOTS.idukki, { name: 'Ramakkalmedu', blurb: 'Windy hilltop with the Kuravan–Kurathi statue', km: 20, sunrise: true }]

export function spotsFor(destination: string): Spot[] {
  return SPOTS[destination.toLowerCase().split(',')[0].trim()] ?? []
}

/** Share the trip's nights across the destinations: as even as possible, extra nights to the earlier stops. */
export function splitNights(nights: number, count: number): number[] {
  if (count <= 0) return []
  const n = Math.max(0, Math.floor(nights))
  const base = Math.floor(n / count), extra = n % count
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0))
}

export function roomsFor(adults: number): number {
  return Math.max(1, Math.ceil(Math.max(1, adults) / 2))
}

export interface EstimateStay { nights: number; rate: number }
export interface EstimateInput { stays: EstimateStay[]; rooms: number; cab: CabOption | null; cabMode: 'day' | 'km'; days: number; km: number }
export interface Estimate { stay: number; cab: number; total: number }

/** Plain-code indicative estimate: room rate × nights × rooms, plus the cab. */
export function estimatePackage(i: EstimateInput): Estimate {
  const rooms = Math.max(1, Math.floor(i.rooms))
  const stay = i.stays.reduce((s, x) => s + Math.max(0, x.nights) * Math.max(0, x.rate) * rooms, 0)
  let cab = 0
  if (i.cab) cab = i.cabMode === 'km' ? Math.max(0, i.km) * i.cab.per_km + i.cab.bata * Math.max(1, i.days) : i.cab.per_day * Math.max(1, i.days)
  return { stay: Math.round(stay), cab: Math.round(cab), total: Math.round(stay + cab) }
}

/** Total road km for a route through the given points, in order. Unknown points are skipped. */
export function routeKm(points: ([number, number] | null)[]): number {
  const known = points.filter((p): p is [number, number] => !!p)
  let km = 0
  for (let i = 1; i < known.length; i++) km += roadKm(known[i - 1], known[i])
  return km
}

/** Shortest order of the middle stops (pickup and drop stay fixed). Tries every order for up to 7 stops. */
export function bestOrder(start: [number, number] | null, stops: ([number, number] | null)[], end: [number, number] | null): number[] {
  const idx = stops.map((_, i) => i)
  if (stops.length < 2 || stops.length > 7 || stops.some((s) => !s)) return idx
  let best = idx, bestKm = Infinity
  const permute = (arr: number[], k: number) => {
    if (k === arr.length) {
      const km = routeKm([start, ...arr.map((i) => stops[i]), end])
      if (km < bestKm) { bestKm = km; best = [...arr] }
      return
    }
    for (let i = k; i < arr.length; i++) {
      ;[arr[k], arr[i]] = [arr[i], arr[k]]
      permute(arr, k + 1)
      ;[arr[k], arr[i]] = [arr[i], arr[k]]
    }
  }
  permute([...idx], 0)
  return best
}
