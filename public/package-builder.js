/* Go Sanchari — Package Builder (/plan). Mobile-first, app-like step flow. No dependencies. */
(function () {
  'use strict'
  var root = document.querySelector('[data-pb]')
  var dataEl = document.getElementById('plan-data')
  if (!root || !dataEl) return
  var D = JSON.parse(dataEl.textContent || '{}')
  var panel = root.querySelector('[data-pb-panel]')
  var actions = root.querySelector('[data-pb-actions]')
  var snap = root.querySelector('[data-pb-snap]')
  var stepsNav = root.querySelector('[data-pb-steps]')
  var sheet = root.querySelector('[data-pb-sheet]')
  var sheetBody = root.querySelector('[data-pb-sheet-body]')
  var backdrop = root.querySelector('[data-pb-backdrop]')
  var proceedForm = root.querySelector('[data-pb-proceed]')
  var finalBar = root.querySelector('[data-pb-final]')
  var PREM = D.premium || null
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  var STORE = 'gs-plan-v1'
  var DAY = 86400000

  // ---------- helpers ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] }) }
  var inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })
  function money(n) { return '₹' + inr.format(Math.round(n || 0)) }
  function addDays(iso, n) { var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
  function nightsBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY) }
  function fmt(iso) { if (!iso) return ''; var d = new Date(iso + 'T00:00:00Z'); return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's') }
  function ordinal(n) { return ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth'][n - 1] || n + 'th' }
  function roadKm(a, b) {
    if (!a || !b) return 0
    var R = 6371, r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r
    var h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.pow(Math.sin(dLng / 2), 2)
    return Math.round(2 * R * Math.asin(Math.sqrt(h)) * 1.4)
  }
  function routeKm(points) { var km = 0, prev = null; points.forEach(function (p) { if (!p) return; if (prev) km += roadKm(prev, p); prev = p }); return km }
  function vibrate() { try { if (navigator.vibrate) navigator.vibrate(8) } catch (e) {} }
  var destByName = {}
  D.dests.forEach(function (d) { destByName[d.name] = d })
  function dest(name) { return destByName[name] }
  function pickup(name) { return D.pickups.filter(function (p) { return p.name === name })[0] || D.pickups[0] }
  function cabByKey(k) { return D.cabs.filter(function (c) { return c.key === k })[0] || null }

  var CATEGORIES = [
    { key: 'budget', label: 'Budget', icon: '🛏', test: function (s) { return s.price > 0 && s.price < 3500 } },
    { key: 'standard', label: 'Standard', icon: '☆', test: function (s) { return s.price >= 3500 && s.price < 7000 } },
    { key: 'premium', label: 'Premium', icon: '★', test: function (s) { return s.price >= 7000 } },
    { key: 'pool', label: 'Pool Villa', icon: '🏊', test: function (s) { return s.pool } },
    { key: 'unique', label: 'Tree House & Unique', icon: '🌳', test: function (s) { return s.unique } },
  ]
  var MEALS = { EP: 'Room only', CP: 'Room + Breakfast', MAP: 'Breakfast + Dinner', AP: 'All meals' }
  var MEALS_SHORT = { EP: 'Stay only', CP: 'Stay + Breakfast', MAP: 'Stay + Breakfast + Dinner', AP: 'Stay + All Meals' }
  var BUDGET_MIN = 1000, BUDGET_MAX = 20000

  // ---------- state ----------
  var S = {
    step: 1, destIdx: 0, dests: [], nights: {}, checkIn: D.defaultIn, adults: 2, kids: 0, rooms: 1, roomsAuto: true,
    pickup: D.pickups[0].name, drop: D.pickups[0].name, cats: [], bMin: BUDGET_MIN, bMax: BUDGET_MAX, meal: 'CP',
    stays: {}, cab: null, cabSkipped: false, cabMode: 'day', day: 1, spots: {}, coupon: '', request: '', tips: [],
  }
  try {
    var saved = JSON.parse(localStorage.getItem(STORE) || 'null')
    if (saved && saved.v === 1) Object.keys(S).forEach(function (k) { if (k in saved.s) S[k] = saved.s[k] })
  } catch (e) {}
  // Keep only what still exists.
  S.dests = S.dests.filter(dest)
  if (!S.checkIn || S.checkIn < D.today) S.checkIn = D.defaultIn
  var P = D.prefill || {}
  if (P.dests && P.dests.length) { S.dests = P.dests.slice(); S.nights = {}; S.stays = {}; S.spots = {}; S.step = 1 }
  if (P.checkIn) S.checkIn = P.checkIn
  if (P.adults) { S.adults = P.adults; S.roomsAuto = true }
  if (P.kids) S.kids = P.kids
  if (P.checkOut && P.checkIn) setTotalNights(nightsBetween(P.checkIn, P.checkOut))
  if (S.dests.length && !totalNights()) setTotalNights(Math.max(3, S.dests.length))
  if (S.step > 1 && !S.dests.length) S.step = 1
  if (S.roomsAuto) S.rooms = Math.max(1, Math.ceil(S.adults / 2))
  function save() { try { localStorage.setItem(STORE, JSON.stringify({ v: 1, s: S })) } catch (e) {} }

  // ---------- derived ----------
  function totalNights() { return S.dests.reduce(function (n, d) { return n + (S.nights[d] || 0) }, 0) }
  function checkOut() { return addDays(S.checkIn, Math.max(1, totalNights())) }
  function setTotalNights(n) {
    n = Math.max(S.dests.length || 1, Math.min(30, n))
    var c = S.dests.length
    if (!c) { S._pendingNights = n; return }
    var base = Math.floor(n / c), extra = n % c
    S.dests.forEach(function (d, i) { S.nights[d] = base + (i < extra ? 1 : 0) })
  }
  function ensureNights() {
    S.dests.forEach(function (d) { if (!S.nights[d]) S.nights[d] = 1 })
    Object.keys(S.nights).forEach(function (d) { if (S.dests.indexOf(d) < 0) delete S.nights[d] })
  }
  /** Day plan: [{n, dest, k (day number within that destination), first, last, move}] */
  function days() {
    var out = [], n = 1, counts = {}
    S.dests.forEach(function (d, i) {
      for (var j = 0; j < (S.nights[d] || 0); j++) {
        counts[d] = (counts[d] || 0)
        out.push({ n: n++, dest: d, k: counts[d]++, move: j === 0 && i > 0 })
      }
    })
    if (out.length) { var last = out[out.length - 1]; counts[last.dest] = counts[last.dest] || 0; out.push({ n: n, dest: last.dest, k: counts[last.dest]++, last: true }) }
    if (out[0]) out[0].first = true
    return out
  }
  function spotKey(d) { return d.dest + '#' + d.k }
  function staysFor(name, all) {
    var list = (dest(name) || {}).stays || []
    if (all) return list
    return list.filter(function (s) {
      var catOk = !S.cats.length || S.cats.some(function (k) { return CATEGORIES.filter(function (c) { return c.key === k })[0].test(s) })
      var p = s.price
      var budOk = !p || ((S.bMin <= BUDGET_MIN || p >= S.bMin) && (S.bMax >= BUDGET_MAX || p <= S.bMax))
      return catOk && budOk
    })
  }
  function stayFor(name) { var id = S.stays[name]; if (!id) return null; return ((dest(name) || {}).stays || []).filter(function (s) { return s.id === id })[0] || null }
  function km() { return routeKm([pickup(S.pickup).coords].concat(S.dests.map(function (d) { return (dest(d) || {}).coords })).concat([pickup(S.drop).coords])) }
  function estimate() {
    var stay = 0, cab = 0, cabObj = cabByKey(S.cab)
    S.dests.forEach(function (d) { var s = stayFor(d); if (s) stay += s.price * (S.nights[d] || 0) * S.rooms })
    var dayCount = totalNights() + 1
    if (cabObj) cab = S.cabMode === 'km' ? km() * cabObj.per_km + cabObj.bata * dayCount : cabObj.per_day * dayCount
    return { stay: stay, cab: cab, total: stay + cab }
  }
  function guests() { return S.adults + S.kids }
  function bestCab() { var g = guests(); return D.cabs.filter(function (c) { return c.seats >= g })[0] || D.cabs[D.cabs.length - 1] }

  // ---------- route optimisation (pickup/drop fixed; tries every order of up to 7 stops) ----------
  function bestOrder() {
    var stops = S.dests.map(function (d) { return (dest(d) || {}).coords })
    if (stops.length < 2 || stops.length > 7 || stops.some(function (s) { return !s })) return null
    var start = pickup(S.pickup).coords, end = pickup(S.drop).coords, best = null, bestKm = Infinity, idx = stops.map(function (_, i) { return i })
    function perm(a, k) {
      if (k === a.length) { var k2 = routeKm([start].concat(a.map(function (i) { return stops[i] })).concat([end])); if (k2 < bestKm) { bestKm = k2; best = a.slice() } return }
      for (var i = k; i < a.length; i++) { var t = a[k]; a[k] = a[i]; a[i] = t; perm(a, k + 1); t = a[k]; a[k] = a[i]; a[i] = t }
    }
    perm(idx, 0)
    return { order: best.map(function (i) { return S.dests[i] }), km: bestKm }
  }

  // ---------- rendering ----------
  var lastStep = S.step
  function render(dir) {
    ensureNights()
    var premium = !!(PREM && S.step === 5 && S.premium)
    root.classList.toggle('is-premium', premium)
    var html = premium ? renderPremium() : [renderStep1, renderStep2, renderStep3, renderStep4, renderStep5][S.step - 1]()
    panel.innerHTML = html
    if (!reduceMotion && dir) { panel.classList.remove('pb-in-fwd', 'pb-in-back'); void panel.offsetWidth; panel.classList.add(dir > 0 ? 'pb-in-fwd' : 'pb-in-back') }
    renderActions()
    renderSnap()
    renderFinal()
    renderSteps()
    if (premium && S._payUrl) drawQr()
    bindCarousels()
    save()
  }
  function renderSteps() {
    var done = maxReachable()
    stepsNav.querySelectorAll('[data-step]').forEach(function (b) {
      var n = +b.getAttribute('data-step')
      b.classList.toggle('is-done', n < S.step)
      b.classList.toggle('is-active', n === S.step)
      b.disabled = n > done
      if (n === S.step) { b.setAttribute('aria-current', 'step'); centerInScroller(stepsNav, b) } else b.removeAttribute('aria-current')
      b.querySelector('.pb-step-n').innerHTML = n < S.step ? '✓' : String(n)
    })
  }
  function centerInScroller(scroller, el) {
    if (scroller.scrollWidth <= scroller.clientWidth) return
    var left = el.offsetLeft - scroller.clientWidth / 2 + el.clientWidth / 2
    scroller.scrollTo({ left: left, behavior: reduceMotion ? 'auto' : 'smooth' })
  }
  function maxReachable() { if (!S.dests.length) return 1; return S.dests.every(function (d) { return S.stays[d] !== undefined }) ? 5 : 2 }

  function carousel(inner, label) {
    return '<div class="pb-carousel"><button type="button" class="pb-arrow pb-prev" data-scroll="-1" aria-label="Scroll left">‹</button>' +
      '<div class="pb-track" role="list" aria-label="' + esc(label) + '">' + inner + '</div>' +
      '<button type="button" class="pb-arrow pb-next" data-scroll="1" aria-label="Scroll right">›</button></div>'
  }
  function stepper(name, value, min, max, label) {
    return '<div class="pb-counter" role="group" aria-label="' + esc(label) + '"><button type="button" data-dec="' + name + '" aria-label="Fewer ' + esc(label) + '"' + (value <= min ? ' disabled' : '') + '>−</button>' +
      '<output>' + value + '</output><button type="button" data-inc="' + name + '" aria-label="More ' + esc(label) + '"' + (value >= max ? ' disabled' : '') + '>+</button></div>'
  }

  function renderStep1() {
    var cards = D.dests.map(function (d) {
      var on = S.dests.indexOf(d.name) >= 0, order = S.dests.indexOf(d.name) + 1
      return '<button type="button" role="listitem" class="pb-dest' + (on ? ' is-on' : '') + '" data-dest="' + esc(d.name) + '" aria-pressed="' + on + '">' +
        '<img src="' + esc(d.image) + '" data-fallback="' + esc(d.fallback) + '" alt="" loading="lazy"><span class="pb-tick">' + (on ? order : '') + '</span>' +
        '<span class="pb-dest-name"><strong>' + esc(d.name) + '</strong><small>' + (d.stays.length ? plural(d.stays.length, 'stay') : 'Sightseeing') + '</small></span></button>'
    }).join('')
    var n = totalNights() || S._pendingNights || 3
    var opts = function (sel) { return D.pickups.map(function (p) { return '<option' + (p.name === sel ? ' selected' : '') + '>' + esc(p.name) + '</option>' }).join('') }
    var catChips = CATEGORIES.map(function (c) {
      var on = S.cats.indexOf(c.key) >= 0
      return '<button type="button" class="pb-chip' + (on ? ' is-on' : '') + '" data-cat="' + c.key + '" aria-pressed="' + on + '"><span aria-hidden="true">' + c.icon + '</span> ' + esc(c.label) + (on ? ' <b class="pb-chip-ok">✓</b>' : '') + '</button>'
    }).join('')
    var meals = Object.keys(MEALS).map(function (k) { return '<button type="button" class="pb-seg' + (S.meal === k ? ' is-on' : '') + '" data-meal="' + k + '"><b>' + k + '</b> <small>' + MEALS[k] + '</small></button>' }).join('')
    var lo = Math.round((S.bMin - BUDGET_MIN) / (BUDGET_MAX - BUDGET_MIN) * 100), hi = Math.round((S.bMax - BUDGET_MIN) / (BUDGET_MAX - BUDGET_MIN) * 100)
    return '<h2 class="pb-title">Choose Your <span>Destinations</span></h2>' +
      '<p class="pb-sub">Tap to add stops in the order you want to visit. ' + (S.dests.length ? '<strong>' + S.dests.map(esc).join(' → ') + '</strong>' : '') + '</p>' +
      carousel(cards, 'Destinations') +
      '<h3 class="pb-h3">Travel <span>Details</span></h3>' +
      '<div class="pb-grid">' +
      '<label class="pb-field"><span>Check-in</span><input type="date" data-in value="' + S.checkIn + '" min="' + D.today + '"></label>' +
      '<label class="pb-field"><span>Check-out</span><input type="date" data-out value="' + addDays(S.checkIn, n) + '" min="' + addDays(S.checkIn, 1) + '"></label>' +
      '<div class="pb-field pb-nights"><span>Duration</span><b data-nights-badge>' + plural(n, 'Night') + ' / ' + plural(n + 1, 'Day') + '</b></div>' +
      '<div class="pb-field"><span>Adults</span>' + stepper('adults', S.adults, 1, 40, 'adults') + '</div>' +
      '<div class="pb-field"><span>Kids</span>' + stepper('kids', S.kids, 0, 20, 'kids') + '</div>' +
      '<div class="pb-field"><span>Rooms</span>' + stepper('rooms', S.rooms, 1, 20, 'rooms') + '</div>' +
      '<label class="pb-field pb-wide"><span>Pickup city</span><select data-pickup>' + opts(S.pickup) + '</select></label>' +
      '<label class="pb-field pb-wide"><span>Drop city</span><select data-drop>' + opts(S.drop) + '</select></label>' +
      '</div>' +
      '<h3 class="pb-h3">Preferred Stay <span>Category</span> <small class="muted">(optional)</small></h3>' +
      '<div class="pb-chips">' + catChips + '</div>' +
      '<h3 class="pb-h3">Meal <span>Plan</span></h3><div class="pb-segs">' + meals + '</div>' +
      '<div class="pb-budget"><div class="pb-budget-head"><strong>Resort Budget <small>(per room / night)</small></strong><b data-budget-label>' + budgetLabel() + '</b></div>' +
      '<div class="pb-range" style="--lo:' + lo + '%;--hi:' + hi + '%"><input type="range" min="' + BUDGET_MIN + '" max="' + BUDGET_MAX + '" step="500" value="' + S.bMin + '" data-bmin aria-label="Minimum budget">' +
      '<input type="range" min="' + BUDGET_MIN + '" max="' + BUDGET_MAX + '" step="500" value="' + S.bMax + '" data-bmax aria-label="Maximum budget"></div></div>'
  }
  function budgetLabel() {
    if (S.bMin <= BUDGET_MIN && S.bMax >= BUDGET_MAX) return 'Any budget'
    return money(S.bMin) + ' – ' + money(S.bMax) + (S.bMax >= BUDGET_MAX ? '+' : '')
  }

  function renderStep2() {
    var name = S.dests[S.destIdx], d = dest(name)
    if (!d) return ''
    var list = staysFor(name), all = staysFor(name, true), showingAll = false
    if (!list.length && all.length) { list = all; showingAll = true }
    var sel = S.stays[name]
    var cards = list.map(function (s) {
      var on = sel === s.id
      return '<button type="button" role="listitem" class="pb-card pb-stay' + (on ? ' is-on' : '') + '" data-stay="' + s.id + '" aria-pressed="' + on + '">' +
        '<span class="pb-card-img"><img src="' + esc(s.photo) + '" data-fallback="/placeholder.svg" alt="" loading="lazy">' + (on ? '<span class="pb-check">✓</span>' : '') + (s.rating ? '<span class="pb-rating">★ ' + s.rating + '</span>' : '') + '</span>' +
        '<span class="pb-card-body"><strong>' + esc(s.code) + '</strong><small>' + esc(s.type) + (s.facilities.length ? ' · ' + esc(s.facilities.slice(0, 2).join(' · ')) : '') + '</small>' +
        '<small>' + (S.meal ? esc(S.meal + ' plan – ' + MEALS[S.meal]) : '') + '</small>' +
        '<span class="pb-price">' + (s.price ? money(s.price) + ' <small>/ night</small>' : '<small>Price on request</small>') + '</span>' +
        '<span class="pb-radio" aria-hidden="true"></span></span></button>'
    }).join('')
    var skipped = sel === 0
    var nth = ordinal(S.destIdx + 1)
    return '<div class="pb-row"><h2 class="pb-title">Select Your <span>Resorts</span></h2><em class="pb-note">Stay for ' + totalNights() + 'N / ' + (totalNights() + 1) + 'D</em></div>' +
      '<div class="pb-row pb-dest-head"><div><h3 class="pb-h3 pb-h3-tight">Select Resort for ' + nth + ' Destination</h3>' +
      '<div class="pb-loc">⌖ <strong>' + esc(name) + '</strong> · ' + stepper('destNights', S.nights[name], 1, 30, 'nights in ' + name) + ' <span>' + (S.nights[name] === 1 ? 'Night' : 'Nights') + '</span></div></div>' +
      '<em class="pb-note">Destination ' + (S.destIdx + 1) + ' of ' + S.dests.length + '</em></div>' +
      (S.dests.length > 1 ? '<div class="pb-dots">' + S.dests.map(function (x, i) { return '<button type="button" data-dest-idx="' + i + '" class="' + (i === S.destIdx ? 'is-on' : '') + (S.stays[x] !== undefined ? ' is-done' : '') + '">' + esc(x) + '</button>' }).join('') + '</div>' : '') +
      (showingAll ? '<p class="pb-hint">No stays match your category or budget here, so we are showing all stays in ' + esc(name) + '.</p>' : '') +
      (list.length ? carousel(cards, 'Stays in ' + name) : '<p class="pb-hint">We are adding stays in ' + esc(name) + '. Skip this step and our team will suggest the best options in your quote.</p>') +
      '<label class="pb-skip"><input type="checkbox" data-skip-stay' + (skipped ? ' checked' : '') + '> I don\'t need a room in this destination <span>Skip</span></label>'
  }

  function renderStep3() {
    var g = guests()
    var cards = D.cabs.map(function (c) {
      var on = S.cab === c.key, small = c.seats < g
      var price = S.cabMode === 'km' ? money(c.per_km) + ' <small>/ km</small>' : money(c.per_day) + ' <small>/ day</small>'
      var total = S.cabMode === 'km' ? km() * c.per_km + c.bata * (totalNights() + 1) : c.per_day * (totalNights() + 1)
      return '<button type="button" role="listitem" class="pb-card pb-cab' + (on ? ' is-on' : '') + (small ? ' is-small' : '') + '" data-cab="' + esc(c.key) + '" aria-pressed="' + on + '"' + (small ? ' aria-disabled="true"' : '') + '>' +
        '<span class="pb-cab-art" aria-hidden="true">' + cabSvg(c) + (on ? '<span class="pb-check">✓</span>' : '') + '</span>' +
        '<span class="pb-card-body"><strong>' + esc(c.name) + '</strong>' + (c.models ? '<small>(' + esc(c.models) + ')</small>' : '') +
        '<small>Up to ' + plural(c.seats, 'guest') + ' · ' + plural(c.bags, 'bag') + '</small><small>' + esc(c.features) + '</small>' +
        '<span class="pb-price">' + price + '</span>' + (total ? '<small class="muted">' + money(total) + ' approx' + (S.cabMode === 'km' ? ' incl. bata' : '') + '</small>' : '') +
        (small ? '<small class="pb-warn">Too small for ' + plural(g, 'guest') + '</small>' : '') +
        '<span class="pb-radio" aria-hidden="true"></span></span></button>'
    }).join('')
    var tab = function (k, l) { return '<button type="button" class="pb-tab' + (S.cabMode === k ? ' is-on' : '') + '" data-cab-mode="' + k + '" role="tab" aria-selected="' + (S.cabMode === k) + '">' + l + '</button>' }
    return '<div class="pb-row"><h2 class="pb-title">Choose Your <span>Cab</span></h2><em class="pb-note">Pickup: ' + esc(S.pickup.split(' (')[0]) + ' · ' + plural(totalNights() + 1, 'Day') + '</em></div>' +
      '<div class="pb-tabs" role="tablist">' + tab('day', 'Per-Day Slab') + tab('km', 'Per-KM + Bata') + '</div>' +
      (S.cabMode === 'km' ? '<p class="pb-hint">Approx. route distance: <strong>' + km() + ' km</strong> (' + esc([S.pickup].concat(S.dests).concat([S.drop]).map(function (x) { return x.split(' (')[0] }).join(' → ')) + ')</p>' : '') +
      carousel(cards, 'Cabs') +
      '<label class="pb-skip"><input type="checkbox" data-skip-cab' + (S.cabSkipped ? ' checked' : '') + '> I have my own vehicle / don\'t need a cab <span>Skip</span></label>' +
      '<p class="pb-fine">Indicative cab estimate; toll, parking & extra hill-station charges as applicable.</p>'
  }
  function cabSvg(c) {
    var big = c.seats > 7, mid = c.seats > 4
    var body = big ? '<rect x="8" y="14" width="84" height="30" rx="6"/><rect x="14" y="19" width="12" height="9" rx="2" class="w"/><rect x="30" y="19" width="12" height="9" rx="2" class="w"/><rect x="46" y="19" width="12" height="9" rx="2" class="w"/><rect x="62" y="19" width="12" height="9" rx="2" class="w"/><rect x="78" y="19" width="10" height="13" rx="2" class="w"/>'
      : mid ? '<path d="M8 40V30l10-12h52l14 12h6v10z"/><path d="M22 21h20v9H14zM46 21h20l10 9H46z" class="w"/>'
        : '<path d="M8 40v-8l12-12h40l16 12h8v8z"/><path d="M24 23h16v8H17zM44 23h14l10 8H44z" class="w"/>'
    return '<svg viewBox="0 0 100 52" class="pb-cab-svg">' + body + '<circle cx="26" cy="42" r="6" class="t"/><circle cx="74" cy="42" r="6" class="t"/></svg>'
  }

  function renderStep4() {
    var ds = days()
    if (S.day > ds.length) S.day = 1
    var cur = ds[S.day - 1], d = dest(cur.dest), key = spotKey(cur), chosen = S.spots[key] || [], st = stayFor(cur.dest)
    var tabs = ds.map(function (x) { return '<button type="button" class="pb-tab' + (x.n === S.day ? ' is-on' : '') + ((S.spots[spotKey(x)] || []).length ? ' has-pick' : '') + '" data-day="' + x.n + '" role="tab" aria-selected="' + (x.n === S.day) + '">Day ' + x.n + '<small>' + esc(x.dest) + '</small></button>' }).join('')
    var from = st ? st.code : cur.dest + ' town'
    var cards = (d.spots || []).map(function (s) {
      var on = chosen.indexOf(s.name) >= 0
      return '<div role="listitem" class="pb-card pb-spot' + (on ? ' is-on' : '') + '"><span class="pb-spot-art" aria-hidden="true">' + spotEmoji(s) + '</span>' +
        '<span class="pb-card-body"><strong>' + esc(s.name) + '</strong><small>' + esc(s.blurb) + '</small>' +
        (s.km ? '<small class="pb-km">⌖ ~' + s.km + ' km from ' + esc(from) + '</small>' : '') + (s.sunrise ? '<small class="pb-sun">☀ Best at sunrise</small>' : '') +
        '<button type="button" class="pb-add' + (on ? ' is-on' : '') + '" data-spot="' + esc(s.name) + '">' + (on ? '✓ Added' : '+ Add spot') + '</button></span></div>'
    }).join('')
    var title = cur.first ? 'Arrival & ' + cur.dest : cur.last ? 'Highlights & Departure' : cur.move ? 'Journey to ' + cur.dest : cur.dest + ' Sightseeing'
    return '<div class="pb-row"><h2 class="pb-title">Select Your <span>Sightseeing</span> Spots</h2><em class="pb-note">Distances are approximate</em></div>' +
      '<div class="pb-tabs pb-days" role="tablist">' + tabs + '</div>' +
      '<div class="pb-row"><h3 class="pb-h3 pb-h3-tight">Day ' + cur.n + ': <span>' + esc(title) + '</span></h3><em class="pb-note">Day ' + cur.n + ' of ' + ds.length + '</em></div>' +
      (chosen.length ? '<div class="pb-picked">' + chosen.map(function (n) { return '<button type="button" class="pb-pill" data-spot="' + esc(n) + '">' + esc(n) + ' <span aria-label="Remove">×</span></button>' }).join('') + '</div>' : '<p class="pb-hint">' + (cur.first || cur.last ? 'Travel day — pick one or two spots on the way, or keep it relaxed.' : 'Add the places you would like to see today.') + '</p>') +
      (cards ? carousel(cards, 'Sightseeing spots') : '<p class="pb-hint">Our team will suggest the best local experiences for ' + esc(cur.dest) + '.</p>') +
      '<p class="pb-fine">Entry tickets and optional activities (boating, jeep safari) are payable directly at the spot.</p>'
  }
  function spotEmoji(s) {
    var n = s.name.toLowerCase()
    if (/fall/.test(n)) return '💧'; if (/lake|dam|boat|cruise|backwater|canoe|houseboat/.test(n)) return '🛶'; if (/beach|cliff|sea/.test(n)) return '🏖'
    if (/park|sanctuary|reserve|forest|wildlife|bird/.test(n)) return '🦌'; if (/museum|palace|temple|synagogue|fort|church|cave/.test(n)) return '🏛'
    if (/tea|spice|plantation/.test(n)) return '🌿'; if (/show|kathakali|kalari/.test(n)) return '🎭'; if (s.sunrise) return '🌄'
    return '⛰'
  }

  function itinerary() {
    var ds = days(), cab = cabByKey(S.cab)
    return ds.map(function (x, i) {
      var st = stayFor(x.dest), picks = (S.spots[spotKey(x)] || []).slice(), title, items = []
      var prev = i > 0 ? ds[i - 1].dest : null
      if (x.first) {
        title = 'Arrival & ' + x.dest
        items.push(S.pickup.split(' (')[0] + ' pickup' + (cab ? ' in ' + cab.name : ''))
        items = items.concat(picks)
        items.push(st ? st.code + ' check-in (' + st.type + ')' : 'Check-in at your stay')
        if (!picks.length) items.push('Relaxing evening')
      } else if (x.last) {
        title = 'Highlights & Departure'
        items = items.concat(picks)
        items.push('Check-out & return drive to ' + S.drop.split(' (')[0])
        items.push(/Airport|Railway/.test(S.drop) ? S.drop.indexOf('Airport') >= 0 ? 'Airport drop-off' : 'Station drop-off' : 'Drop at ' + S.drop)
      } else if (x.move) {
        var dk = roadKm((dest(prev) || {}).coords, (dest(x.dest) || {}).coords)
        title = 'Journey to ' + x.dest
        items.push('Scenic drive to ' + x.dest + (dk ? ' (~' + dk + ' km)' : ''))
        items.push(st ? st.code + ' check-in' : 'Check-in at your stay')
        items = items.concat(picks)
      } else {
        title = x.dest + ' Sightseeing'
        items = picks.length ? picks : (dest(x.dest).spots || []).slice(x.k * 2, x.k * 2 + 2).map(function (s) { return s.name + ' (suggested)' })
        if (!items.length) items.push('Leisure day at your stay')
      }
      return { n: x.n, dest: x.dest, title: title, items: items }
    })
  }

  function optimisations() {
    var out = [], est = estimate()
    // Cheaper stays in the same destinations.
    var save = 0, swaps = {}
    S.dests.forEach(function (d) {
      var cur = stayFor(d)
      if (!cur || !cur.price) return
      var cheaper = staysFor(d, true).filter(function (s) { return s.price > 0 && s.price < cur.price }).sort(function (a, b) { return a.price - b.price })[0]
      if (cheaper) { save += (cur.price - cheaper.price) * S.nights[d] * S.rooms; swaps[d] = cheaper.id }
    })
    if (save > 0) out.push({ key: 'budget', icon: '💰', label: 'Reduce Budget', meta: 'Save ' + money(save), swaps: swaps })
    var b = bestOrder(), now = km()
    if (b && now - b.km >= 5) out.push({ key: 'route', icon: '🧭', label: 'Optimize Route', meta: 'Save ' + (now - b.km) + ' km', order: b.order })
    var sun = null
    S.dests.some(function (d) {
      var spot = (dest(d).spots || []).filter(function (s) { return s.sunrise })[0]
      if (!spot) return false
      var already = Object.keys(S.spots).some(function (k) { return k.indexOf(d + '#') === 0 && S.spots[k].indexOf(spot.name) >= 0 })
      if (already) return false
      sun = { dest: d, spot: spot.name }; return true
    })
    if (sun) out.push({ key: 'sunrise', icon: '🌅', label: 'Add Sunrise Viewpoint', meta: sun.spot, sun: sun })
    out.push({ key: 'ask', icon: '💬', label: 'Ask AI', meta: 'Custom request…' })
    return out
  }

  function renderStep5() {
    var opts = optimisations(), it = itinerary()
    var stops = [{ name: S.pickup.split(' (')[0], sub: 'Pickup', pin: 'end' }].concat(S.dests.map(function (d) { var s = stayFor(d); return { name: d, sub: plural(S.nights[d], 'Night') + (s ? ' · ' + s.code : ''), pin: 'stay' } })).concat([{ name: S.drop.split(' (')[0], sub: 'Drop', pin: 'end' }])
    var coords = [pickup(S.pickup).coords].concat(S.dests.map(function (d) { return (dest(d) || {}).coords })).concat([pickup(S.drop).coords])
    var route = stops.map(function (s, i) {
      var leg = i > 0 ? roadKm(coords[i - 1], coords[i]) : 0
      return (i > 0 ? '<span class="pb-leg"><i></i>' + (leg ? '<small>~' + leg + ' km</small>' : '') + '</span>' : '') +
        '<span class="pb-stop pb-stop-' + s.pin + '"><span class="pb-pin" aria-hidden="true"></span><strong>' + esc(s.name) + '</strong><small>' + esc(s.sub) + '</small></span>'
    }).join('')
    var dayCards = it.map(function (x) {
      return '<article class="pb-day"><img src="' + esc(dest(x.dest).image) + '" data-fallback="' + esc(dest(x.dest).fallback) + '" alt="" loading="lazy"><div><h4>Day ' + x.n + ' · ' + esc(x.title) + '</h4><ul>' + x.items.map(function (t) { return '<li>' + esc(t) + '</li>' }).join('') + '</ul></div></article>'
    }).join('')
    var optBtns = opts.map(function (o) { return '<button type="button" class="pb-opt" data-opt="' + o.key + '"><span aria-hidden="true">' + o.icon + '</span><span><b>' + esc(o.label) + '</b><small>' + esc(o.meta) + '</small></span></button>' }).join('')
    var tips = S.tips && S.tips.length ? '<div class="pb-tips"><strong>✨ AI tips for your trip</strong><ul>' + S.tips.map(function (t) { return '<li>' + esc(t) + '</li>' }).join('') + '</ul><small class="muted">Suggestions only — our team confirms everything in your quote.</small></div>' : ''
    return '<div class="pb-row"><h2 class="pb-title">Your <span>AI-Optimized</span> Kerala Itinerary</h2><em class="pb-note">Comfortable pacing & scenic routes</em></div>' +
      '<div class="pb-opts">' + optBtns + '</div>' +
      '<div class="pb-ask" data-pb-ask' + (S._ask ? '' : ' hidden') + '><label class="pb-field"><span>Tell us anything — honeymoon, elderly parents, vegetarian food, a birthday surprise…</span><textarea rows="2" maxlength="600" data-request>' + esc(S.request) + '</textarea></label>' +
      (D.ai ? '<button type="button" class="btn btn-sm btn-outline" data-ask-ai>✨ Get AI tips</button>' : '') + '<small class="muted">Your request is sent to our travel expert with your package.</small></div>' + tips +
      '<section class="pb-route-card"><div class="pb-row"><h3 class="pb-h3 pb-h3-tight">Your Route: ' + esc(stops.map(function (s) { return s.name }).join(' → ')) + '</h3>' + (km() ? '<em class="pb-note">Approx. ' + km() + ' km</em>' : '') + '</div>' +
      '<div class="pb-route">' + route + '</div></section>' +
      '<div class="pb-days-grid">' + dayCards + '</div>' +
      quoteHtml('pb-quote-main')
  }

  function quoteHtml(cls) {
    var est = estimate(), cab = cabByKey(S.cab)
    var stayLines = S.dests.filter(function (d) { return stayFor(d) }).map(function (d) { return d + ' (' + S.nights[d] + 'N · ' + stayFor(d).code + ')' }).join(' + ')
    var unpriced = S.dests.some(function (d) { var s = stayFor(d); return s && !s.price })
    var line = function (icon, t, sub, v, ok) { return '<div><span class="pb-li" aria-hidden="true">' + icon + '</span><dt>' + t + '<small>' + sub + '</small></dt><dd' + (ok ? ' class="ok"' : '') + '>' + v + '</dd></div>' }
    return '<section class="pb-quote ' + cls + '" aria-label="Package quote summary"><h3 class="pb-h3 pb-h3-tight">Package Quote Summary</h3><span class="pb-badge">' + S.meal + ' Plan (' + esc(MEALS_SHORT[S.meal]) + ')</span>' +
      '<dl class="pb-lines">' +
      line('🏨', 'Stays', esc(stayLines || 'Our team will suggest stays') + ' · ' + plural(S.rooms, 'room'), est.stay ? money(est.stay) : 'On request') +
      line('🚗', 'Transport', cab ? esc(cab.name) + ' · ' + plural(totalNights() + 1, 'day') + (S.cabMode === 'km' ? ' · ~' + km() + ' km + bata' : ' · driver bata') : 'Not needed', est.cab ? money(est.cab) : '—') +
      line('🔭', 'Sightseeing', 'Custom curated route; tickets extra', 'Included', true) +
      line('🧾', 'GST / Taxes', 'Confirmed in your final quote', 'As applicable') + '</dl>' +
      '<div class="pb-total"><span>Indicative Package Cost</span><strong data-count="' + est.total + '">' + money(est.total) + '</strong><small>For ' + plural(S.adults, 'adult') + (S.kids ? ' + ' + plural(S.kids, 'kid') : '') + ' · no booking yet' + (unpriced ? ' · some stays priced on request' : '') + '</small></div>' +
      (S.coupon ? '<p class="pb-coupon-on">🎁 Offer <code>' + esc(S.coupon) + '</code> will be applied by our team in your quote. <button type="button" class="link" data-coupon="">Remove</button></p>' : '') +
      '<div class="pb-trust"><span class="pb-shield" aria-hidden="true"><svg viewBox="0 0 24 24" width="30" height="30"><path d="M12 2l8 3v6c0 5-3.4 9.4-8 11-4.6-1.6-8-6-8-11V5z" fill="#0b6b34"/><path d="M8 12l3 3 5-6" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></span><ul><li>✓ 24/7 on-trip WhatsApp support</li><li>✓ Verified GS properties, final price before you pay</li></ul></div></section>'
  }

  function actionButtons(big) {
    var discount = PREM || D.coupons.length
    return '<button type="button" class="btn btn-outline pb-back" data-goto="1" aria-label="Edit the itinerary"><span aria-hidden="true">✎</span><span class="pb-lbl"> Edit the Itinerary</span></button>' +
      (discount ? '<button type="button" class="btn pb-discount" data-discount aria-label="Get instant discount"><span aria-hidden="true">🎁</span><span class="pb-lbl"> Get Instant Discount</span></button>' : '') +
      '<button type="button" class="btn pb-cta pb-proceed-btn" data-proceed>' + (big ? '<svg class="pb-wa-ico" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3z"/></svg>' : '') +
      '<span class="pb-proceed-txt"><span>Proceed with This Journey →</span><small>Get full summary & book on WhatsApp</small></span></button>'
  }
  function renderFinal() {
    if (!finalBar) return
    var on = S.step === 5 && !(PREM && S.premium)
    finalBar.hidden = !on
    finalBar.innerHTML = on ? actionButtons(true) : ''
  }

  function renderPremium() {
    var est = estimate(), member = memberPrice(est.total), save = est.total - member
    var qr = S._payUrl
      ? '<div class="pb-qr" data-pb-qr aria-label="QR code to pay ' + money(PREM.fee) + '"></div><p class="pb-qr-cap">Scan to pay ' + money(PREM.fee) + '</p><span class="pb-or">or</span><a class="btn pb-cta pb-pay" href="' + esc(S._payUrl) + '" target="_blank" rel="noopener">Pay ' + money(PREM.fee) + ' on this device</a>' +
        '<a class="pb-pay-done" href="/enquiry/thanks/' + esc(S._payCode || '') + '">I have paid — continue →</a>'
      : '<div class="pb-qr pb-qr-lock" aria-hidden="true"><svg viewBox="0 0 29 29" width="150" height="150"><path fill="#cfd8d3" d="M0 0h9v9H0zM2 2v5h5V2zM20 0h9v9h-9zm2 2v5h5V2zM0 20h9v9H0zm2 2v5h5v-5zM11 0h2v2h-2zm4 0h3v2h-3zm-4 4h3v3h-3zm5 0h2v5h-2zM0 11h3v2H0zm5 0h4v2H5zm6 0h7v2h-7zm9 0h2v4h-2zm4 0h5v2h-5zM11 15h2v4h-2zm4 0h4v2h-4zm9 0h5v3h-5zm-4 4h3v3h-3zm-9 2h3v3h-3zm5 0h3v2h-3zm9 2h5v2h-5zm-9 2h2v4h-2zm4 0h4v4h-4z"/></svg><span>🔒</span></div>' +
        '<p class="pb-qr-cap">' + (PREM.online ? 'Scan to pay ' + money(PREM.fee) : 'Membership fee ' + money(PREM.fee)) + '</p><span class="pb-or">' + (PREM.online ? 'Your QR appears after you share your details' : 'Our team shares the payment link on WhatsApp') + '</span>' +
        '<button type="button" class="btn pb-cta pb-pay" data-premium-pay>Pay ' + money(PREM.fee) + ' & Unlock Offer</button>'
    return '<button type="button" class="pb-back-quote" data-premium-back>← Back to Package Quote</button>' +
      '<div class="pb-prem">' +
      '<div class="pb-prem-l"><h2 class="pb-title">Unlock Your <span>Premium Offer</span></h2>' +
      '<p class="pb-prem-desc">Join Go Sanchari Premium for ' + money(PREM.fee) + ' and get ' + PREM.pct + '% off this package. Our team applies the member price to your final quote.</p>' +
      '<dl class="pb-prem-price"><div><dt>Your package cost</dt><dd><s>' + money(est.total) + '</s></dd></div>' +
      '<div class="pb-prem-member"><dt>Premium member price</dt><dd><strong>' + money(member) + '</strong><small>You save ' + money(save) + ' on your package</small></dd></div>' +
      '<div><dt>Membership fee</dt><dd>' + money(PREM.fee) + '</dd></div></dl></div>' +
      '<div class="pb-prem-r"><h3>Activate Premium Membership</h3>' + qr +
      '<p class="pb-prem-note">' + money(PREM.fee) + ' payable now. Package cost is separate.</p></div>' +
      '</div><button type="button" class="pb-back-quote pb-back-quote-b" data-premium-back>← Back to Package Quote</button>'
  }
  function memberPrice(total) { return Math.max(0, Math.floor(total * (1 - PREM.pct / 100) / 100) * 100) }
  var qrLoading = false
  function drawQr() {
    var box = panel.querySelector('[data-pb-qr]')
    if (!box) return
    if (typeof window.qrcode !== 'function') {
      if (qrLoading) return
      qrLoading = true
      var sc = document.createElement('script'); sc.src = '/vendor/qrcode-generator-1.4.4.js'; sc.onload = drawQr; document.head.appendChild(sc)
      return
    }
    var q = window.qrcode(0, 'M'); q.addData(S._payUrl); q.make()
    box.innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true })
  }

  function renderActions() {
    var back = '', next = '', est = estimate()
    if (S.step === 1) next = '<button type="button" class="btn pb-cta" data-next' + (S.dests.length ? '' : ' disabled') + '>' + (S.dests.length ? 'Next: Choose Resort →' : 'Pick a destination to start') + '</button>'
    if (S.step === 2) {
      back = '<button type="button" class="btn btn-outline pb-back" data-back aria-label="' + esc(S.destIdx ? 'Back: ' + S.dests[S.destIdx - 1] : 'Back: Trip Setup') + '"><span aria-hidden="true">←</span><span class="pb-lbl"> ' + esc(S.destIdx ? 'Back: ' + S.dests[S.destIdx - 1] : 'Back: Trip Setup') + '</span></button>'
      var more = S.destIdx < S.dests.length - 1, chosen = S.stays[S.dests[S.destIdx]] !== undefined
      next = '<button type="button" class="btn pb-cta" data-next' + (chosen ? '' : ' disabled') + '>' + (chosen ? (more ? 'Choose Room for ' + esc(S.dests[S.destIdx + 1]) + ' →' : 'Next: Choose Cab →') : 'Select a resort or skip') + '</button>'
    }
    if (S.step === 3) {
      back = '<button type="button" class="btn btn-outline pb-back" data-back aria-label="' + esc('Back: Resort') + '"><span aria-hidden="true">←</span><span class="pb-lbl"> ' + esc('Back: Resort') + '</span></button>'
      var ok = S.cab || S.cabSkipped
      next = '<button type="button" class="btn pb-cta" data-next' + (ok ? '' : ' disabled') + '>' + (ok ? 'Next: Choose Sightseeing →' : 'Select a cab or skip') + '</button>'
    }
    if (S.step === 4) {
      var total = days().length
      back = '<button type="button" class="btn btn-outline pb-back" data-back aria-label="' + esc(S.day > 1 ? 'Back: Day ' + (S.day - 1) : 'Back: Cab') + '"><span aria-hidden="true">←</span><span class="pb-lbl"> ' + esc(S.day > 1 ? 'Back: Day ' + (S.day - 1) : 'Back: Cab') + '</span></button>'
      next = '<button type="button" class="btn pb-cta" data-next>' + (S.day < total ? 'Next: Day ' + (S.day + 1) + ' Sightseeing →' : 'Optimize My Itinerary ✨') + '</button>'
    }
    if (S.step === 5) {
      next = PREM && S.premium ? '<button type="button" class="btn btn-outline pb-back" data-premium-back><span aria-hidden="true">←</span><span class="pb-lbl"> Back to Package Quote</span></button>' : actionButtons(false)
    }
    var mini = '<button type="button" class="pb-mini" data-open-snap aria-label="Show trip snapshot"><small>' + (S.step >= 3 && S.cab ? 'Stay + Cab' : 'Estimate') + '</small><strong>' + (est.total ? money(est.total) : '—') + '</strong></button>'
    actions.classList.toggle('is-final', S.step === 5)
    actions.innerHTML = mini + '<div class="pb-actions-btns">' + back + next + '</div>'
  }

  function renderSnap(asSheet) {
    if (S.step === 5 && !asSheet) { snap.innerHTML = quoteHtml('pb-quote-side'); snap.classList.add('is-quote'); return }
    snap.classList.remove('is-quote')
    var est = estimate(), cab = cabByKey(S.cab), rows = []
    var row = function (icon, k, v) { rows.push('<div class="pb-snap-row"><span aria-hidden="true">' + icon + '</span><dt>' + esc(k) + '</dt><dd>' + v + '</dd></div>') }
    if (S.step <= 1) {
      row('⛰', 'Destinations', S.dests.length ? esc(S.dests.join(', ')) : '<span class="muted">Not selected</span>')
    } else {
      S.dests.forEach(function (d) { var s = stayFor(d); row('🛏', d, plural(S.nights[d], 'Night') + ' · ' + (s ? esc(s.code) : S.stays[d] === 0 ? 'No room' : '<span class="muted">Not selected</span>')) })
    }
    var n = totalNights() || S._pendingNights || 0
    row('📅', 'Duration', n ? plural(n, 'Night') + ' / ' + plural(n + 1, 'Day') : '—')
    row('👥', 'Guests', plural(S.adults, 'Adult') + (S.kids ? ', ' + plural(S.kids, 'Kid') : '') + ' · ' + plural(S.rooms, 'Room'))
    row('🚐', S.pickup === S.drop ? 'Pickup / Drop' : 'Pickup', esc(S.pickup.split(' (')[0]))
    if (S.pickup !== S.drop) row('🚐', 'Drop', esc(S.drop.split(' (')[0]))
    if (S.step >= 3) row('🚗', 'Cab', cab ? esc(cab.name) + ' · ' + plural(n + 1, 'Day') : S.cabSkipped ? 'Own vehicle' : '<span class="muted">Not selected</span>')
    if (S.step >= 4) { var c = Object.keys(S.spots).reduce(function (t, k) { return t + S.spots[k].length }, 0); row('📍', 'Sightseeing', c ? plural(c, 'spot') + ' selected' : '<span class="muted">None yet</span>') }
    row('🍴', S.meal + ' Plan', esc(MEALS[S.meal]))
    if (S.step <= 1 && S.cats.length) row('★', 'Stay', esc(S.cats.map(function (k) { return CATEGORIES.filter(function (c) { return c.key === k })[0].label }).join(', ')))
    var img = S.step === 2 && stayFor(S.dests[S.destIdx]) ? stayFor(S.dests[S.destIdx]).photo : S.dests.length ? dest(S.dests[Math.min(S.dests.length - 1, S.step === 2 ? S.destIdx : 0)]).image : (D.dests[0] || {}).image
    var label = S.step >= 3 && cab ? 'Stay + Cab so far' : est.stay ? 'Stay so far' : 'Updating as you select…'
    var html = '<h2 class="pb-snap-title"><span aria-hidden="true">📍</span> Your Trip Snapshot</h2><dl class="pb-snap-list">' + rows.join('') + '</dl>' +
      (img ? '<div class="pb-snap-img"><img src="' + esc(img) + '" data-fallback="/demo/hills.svg" alt="" loading="lazy"></div>' : '') +
      '<div class="pb-est"><div><span>Indicative Estimate</span><strong>' + (est.total ? money(est.total) : '—') + '</strong><small>' + (S.step >= 4 ? 'Sightseeing tickets payable at spots.' : 'Updates as you choose.') + '</small></div><em>' + label + '</em></div>'
    if (asSheet) return html
    snap.innerHTML = html
  }

  // ---------- carousels: arrows + edge state ----------
  function bindCarousels() {
    panel.querySelectorAll('.pb-carousel').forEach(function (c) {
      var t = c.querySelector('.pb-track')
      var upd = function () { c.classList.toggle('at-start', t.scrollLeft < 8); c.classList.toggle('at-end', t.scrollLeft + t.clientWidth > t.scrollWidth - 8) }
      t.addEventListener('scroll', upd, { passive: true }); upd()
      var on = t.querySelector('.is-on')
      if (on && on.offsetLeft > t.clientWidth) t.scrollLeft = on.offsetLeft - 16
    })
  }

  // ---------- navigation ----------
  function go(step, opts) {
    opts = opts || {}
    var dir = step > S.step || (step === S.step && opts.fwd) ? 1 : -1
    S.step = step
    if (step !== 5) S.premium = false
    if (opts.destIdx != null) S.destIdx = opts.destIdx
    if (opts.day != null) S.day = opts.day
    if (!opts.noHistory) history.pushState({ pb: 1, step: S.step, destIdx: S.destIdx, day: S.day }, '', '#step-' + S.step)
    render(dir)
    if (!opts.noScroll) {
      var top = root.querySelector('.pb-wrap').getBoundingClientRect().top + window.scrollY - 70
      if (window.scrollY > top) window.scrollTo({ top: top, behavior: reduceMotion ? 'auto' : 'smooth' })
    }
    lastStep = S.step
  }
  function next() {
    vibrate()
    if (S.step === 1) { if (!S.dests.length) return; return go(2, { destIdx: 0 }) }
    if (S.step === 2) {
      if (S.destIdx < S.dests.length - 1) return go(2, { destIdx: S.destIdx + 1, fwd: true })
      if (!S.cab && !S.cabSkipped) S.cab = bestCab().key
      return go(3)
    }
    if (S.step === 3) return go(4, { day: 1 })
    if (S.step === 4) { if (S.day < days().length) return go(4, { day: S.day + 1, fwd: true }); return go(5) }
  }
  function back() {
    vibrate()
    if (S.step === 2 && S.destIdx > 0) return go(2, { destIdx: S.destIdx - 1 })
    if (S.step === 4 && S.day > 1) return go(4, { day: S.day - 1 })
    if (S.step === 3) return go(2, { destIdx: S.dests.length - 1 })
    go(Math.max(1, S.step - 1))
  }
  window.addEventListener('popstate', function (e) {
    if (!sheet.hidden) { closeSheet(true); return }
    var st = e.state && e.state.pb ? e.state : { step: 1, destIdx: 0, day: 1 }
    var dir = st.step >= S.step ? 1 : -1
    S.premium = !!st.premium
    S.step = Math.min(st.step, maxReachable()); S.destIdx = Math.min(st.destIdx || 0, Math.max(0, S.dests.length - 1)); S.day = st.day || 1
    render(dir)
  })

  // ---------- sheet (snapshot on mobile, discounts, proceed form) ----------
  var lastFocus = null
  function openSheet(html, form) {
    lastFocus = document.activeElement
    sheetBody.innerHTML = html || ''
    proceedForm.hidden = !form
    sheet.hidden = false; backdrop.hidden = false
    document.documentElement.classList.add('pb-locked')
    requestAnimationFrame(function () { sheet.classList.add('is-open'); backdrop.classList.add('is-open') })
    history.pushState({ pb: 1, step: S.step, destIdx: S.destIdx, day: S.day, sheet: 1 }, '', location.hash)
    setTimeout(function () { var f = sheet.querySelector(form ? 'input[name=name]' : 'button, a'); if (f) f.focus({ preventScroll: true }) }, reduceMotion ? 0 : 280)
  }
  function closeSheet(fromPop) {
    if (sheet.hidden) return
    sheet.classList.remove('is-open'); backdrop.classList.remove('is-open')
    document.documentElement.classList.remove('pb-locked')
    setTimeout(function () { sheet.hidden = true; backdrop.hidden = true; sheet.style.transform = '' }, reduceMotion ? 0 : 260)
    if (!fromPop && history.state && history.state.sheet) history.back()
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true })
  }
  backdrop.addEventListener('click', function () { closeSheet() })
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet() })
  // Swipe the sheet down to close it.
  ;(function () {
    var y0 = null, dy = 0
    sheet.addEventListener('touchstart', function (e) { if (sheet.scrollTop > 0) return; y0 = e.touches[0].clientY; dy = 0 }, { passive: true })
    sheet.addEventListener('touchmove', function (e) { if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0); sheet.style.transform = 'translateY(' + dy + 'px)' }, { passive: true })
    sheet.addEventListener('touchend', function () { if (y0 == null) return; if (dy > 90) closeSheet(); else sheet.style.transform = ''; y0 = null })
  })()

  // ---------- events ----------
  root.addEventListener('click', function (e) {
    var t = e.target.closest('button, [data-dest], label')
    if (!t || !root.contains(t)) return
    var a = function (n) { return t.getAttribute(n) }
    if (t.matches('[data-step]')) { var n = +a('data-step'); if (n !== S.step) go(n, { destIdx: n === 2 ? 0 : S.destIdx, day: 1 }); return }
    if (t.matches('[data-scroll]')) { var tr = t.parentNode.querySelector('.pb-track'); tr.scrollBy({ left: +a('data-scroll') * tr.clientWidth * 0.8, behavior: reduceMotion ? 'auto' : 'smooth' }); return }
    if (t.matches('[data-dest]')) {
      vibrate()
      var name = a('data-dest'), i = S.dests.indexOf(name), total = totalNights() || S._pendingNights || 3
      if (i >= 0) { S.dests.splice(i, 1); delete S.stays[name] } else { if (S.dests.length >= 6) return; S.dests.push(name) }
      S.nights = {}; setTotalNights(Math.max(total, S.dests.length)); delete S._pendingNights
      if (!S.dests.length) S._pendingNights = total
      render(); return
    }
    if (t.matches('[data-inc], [data-dec]')) {
      vibrate()
      var key = a('data-inc') || a('data-dec'), d = t.matches('[data-inc]') ? 1 : -1
      if (key === 'adults') { S.adults = Math.min(40, Math.max(1, S.adults + d)); if (S.roomsAuto) S.rooms = Math.max(1, Math.ceil(S.adults / 2)) }
      if (key === 'kids') S.kids = Math.min(20, Math.max(0, S.kids + d))
      if (key === 'rooms') { S.rooms = Math.min(20, Math.max(1, S.rooms + d)); S.roomsAuto = false }
      if (key === 'destNights') { var dn = S.dests[S.destIdx]; S.nights[dn] = Math.min(30, Math.max(1, (S.nights[dn] || 1) + d)) }
      if (S.cab && cabByKey(S.cab).seats < guests()) S.cab = bestCab().key
      render(); return
    }
    if (t.matches('[data-cat]')) { var ck = a('data-cat'), ci = S.cats.indexOf(ck); if (ci >= 0) S.cats.splice(ci, 1); else S.cats.push(ck); render(); return }
    if (t.matches('[data-meal]')) { S.meal = a('data-meal'); render(); return }
    if (t.matches('[data-stay]')) { vibrate(); var id = +a('data-stay'), sn = S.dests[S.destIdx]; S.stays[sn] = S.stays[sn] === id ? undefined : id; if (S.stays[sn] === undefined) delete S.stays[sn]; render(); return }
    if (t.matches('[data-dest-idx]')) { go(2, { destIdx: +a('data-dest-idx'), noScroll: true }); return }
    if (t.matches('[data-cab]')) { if (t.classList.contains('is-small')) return; vibrate(); S.cab = S.cab === a('data-cab') ? null : a('data-cab'); if (S.cab) S.cabSkipped = false; render(); return }
    if (t.matches('[data-cab-mode]')) { S.cabMode = a('data-cab-mode'); render(); return }
    if (t.matches('[data-day]')) { go(4, { day: +a('data-day'), noScroll: true, noHistory: true }); return }
    if (t.matches('[data-spot]')) {
      vibrate()
      var cur = days()[S.day - 1], k = spotKey(cur), list = S.spots[k] = S.spots[k] || [], sp = a('data-spot'), si = list.indexOf(sp)
      if (si >= 0) list.splice(si, 1); else if (list.length < 6) list.push(sp)
      if (!list.length) delete S.spots[k]
      render(); return
    }
    if (t.matches('[data-next]')) { next(); return }
    if (t.matches('[data-back]')) { back(); return }
    if (t.matches('[data-goto]')) { go(+a('data-goto')); return }
    if (t.matches('[data-opt]')) { applyOpt(a('data-opt')); return }
    if (t.matches('[data-ask-ai]')) { askAi(t); return }
    if (t.matches('[data-open-snap]')) { openSheet(renderSnap(true)); return }
    if (t.matches('[data-discount]')) {
      if (PREM) { S.premium = true; history.pushState({ pb: 1, step: 5, premium: 1 }, '', '#premium'); render(1); window.scrollTo({ top: root.querySelector('.pb-wrap').getBoundingClientRect().top + window.scrollY - 70, behavior: reduceMotion ? 'auto' : 'smooth' }); return }
      openSheet(discountsHtml()); return
    }
    if (t.matches('[data-premium-back]')) { if (history.state && history.state.premium) history.back(); else { S.premium = false; render(-1) } return }
    if (t.matches('[data-premium-pay]')) { S._premiumPay = true; openSheet(summaryHtml(), true); return }
    if (t.matches('[data-coupon]')) { S.coupon = a('data-coupon'); closeSheet(); render(); toast(S.coupon ? 'Offer ' + S.coupon + ' added to your package' : 'Offer removed'); return }
    if (t.matches('[data-proceed]')) { S._premiumPay = false; openSheet(summaryHtml(), true); return }
    if (t.matches('[data-close-sheet]')) { closeSheet(); return }
  })
  root.addEventListener('change', function (e) {
    var t = e.target
    if (t.matches('[data-in]')) { if (t.value && t.value >= D.today) S.checkIn = t.value; render(); return }
    if (t.matches('[data-out]')) { if (t.value > S.checkIn) { var nn = nightsBetween(S.checkIn, t.value); if (S.dests.length) setTotalNights(nn); else S._pendingNights = Math.min(30, nn) } render(); return }
    if (t.matches('[data-pickup]')) { var same = S.drop === S.pickup; S.pickup = t.value; if (same) S.drop = t.value; render(); return }
    if (t.matches('[data-drop]')) { S.drop = t.value; render(); return }
    if (t.matches('[data-skip-stay]')) { var sn = S.dests[S.destIdx]; if (t.checked) S.stays[sn] = 0; else delete S.stays[sn]; render(); if (t.checked) setTimeout(next, reduceMotion ? 0 : 250); return }
    if (t.matches('[data-skip-cab]')) { S.cabSkipped = t.checked; if (t.checked) S.cab = null; render(); return }
  })
  root.addEventListener('input', function (e) {
    var t = e.target
    if (t.matches('[data-bmin], [data-bmax]')) {
      var lo = +root.querySelector('[data-bmin]').value, hi = +root.querySelector('[data-bmax]').value
      if (lo > hi - 500) { if (t.matches('[data-bmin]')) { lo = hi - 500; t.value = lo } else { hi = lo + 500; t.value = hi } }
      S.bMin = lo; S.bMax = hi
      t.parentNode.style.setProperty('--lo', Math.round((lo - BUDGET_MIN) / (BUDGET_MAX - BUDGET_MIN) * 100) + '%')
      t.parentNode.style.setProperty('--hi', Math.round((hi - BUDGET_MIN) / (BUDGET_MAX - BUDGET_MIN) * 100) + '%')
      root.querySelector('[data-budget-label]').textContent = budgetLabel()
      save(); return
    }
    if (t.matches('[data-request]')) { S.request = t.value.slice(0, 600); save() }
  })

  function applyOpt(key) {
    var o = optimisations().filter(function (x) { return x.key === key })[0]
    if (!o) return
    vibrate()
    if (key === 'budget') { Object.keys(o.swaps).forEach(function (d) { S.stays[d] = o.swaps[d] }); toast('Switched to better-value stays · ' + o.meta) }
    if (key === 'route') { S.dests = o.order; toast('Route re-ordered · ' + o.meta) }
    if (key === 'sunrise') {
      var ds = days().filter(function (x) { return x.dest === o.sun.dest }), target = ds[1] || ds[0], k = spotKey(target)
      S.spots[k] = (S.spots[k] || []); S.spots[k].unshift(o.sun.spot); toast(o.sun.spot + ' added to Day ' + target.n)
    }
    if (key === 'ask') { S._ask = !S._ask; render(); var ta = panel.querySelector('[data-request]'); if (ta) ta.focus(); return }
    render()
  }
  function askAi(btn) {
    var text = (S.request || '').trim()
    if (!text) { var ta = panel.querySelector('[data-request]'); if (ta) ta.focus(); return }
    btn.disabled = true; btn.textContent = 'Thinking…'
    fetch('/plan/ask', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ request: text, route: [S.pickup].concat(S.dests).concat([S.drop]).join(' → ') + ', ' + totalNights() + ' nights, ' + guests() + ' guests' }) })
      .then(function (r) { return r.json() })
      .then(function (j) { S.tips = j.tips || []; if (!S.tips.length) toast('Our travel expert will plan this for you in the quote.'); render() })
      .catch(function () { toast('Could not reach AI right now. Your request is still sent to our team.'); btn.disabled = false; btn.textContent = '✨ Get AI tips' })
  }

  function discountsHtml() {
    return '<h2 id="pb-sheet-title">🎁 Instant Discounts</h2><p class="muted small">Pick an offer and our team applies it to your final quote (terms apply).</p><div class="pb-coupons">' +
      D.coupons.map(function (c) { return '<button type="button" class="pb-coupon' + (S.coupon === c.code ? ' is-on' : '') + '" data-coupon="' + esc(c.code) + '"><strong>' + esc(c.title) + '</strong><span>Code <code>' + esc(c.code) + '</code> · till ' + esc(c.valid) + '</span></button>' }).join('') +
      '</div><button type="button" class="btn btn-outline" data-close-sheet>Close</button>'
  }
  function planPayload() {
    var ds = days()
    return {
      checkIn: S.checkIn, adults: S.adults, kids: S.kids, rooms: S.rooms, pickup: S.pickup, drop: S.drop, meal: S.meal,
      stops: S.dests.map(function (d) {
        var mine = ds.filter(function (x) { return x.dest === d })
        return { name: d, nights: S.nights[d], stay: S.stays[d] || 0, spots: mine.map(function (x) { return S.spots[spotKey(x)] || [] }) }
      }),
      cab: S.cab, cabMode: S.cabMode, coupon: S.coupon, request: S.request,
    }
  }
  function summaryText() {
    var est = estimate(), it = itinerary()
    return ['Hi Go Sanchari! I built a package on your website:',
      'Route: ' + [S.pickup].concat(S.dests).concat([S.drop]).join(' → '),
      'Dates: ' + fmt(S.checkIn) + ' → ' + fmt(checkOut()) + ' (' + totalNights() + 'N)',
      'Guests: ' + S.adults + ' adults' + (S.kids ? ', ' + S.kids + ' kids' : '') + ' · ' + S.rooms + ' rooms · ' + S.meal,
    ].concat(S.dests.map(function (d) { var s = stayFor(d); return d + ': ' + S.nights[d] + 'N' + (s ? ' · ' + s.code : '') }))
      .concat([cabByKey(S.cab) ? 'Cab: ' + cabByKey(S.cab).name : 'Cab: not needed'])
      .concat(it.map(function (x) { return 'Day ' + x.n + ': ' + x.items.join(', ') }))
      .concat(['Indicative estimate: ' + money(est.total)]).concat(S.coupon ? ['Offer: ' + S.coupon] : []).concat(S.request ? ['Request: ' + S.request] : []).join('\n')
  }
  function summaryHtml() {
    var est = estimate()
    return '<div class="pb-sum"><strong>' + esc(S.dests.join(' → ')) + '</strong><span>' + fmt(S.checkIn) + ' – ' + fmt(checkOut()) + ' · ' + totalNights() + 'N · ' + plural(guests(), 'guest') + '</span><b>' + money(est.total) + ' <small>indicative</small></b></div>' +
      (D.whatsapp ? '<a class="pb-wa" target="_blank" rel="noopener" href="https://wa.me/' + D.whatsapp + '?text=' + encodeURIComponent(summaryText()) + '">Or just chat with us on WhatsApp</a>' : '')
  }
  proceedForm.addEventListener('submit', function (e) {
    e.preventDefault()
    var f = new FormData(proceedForm), btn = proceedForm.querySelector('button'), err = proceedForm.querySelector('[data-pb-error]')
    err.hidden = true; btn.disabled = true; btn.textContent = 'Sending…'
    fetch('/plan/enquiry', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ name: f.get('name'), phone: f.get('phone'), email: f.get('email'), whatsapp_optin: !!f.get('whatsapp_optin'), turnstile: f.get('cf-turnstile-response') || '', plan: planPayload(), premium: !!(PREM && S._premiumPay) }),
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok || !res.j.ok) throw new Error(res.j.error || 'Something went wrong. Please try again.')
        if (res.j.pay) {
          S._payUrl = res.j.pay; S._payCode = res.j.code
          btn.disabled = false; btn.textContent = 'Send my package request →'
          closeSheet(); render(); toast('Request sent! Scan the QR to pay the membership fee.')
          try { localStorage.removeItem(STORE) } catch (x) {}
          return
        }
        try { localStorage.removeItem(STORE) } catch (x) {}
        location.href = res.j.redirect
      })
      .catch(function (x) {
        err.textContent = x.message; err.hidden = false; btn.disabled = false; btn.textContent = 'Send my package request →'
        if (window.turnstile) try { window.turnstile.reset() } catch (y) {}
      })
  })

  var toastEl = null, toastT = 0
  function toast(msg) {
    if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'pb-toast'; toastEl.setAttribute('role', 'status'); document.body.appendChild(toastEl) }
    toastEl.textContent = msg; toastEl.classList.add('is-on')
    clearTimeout(toastT); toastT = setTimeout(function () { toastEl.classList.remove('is-on') }, 2600)
  }

  // ---------- start ----------
  if (S.step > maxReachable()) S.step = maxReachable()
  if (S.destIdx >= S.dests.length) S.destIdx = 0
  history.replaceState({ pb: 1, step: S.step, destIdx: S.destIdx, day: S.day }, '', S.step > 1 ? '#step-' + S.step : location.pathname + location.search)
  render()
})()
