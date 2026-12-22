// Rates shown in a property page's room list, read from the same season rates the Room Rates wizard saves.
import { nightlyRate, rateRowOn, staffRateForStay, type RoomRates, type SeasonRate } from './pricing'
import { addDays, fmtShortDate } from './util'

export interface DisplayRate {
  /** Guest (Direct) rate per night; null when no Direct rate is set ("personalised offer"). */
  direct: number | null
  /** true when there is no Direct rate tonight and `direct` is the lowest upcoming rate ("from ₹X"). */
  from: boolean
  /** Internal staff rate for tonight (only for logged-in staff views). */
  staff: number | null
  /** Staff-only note naming the rate row used tonight, so a wrong price can be traced to its date range. */
  source: string
}

const KIND_NAME: Record<string, string> = { season: 'Season', off_season: 'Off season', special: 'Special' }

function sourceNote(room: RoomRates, seasons: SeasonRate[], today: string): string {
  const s = rateRowOn(room, seasons, today)
  if (!s) return "Tonight uses the room's regular rate: no Room Rates date range covers today."
  const kind = KIND_NAME[s.kind ?? 'season'] ?? 'Season'
  const where = s.source === 'wizard' ? 'Room Rates' : 'Rates & availability'
  if (!(s.rate != null && s.rate > 0) && s.pct_adjust != null && s.source !== 'wizard') {
    const scope = s.room_id != null ? 'this room' : s.property_id != null ? 'this property' : 'every property'
    return `Tonight includes "${s.name}" ${s.pct_adjust > 0 ? '+' : ''}${s.pct_adjust}% (${fmtShortDate(s.start_date)} – ${fmtShortDate(s.end_date)}, ${scope}), from Rates & availability.`
  }
  return `Tonight uses the ${kind} rate ${fmtShortDate(s.start_date)} – ${fmtShortDate(s.end_date)}${s.meal_plan ? ` (${s.meal_plan})` : ''}${s.name && !['Season', 'Off season'].includes(s.name) ? ` "${s.name}"` : ''}, from ${where}.`
}

/** Tonight's Direct rate, else the lowest Direct rate in the next two weeks of each upcoming season. */
export function displayRate(room: RoomRates, seasons: SeasonRate[], today: string): DisplayRate {
  const staff = staffRateForStay(room, seasons, today, addDays(today, 1))
  const tonight = nightlyRate(room, seasons, today).rate
  const source = sourceNote(room, seasons, today)
  if (tonight > 0) return { direct: tonight, from: false, staff, source }
  let best = 0
  const upcoming = seasons.filter((s) => (s.room_id == null || s.room_id === room.id) && s.supplement == null && s.end_date >= today)
  for (const s of upcoming.slice(0, 40)) {
    let d = s.start_date > today ? s.start_date : today
    // Two weeks covers weekday/weekend and "every Saturday" style periods.
    for (let i = 0; i < 14 && d <= s.end_date; i++, d = addDays(d, 1)) {
      const r = nightlyRate(room, seasons, d).rate
      if (r > 0 && (!best || r < best)) best = r
    }
  }
  return { direct: best || null, from: best > 0, staff, source }
}
