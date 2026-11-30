// A tiny PDF writer (text, lines and boxes with the built-in Helvetica fonts) so a Worker can produce a real PDF file
// — e.g. the booking confirmation voucher sent to the guest on WhatsApp — without a headless browser.
// Coordinates passed in are measured from the TOP-left of an A4 page, in points.

const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584]
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584]

export const A4 = { w: 595.28, h: 841.89 }
export type Rgb = [number, number, number]
export const hex = (h: string): Rgb => [0, 2, 4].map((i) => parseInt(h.replace('#', '').slice(i, i + 2), 16) / 255) as Rgb

/** Make text safe for the standard (WinAnsi) fonts: common symbols get plain equivalents, other scripts become '?'. */
export function pdfSafe(s: string): string {
  return String(s ?? '')
    .replace(/₹\s?/g, 'Rs. ')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/→/g, '->')
    .replace(/[★☆]/g, '*')
    .replace(/…/g, '...')
    .replace(/×/g, 'x')
    .replace(/ /g, ' ')
    .replace(/\r/g, '')
    .replace(/[^\n\x20-\x7e\xa0-\xff]/g, '?')
}

function charWidth(code: number, bold: boolean): number {
  if (code >= 32 && code <= 126) return (bold ? W_BOLD : W_REG)[code - 32]
  return 556
}

export function textWidth(s: string, size: number, bold = false): number {
  let w = 0
  for (const ch of pdfSafe(s)) w += charWidth(ch.charCodeAt(0), bold)
  return (w * size) / 1000
}

/** Split text into lines no wider than `max` points (honours line breaks; breaks very long words). */
export function wrapText(s: string, max: number, size: number, bold = false): string[] {
  const out: string[] = []
  for (const para of pdfSafe(s).split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word
      if (textWidth(next, size, bold) <= max) { line = next; continue }
      if (line) out.push(line)
      let w = word
      while (textWidth(w, size, bold) > max) {
        let cut = w.length - 1
        while (cut > 1 && textWidth(w.slice(0, cut), size, bold) > max) cut--
        out.push(w.slice(0, cut))
        w = w.slice(cut)
      }
      line = w
    }
    out.push(line)
  }
  return out
}

const esc = (s: string) => {
  let o = ''
  for (const ch of pdfSafe(s)) {
    const c = ch.charCodeAt(0)
    if (ch === '(' || ch === ')' || ch === '\\') o += '\\' + ch
    else if (c < 32 || c > 126) o += '\\' + c.toString(8).padStart(3, '0')
    else o += ch
  }
  return o
}
const n = (x: number) => (Math.round(x * 100) / 100).toString()

export class PdfDoc {
  private pages: string[][] = []
  private cur: string[] = []
  constructor() { this.addPage() }

  addPage() {
    this.cur = []
    this.pages.push(this.cur)
  }

  text(x: number, top: number, s: string, o: { size?: number; bold?: boolean; color?: Rgb; align?: 'left' | 'right' | 'center' } = {}) {
    const size = o.size ?? 10
    const w = textWidth(s, size, o.bold)
    const left = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x
    const [r, g, b] = o.color ?? [0.08, 0.13, 0.24]
    this.cur.push(`BT ${n(r)} ${n(g)} ${n(b)} rg /${o.bold ? 'F2' : 'F1'} ${n(size)} Tf ${n(left)} ${n(A4.h - top - size)} Td (${esc(s)}) Tj ET`)
  }

  rect(x: number, top: number, w: number, h: number, o: { fill?: Rgb; stroke?: Rgb; width?: number } = {}) {
    const ops: string[] = []
    if (o.fill) ops.push(`${o.fill.map(n).join(' ')} rg`)
    if (o.stroke) ops.push(`${o.stroke.map(n).join(' ')} RG ${n(o.width ?? 0.75)} w`)
    ops.push(`${n(x)} ${n(A4.h - top - h)} ${n(w)} ${n(h)} re ${o.fill && o.stroke ? 'B' : o.fill ? 'f' : 'S'}`)
    this.cur.push(ops.join(' '))
  }

  line(x1: number, top1: number, x2: number, top2: number, color: Rgb = [0.87, 0.9, 0.89], width = 0.75) {
    this.cur.push(`${color.map(n).join(' ')} RG ${n(width)} w ${n(x1)} ${n(A4.h - top1)} m ${n(x2)} ${n(A4.h - top2)} l S`)
  }

  toBytes(meta: { title?: string } = {}): Uint8Array {
    const objs: string[] = []
    const kids: number[] = []
    // 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, 5 info, then page + content pairs.
    objs[1] = '<< /Type /Catalog /Pages 2 0 R >>'
    objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
    objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'
    objs[5] = `<< /Title (${esc(meta.title ?? 'Document')}) /Producer (Go Sanchari) >>`
    let id = 6
    for (const ops of this.pages) {
      const content = ops.join('\n')
      const pageId = id++, contentId = id++
      kids.push(pageId)
      objs[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(A4.w)} ${n(A4.h)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`
      objs[contentId] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
    }
    objs[2] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`
    let out = '%PDF-1.4\n'
    const offsets: number[] = []
    for (let i = 1; i < objs.length; i++) {
      offsets[i] = out.length
      out += `${i} 0 obj\n${objs[i]}\nendobj\n`
    }
    const xref = out.length
    out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`
    for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
    out += `trailer\n<< /Size ${objs.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`
    // Everything above is plain ASCII (non-ASCII text is octal-escaped), so string length == byte length.
    return new TextEncoder().encode(out)
  }
}
