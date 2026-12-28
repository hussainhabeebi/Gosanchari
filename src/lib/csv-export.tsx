// Shared "Export CSV" for admin lists: the button links to the same page with ?format=csv, so the download follows the
// filters/tab on screen (all pages, not only the first 50). Needs the "Export data" permission; each export is logged.
import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { permissionsFor } from './auth'
import { logActivity } from './db'
import { toCsv, todayIST } from './util'

export const wantsCsv = (c: Context<AppEnv>) => c.req.query('format') === 'csv'

export async function canExport(c: Context<AppEnv>): Promise<boolean> {
  const u = c.get('user')
  return !!u && (await permissionsFor(c.env, u.role)).export_data
}

/** The current page's URL with its filters, as a CSV download link. */
export function exportHref(c: Context<AppEnv>): string {
  const url = new URL(c.req.url)
  url.searchParams.delete('page')
  url.searchParams.set('format', 'csv')
  return url.pathname + url.search
}

export function ExportButton({ href }: { href: string }) {
  return <a class="btn btn-sm btn-outline" href={href} download>Export CSV</a>
}

/** A CSV file response (UTF-8 with BOM so Excel shows ₹ and Malayalam correctly). */
export async function csvDownload(c: Context<AppEnv>, name: string, rows: Record<string, unknown>[], columns?: string[]): Promise<Response> {
  if (!(await canExport(c))) return c.text('You need the "Export data" permission to download this list.', 403)
  await logActivity(c.env, c.get('user')!.id, `export.${name.replace(/-/g, '_')}`, name, null, { rows: rows.length, filters: Object.fromEntries(new URL(c.req.url).searchParams) })
  return new Response('\ufeff' + toCsv(rows, columns), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}-${todayIST()}.csv"`, 'cache-control': 'private, no-store' } })
}
