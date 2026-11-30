// The "Booking Confirmed" voucher as a real PDF file (built in the Worker), for sending to the guest on WhatsApp.
// Mirrors the printable HTML voucher in vouchers.ts.

import { A4, PdfDoc, hex, textWidth, wrapText, type Rgb } from './pdf'
import type { VoucherData } from './vouchers'
import { fmtDate } from './util'

const NAVY = hex('#14213d'), TEAL = hex('#0f5e57'), OK = hex('#1d7a46'), MUTED = hex('#5d6b69'), SOFT = hex('#e6f2ef'), OKBG = hex('#effaf3'), WHITE: Rgb = [1, 1, 1]
const M = 40 // page margin
const RIGHT = A4.w - M
const BOTTOM = A4.h - 50

const rs = (x: number | null | undefined) => `Rs. ${Math.round(x ?? 0).toLocaleString('en-IN')}`
const time12 = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(t ?? '')
  if (!m) return t ?? ''
  const h = Number(m[1])
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`
}

export function voucherPdf(v: VoucherData, meta: { code: string; issued: string | null; business?: { name?: string; email?: string; phone?: string } }): Uint8Array {
  const doc = new PdfDoc()
  const brand = meta.business?.name || 'Go Sanchari'
  const email = meta.business?.email || 'reservation@gosanchari.com'
  let y = M

  const ensure = (h: number) => {
    if (y + h <= BOTTOM) return
    doc.addPage()
    y = M
  }
  const heading = (t: string) => {
    ensure(28)
    y += 8
    doc.text(M, y, t.toUpperCase(), { size: 10.5, bold: true, color: TEAL })
    y += 16
  }
  /** label / value rows in a column; returns the new top. */
  const rows = (x: number, top: number, width: number, items: [string, string][]) => {
    const labelW = width * 0.42
    for (const [label, value] of items) {
      const lines = wrapText(value || '-', width - labelW - 4, 9.5)
      const h = Math.max(1, lines.length) * 12 + 5
      doc.text(x, top + 2, label, { size: 9, bold: true, color: MUTED })
      lines.forEach((l, i) => doc.text(x + labelW, top + 2 + i * 12, l, { size: 9.5 }))
      top += h
      doc.line(x, top, x + width, top)
    }
    return top
  }

  // Header
  doc.text(M, y, brand, { size: 20, bold: true, color: NAVY })
  doc.text(RIGHT, y + 1, email, { size: 9, color: TEAL, align: 'right' })
  if (meta.business?.phone) doc.text(RIGHT, y + 13, meta.business.phone, { size: 9, color: TEAL, align: 'right' })
  doc.text(RIGHT, y + (meta.business?.phone ? 25 : 13), 'Booking confirmation voucher', { size: 8.5, color: MUTED, align: 'right' })
  y += 38
  doc.line(M, y, RIGHT, y, NAVY, 1.5)
  y += 12

  // Confirmed banner
  doc.rect(M, y, RIGHT - M, 50, { fill: OKBG, stroke: hex('#bfe0cc') })
  doc.rect(M, y, 4, 50, { fill: OK })
  doc.text(M + 14, y + 9, 'BOOKING CONFIRMED', { size: 19, bold: true, color: OK })
  doc.text(M + 14, y + 33, `Voucher ${meta.code} · ${v.quote_code ? 'Quotation reference' : 'Booking'} ${v.booking_code}${meta.issued ? ` · Issued ${fmtDate(meta.issued)}` : ''}`, { size: 8.5, color: MUTED })
  const badge = `Booking Status: ${v.status || 'Confirmed'}`
  const bw = textWidth(badge, 9.5, true) + 22
  doc.rect(RIGHT - bw - 12, y + 15, bw, 20, { fill: OK })
  doc.text(RIGHT - bw / 2 - 12, y + 20.5, badge, { size: 9.5, bold: true, color: WHITE, align: 'center' })
  y += 62

  // Guest | Resort
  const colW = (RIGHT - M - 24) / 2
  doc.text(M, y, 'GUEST', { size: 10.5, bold: true, color: TEAL })
  doc.text(M + colW + 24, y, 'RESORT', { size: 10.5, bold: true, color: TEAL })
  y += 16
  const left = rows(M, y, colW, [
    ['Guest Name', v.guest_name],
    ['Contact Number', v.guest_phone],
    ['No. of Adults', String(v.adults ?? 0)],
    ['No. of Kids', String(v.children ?? 0)],
    ['Kids Age', v.kids_ages || (v.children ? '-' : 'No kids')],
  ])
  const right = rows(M + colW + 24, y, colW, [
    ['Resort Name', v.resort_name],
    ['Resort Contact', v.resort_phone || '-'],
    ['Location', v.location || '-'],
    ...(v.map_url ? [['Google Maps', v.map_url] as [string, string]] : []),
  ])
  y = Math.max(left, right)

  // Stay
  heading('Stay')
  y = rows(M, y, RIGHT - M, [
    ['Check-in Date', `${fmtDate(v.check_in)}${v.checkin_time ? ` · from ${time12(v.checkin_time)}` : ''}`],
    ['Check-out Date', `${fmtDate(v.check_out)}${v.checkout_time ? ` · by ${time12(v.checkout_time)}` : ''}`],
    ['Nights', String(v.nights ?? '')],
    ['Room Type / Category', v.rooms],
    ['Meal Plan', v.meal_plan],
  ])

  // Amenities
  heading('Amenities in Resort')
  for (const l of wrapText(v.amenities?.length ? v.amenities.join('  ·  ') : 'Not listed', RIGHT - M, 9.5)) {
    ensure(13)
    doc.text(M, y, l, { size: 9.5 })
    y += 13
  }

  // Payments
  heading('Payment Details')
  if (v.payments?.length) {
    const cols = [M + 6, M + 110, M + 230, RIGHT - 6]
    ensure(20)
    doc.rect(M, y, RIGHT - M, 18, { fill: hex('#f8fafb') })
    ;['Date', 'Method', 'Reference'].forEach((h, i) => doc.text(cols[i], y + 4.5, h, { size: 9, bold: true, color: MUTED }))
    doc.text(cols[3], y + 4.5, 'Amount', { size: 9, bold: true, color: MUTED, align: 'right' })
    y += 18
    for (const p of v.payments) {
      ensure(18)
      doc.text(cols[0], y + 4, fmtDate(p.date), { size: 9.5 })
      doc.text(cols[1], y + 4, p.method, { size: 9.5 })
      doc.text(cols[2], y + 4, wrapText(p.reference || '-', cols[3] - cols[2] - 70, 9.5)[0] ?? '-', { size: 9.5 })
      doc.text(cols[3], y + 4, rs(p.amount), { size: 9.5, align: 'right' })
      y += 18
      doc.line(M, y, RIGHT, y)
    }
    y += 6
  } else {
    ensure(14)
    doc.text(M, y, v.payment_verified ? 'Advance reviewed by Admin as shown below.' : 'No payment recorded', { size: 9.5, color: MUTED })
    y += 16
  }

  // Totals
  const totals: [string, string][] = [['Total Room Rent', v.room_rent == null ? 'Not separately itemised' : rs(v.room_rent)]]
  if (v.subtotal != null) {
    totals.push(['Accommodation & extra-person subtotal', rs(v.subtotal)], ['Discount', rs(v.discount)], ['Kids, add-ons and other extras', rs(v.extras)], ['GST', rs(v.gst)])
  }
  totals.push(['Total Amount', rs(v.total)], ['Advance Received', rs(v.paid)])
  for (const [k, val] of totals) {
    ensure(18)
    doc.text(M + 8, y + 4, k, { size: 9.5 })
    doc.text(RIGHT - 8, y + 4, val, { size: 9.5, align: 'right' })
    y += 18
    doc.line(M, y, RIGHT, y)
  }
  ensure(26)
  doc.rect(M, y, RIGHT - M, 24, { fill: SOFT, stroke: hex('#c4dcd6') })
  doc.text(M + 8, y + 6, 'Balance Payable', { size: 12, bold: true })
  doc.text(RIGHT - 8, y + 6, rs(v.balance), { size: 12, bold: true, align: 'right' })
  y += 32
  const notes = [
    'Balance amount to be paid at the hotel at check-in time.',
    ...(v.balance === 0 ? ['Fully paid - nothing is due at check-in.'] : []),
  ]
  for (const t of notes) {
    ensure(13)
    doc.text(M, y, t, { size: 8.5, color: MUTED })
    y += 12
  }

  // Remarks
  const remarks = [v.staff_remarks?.trim() ? `Staff remarks: ${v.staff_remarks.trim()}` : '', v.admin_remarks?.trim() ? `Admin remarks: ${v.admin_remarks.trim()}` : ''].filter(Boolean)
  if (remarks.length) {
    heading('Remarks')
    for (const l of wrapText(remarks.join('\n\n'), RIGHT - M - 16, 9.5)) {
      ensure(13)
      doc.text(M + 8, y, l, { size: 9.5 })
      y += 13
    }
  }

  // Footer
  ensure(40)
  y += 10
  doc.line(M, y, RIGHT, y, NAVY, 1.5)
  doc.text(A4.w / 2, y + 8, brand, { size: 13, bold: true, align: 'center' })
  doc.text(A4.w / 2, y + 25, `Travel more, worry less · ${email}`, { size: 8.5, color: MUTED, align: 'center' })

  return doc.toBytes({ title: `Booking Confirmed ${v.booking_code}` })
}
