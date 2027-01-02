// Public comparison-rate display only; never changes the actual price or server calculations.
function gsPublicComparisonRate(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
  var amount = '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Math.round(value * 1.05))
  return '<span class="comparison-rate" title="Calculated comparison: 5% above the current selling rate, not a previous price."><s aria-label="Calculated comparison rate (+5%): ' + amount + '">' + amount + '</s></span>'
}

// Staff Property Finder: 20 results at a time (infinite scroll + "Load next 20") and a debounced live keyword search.
(function () {
  'use strict'
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return
  var results = document.querySelector('[data-finder-results]')
  if (!results) return
  var summary = document.querySelector('[data-finder-summary]')
  var filters = document.querySelector('[data-finder-form]')
  var keyword = document.querySelector('[data-finder-keyword]')
  var loading = null, observer = null
  function partialUrl(href) { var u = new URL(href, location.href); u.searchParams.set('partial', '1'); return u.toString() }
  function parse(html) { var box = document.createElement('div'); box.innerHTML = html; return box.querySelector('[data-finder-chunk]') }
  function watchMore() {
    if (observer) observer.disconnect()
    var more = results.querySelector('[data-finder-more]')
    if (!more || !('IntersectionObserver' in window)) return
    // Start fetching a little before the button scrolls into view.
    observer = new IntersectionObserver(function (entries) { if (entries[0].isIntersecting) loadMore(more) }, { rootMargin: '600px 0px' })
    observer.observe(more)
  }
  function loadMore(more) {
    if (loading || !more.isConnected) return
    more.textContent = 'Loading…'; more.setAttribute('aria-busy', 'true')
    var controller = new AbortController(); loading = controller
    fetch(partialUrl(more.href), { credentials: 'same-origin', signal: controller.signal })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text() })
      .then(function (html) {
        var chunk = parse(html); if (!chunk) throw new Error('Unexpected response')
        more.replaceWith.apply(more, Array.prototype.slice.call(chunk.childNodes))
        loading = null; watchMore()
      })
      .catch(function (e) { loading = null; if (e.name === 'AbortError') return; more.textContent = 'Could not load. Tap to retry'; more.removeAttribute('aria-busy') })
  }
  results.addEventListener('click', function (event) {
    var more = event.target.closest('[data-finder-more]')
    if (!more) return
    event.preventDefault(); loadMore(more)
  })
  watchMore()

  // Live keyword search: wait 400 ms after the last keystroke, cancel any request still in flight.
  if (!keyword || !filters) return
  var timer = null, lastQuery = null
  function search() {
    var params = new URLSearchParams(new FormData(filters))
    params.delete('page')
    var query = params.toString()
    if (query === lastQuery) return
    lastQuery = query
    if (loading) loading.abort()
    var controller = new AbortController(); loading = controller
    results.setAttribute('aria-busy', 'true')
    if (summary) summary.textContent = 'Searching…'
    fetch('/staff/finder?' + query + '&partial=1', { credentials: 'same-origin', signal: controller.signal })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text() })
      .then(function (html) {
        var chunk = parse(html); if (!chunk) throw new Error('Unexpected response')
        results.replaceChildren(chunk)
        if (summary) summary.textContent = chunk.dataset.summary || ''
        history.replaceState(null, '', '/staff/finder?' + query)
        loading = null; results.removeAttribute('aria-busy'); watchMore()
      })
      .catch(function (e) { if (e.name === 'AbortError') return; loading = null; lastQuery = null; results.removeAttribute('aria-busy'); if (summary) summary.textContent = 'Search failed. Press Search to try again.' })
  }
  lastQuery = (function () { var p = new URLSearchParams(new FormData(filters)); p.delete('page'); return p.toString() })()
  keyword.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(search, 400) })
  // Enter still works instantly (normal form submit); clear any pending debounce first.
  filters.addEventListener('submit', function () { clearTimeout(timer) })
})();

// Go Sanchari client script: small progressive enhancements, no framework.
// Staff quotation: combine room categories in one option ("+ Add another room category" / ×).
(function () {
  'use strict'
  document.querySelectorAll('[data-extra-rooms]').forEach(function (box) {
    var list = box.querySelector('[data-extra-room-list]'), tpl = box.querySelector('[data-extra-room-template]')
    var add = box.querySelector('[data-add-extra-room]')
    function selections() {
      var form = box.closest('form'), primary = form && form.elements['room_' + box.dataset.extraRooms]
      var selects = [primary].concat(Array.from(list.querySelectorAll('select'))).filter(Boolean)
      var selected = selects.map(function (select) { return select.value })
      selects.forEach(function (select) { Array.from(select.options).forEach(function (option) {
        option.disabled = option.value !== select.value && selected.indexOf(option.value) !== -1
      }) })
      if (add && primary) add.disabled = !Array.from(primary.options).some(function (option) { return selected.indexOf(option.value) === -1 })
    }
    var ownerForm = box.closest('form')
    if (ownerForm) ownerForm.addEventListener('change', selections)
    selections()
    // Re-price through the option's own room field (the price preview listens for its change).
    function reprice() {
      var room = box.closest('form') && box.closest('form').elements['room_' + box.dataset.extraRooms]
      if (room) room.dispatchEvent(new Event('change', { bubbles: true }))
    }
    if (add && tpl) add.addEventListener('click', function () {
      var row = tpl.content.firstElementChild.cloneNode(true)
      var used = [ownerForm.elements['room_' + box.dataset.extraRooms].value].concat(Array.from(list.querySelectorAll('select')).map(function (select) { return select.value }))
      var first = row.querySelector('select'), available = Array.from(first.options).find(function (option) { return used.indexOf(option.value) === -1 })
      if (!available) return
      first.value = available.value
      list.appendChild(row)
      selections(); first.focus()
      reprice()
    })
    box.addEventListener('click', function (event) {
      var del = event.target.closest('[data-del-extra-room]')
      if (!del) return
      del.closest('[data-extra-room]').remove()
      selections(); reprice()
    })
  })
})();
// Admin → Resort contacts: filter the resort cards instantly by location and search words.
(function () {
  'use strict'
  var root = document.querySelector('[data-contact-finder]')
  if (!root) return
  var input = root.querySelector('input[name="q"]')
  var loc = root.querySelector('select[name="location"]')
  var cards = Array.prototype.slice.call(root.querySelectorAll('.contact-card'))
  var count = root.querySelector('[data-contact-count]')
  var empty = root.querySelector('[data-contact-empty]')
  function filter() {
    var words = input.value.toLowerCase().split(/\s+/).filter(Boolean)
    var place = loc.value, shown = 0
    cards.forEach(function (card) {
      var text = card.getAttribute('data-search') || ''
      var ok = (!place || card.getAttribute('data-location') === place) && words.every(function (w) { return text.indexOf(w) !== -1 || text.indexOf(w.replace(/\D/g, '') || '\u0000') !== -1 })
      card.hidden = !ok
      if (ok) shown++
    })
    if (count) count.textContent = shown + ' of ' + cards.length + ' resorts'
    if (empty) empty.hidden = shown > 0
    var url = new URL(location.href)
    if (input.value) url.searchParams.set('q', input.value); else url.searchParams.delete('q')
    if (place) url.searchParams.set('location', place); else url.searchParams.delete('location')
    history.replaceState(null, '', url)
    // Export and "Email all shown" follow the current filter.
    root.querySelectorAll('[data-filter-link]').forEach(function (a) {
      var link = new URL(a.getAttribute('data-filter-link'), location.origin)
      if (input.value) link.searchParams.set('q', input.value)
      if (place) link.searchParams.set('location', place)
      a.setAttribute('href', link.pathname + link.search)
    })
    if (selectShown) selectShown.checked = false
  }
  var selectShown = root.querySelector('[data-select-shown]')
  if (selectShown) selectShown.addEventListener('change', function () {
    cards.forEach(function (card) {
      var box = card.querySelector('[data-contact-pick]')
      if (box) box.checked = selectShown.checked && !card.hidden
    })
  })
  input.addEventListener('input', filter)
  loc.addEventListener('change', filter)
  root.querySelector('form').addEventListener('submit', function (e) { e.preventDefault(); filter() })
})();
(function () {
  'use strict'
  var $ = function (s, r) { return (r || document).querySelector(s) }
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)) }
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] }) }
  var money = function (n) { return '₹' + Math.round(n || 0).toLocaleString('en-IN') }
  var json = function (id) { var el = document.getElementById(id); try { return el ? JSON.parse(el.textContent) : null } catch (e) { return null } }
  // Floating kids policy: scoped to this quotation option, never part of row layout.
  $$('[data-kids-policy-toggle]').forEach(function (button) {
    var panel = document.getElementById(button.getAttribute('aria-controls'));
    var room = button.closest('form').querySelector('[name="' + panel.dataset.kidsRoomSelect + '"]');
    function updateRoom() {
      $$('[data-kids-room]', panel).forEach(function (item) { item.hidden = item.dataset.kidsRoom !== room.value; });
    }
    function position() {
      var anchor = button.getBoundingClientRect(), box = panel.getBoundingClientRect();
      panel.style.left = Math.max(12, Math.min(anchor.left, window.innerWidth - box.width - 12)) + 'px';
      panel.style.top = Math.max(12, anchor.bottom + box.height + 8 <= window.innerHeight - 12 ? anchor.bottom + 8 : anchor.top - box.height - 8) + 'px';
    }
    function close(restoreFocus) {
      panel.hidden = true; button.setAttribute('aria-expanded', 'false');
      if (restoreFocus) button.focus();
    }
    button.addEventListener('click', function () {
      if (!panel.hidden) { close(false); return; }
      document.dispatchEvent(new Event('close-kids-policy'));
      updateRoom(); panel.hidden = false; button.setAttribute('aria-expanded', 'true'); position(); panel.focus();
    });
    room.addEventListener('change', function () { updateRoom(); if (!panel.hidden) position(); });
    document.addEventListener('click', function (event) { if (!panel.hidden && !panel.contains(event.target) && !button.contains(event.target)) close(false); });
    document.addEventListener('keydown', function (event) { if (!panel.hidden && event.key === 'Escape') { event.preventDefault(); close(true); } });
    document.addEventListener('close-kids-policy', function () { close(false); });
    window.addEventListener('resize', function () { if (!panel.hidden) position(); });
    window.addEventListener('scroll', function () { if (!panel.hidden) position(); }, true);
  });
  // Home AI links are fragment destinations; update the indicator on hash navigation.
  function updatePublicNav() {
    if (location.pathname !== '/') return;
    var active = location.hash === '#ai-search' ? 'ai-search' : location.hash === '#ai-insights' ? 'ai-insights' : 'home';
    $$('.area-public [data-public-nav]').forEach(function (link) {
      if (link.dataset.publicNav === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }
  updatePublicNav();
  window.addEventListener('hashchange', updatePublicNav);
  // Keep native details/tap behavior; enhance only desktop pointer and keyboard access.
  var destinationsDropdown = $('.area-public .destinations-dropdown');
  if (destinationsDropdown) {
    var desktopDestinations = window.matchMedia('(min-width: 1100px) and (hover: hover) and (pointer: fine)');
    destinationsDropdown.addEventListener('mouseenter', function () {
      if (desktopDestinations.matches) destinationsDropdown.open = true;
    });
    destinationsDropdown.addEventListener('mouseleave', function () {
      if (desktopDestinations.matches && !(destinationsDropdown.contains(document.activeElement) && document.activeElement.matches(':focus-visible'))) destinationsDropdown.open = false;
    });
    destinationsDropdown.addEventListener('focusin', function () {
      if (desktopDestinations.matches) destinationsDropdown.open = true;
    });
    destinationsDropdown.addEventListener('focusout', function (event) {
      if (desktopDestinations.matches && !destinationsDropdown.contains(event.relatedTarget)) destinationsDropdown.open = false;
    });
    destinationsDropdown.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') destinationsDropdown.open = false;
    });
  }
  function post(url, data) {
    var body = new URLSearchParams()
    Object.keys(data || {}).forEach(function (k) { if (data[k] != null) body.append(k, data[k]) })
    return fetch(url, { method: 'POST', body: body, headers: { Accept: 'application/json' }, credentials: 'same-origin' }).then(function (r) { return r.json() })
  }

  // Availability check: show only the chosen property's room categories.
  $$('[data-property-rooms]').forEach(function (sel) {
    function update() {
      $$('[data-rooms-for]').forEach(function (b) {
        var on = b.getAttribute('data-rooms-for') === sel.value
        b.hidden = !on
        $$('input', b).forEach(function (i) { i.disabled = !on })
      })
    }
    sel.addEventListener('change', update)
    update()
  })

  // Auto-submit selects
  $$('select.autosubmit').forEach(function (s) { s.addEventListener('change', function () { s.form && s.form.submit() }) })
  // Print buttons (CSP blocks inline handlers)
  $$('[data-print]').forEach(function (b) { b.addEventListener('click', function () { window.print() }) })

  // Disable submit buttons on submit to avoid double posts
  $$('form').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      var b = e.submitter
      if (b && b.tagName === 'BUTTON' && (f.getAttribute('method') || '').toLowerCase() === 'post') setTimeout(function () { b.disabled = true }, 0)
    })
  })

  // ---------- Gallery lightbox (every [data-gallery] block is its own set) ----------
  var box, set = [], idx = 0
  function show(list, i) {
    set = list
    idx = (i + set.length) % set.length
    if (!box) {
      box = document.createElement('div')
      box.className = 'lightbox'
      box.innerHTML = '<img alt=""><button class="lb-close" aria-label="Close">×</button><button class="lb-prev" aria-label="Previous">‹</button><button class="lb-next" aria-label="Next">›</button><button class="lb-share" type="button">Share photo</button>'
      document.body.appendChild(box)
      box.addEventListener('click', function (e) {
        if (e.target.classList.contains('lb-share')) sharePhoto(e.target)
        else if (e.target.classList.contains('lb-prev')) show(set, idx - 1)
        else if (e.target.classList.contains('lb-next')) show(set, idx + 1)
        else if (e.target.tagName !== 'IMG') { box.remove(); box = null }
      })
    }
    $('img', box).src = set[idx].href
    preparePhoto(set[idx].href)
  }
  // Share the photo itself (WhatsApp etc. on phones) when the browser can share files; otherwise share its link.
  var photoFile = null
  function preparePhoto(href) {
    photoFile = null
    if (!navigator.canShare || !window.fetch || !/Mobi|Android|iPhone/i.test(navigator.userAgent)) return
    fetch(href).then(function (r) { return r.ok ? r.blob() : null }).then(function (b) {
      if (!b || !box || $('img', box).src !== new URL(href, location.href).href) return
      var ext = (b.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg')
      var f = new File([b], 'photo-' + (idx + 1) + '.' + ext, { type: b.type || 'image/jpeg' })
      if (navigator.canShare({ files: [f] })) photoFile = f
    }).catch(function () {})
  }
  function sharePhoto(btn) {
    var title = (document.querySelector('h1') || {}).textContent || document.title
    var canonical = document.querySelector('link[rel="canonical"]'), page = canonical ? canonical.href : location.href.split('#')[0]
    if (photoFile) return navigator.share({ files: [photoFile], title: title, text: title + ' · ' + page }).catch(function () {})
    shareOrCopy(btn, { url: new URL(set[idx].href, location.href).href, title: title })
  }
  document.addEventListener('keydown', function (e) {
    if (!box) return
    if (e.key === 'Escape') { box.remove(); box = null }
    if (e.key === 'ArrowLeft') show(set, idx - 1)
    if (e.key === 'ArrowRight') show(set, idx + 1)
  })
  $$('[data-gallery]').forEach(function (gal) {
    var links = $$('[data-full]', gal)
    links.forEach(function (a, i) { a.addEventListener('click', function (e) { e.preventDefault(); show(links, i) }) })
  })

  // ---------- Maps (Leaflet, loaded with defer) ----------
  window.addEventListener('load', function () {
    if (!window.L) return
    var tiles = function (m) { L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 18 }).addTo(m) }
    var pm = document.getElementById('prop-map')
    if (pm) {
      var lat = +pm.dataset.lat, lng = +pm.dataset.lng
      var m = L.map(pm, { scrollWheelZoom: false }).setView([lat, lng], 13); tiles(m)
      // Guests see the area only (rounded coordinates), drawn as a circle instead of a pin.
      if (pm.dataset.approx) L.circle([lat, lng], { radius: 1200, color: '#0f766e', fillOpacity: 0.15 }).addTo(m).bindPopup(esc(pm.dataset.name) + '<br>Approximate area')
      else L.marker([lat, lng]).addTo(m).bindPopup(esc(pm.dataset.name))
    }
    var rm = document.getElementById('results-map')
    if (rm) {
      var pts = json('map-data') || []
      var m2 = L.map(rm).setView([10.5, 76.5], 7); tiles(m2)
      var bounds = []
      pts.forEach(function (p) {
        L.marker([p.lat, p.lng]).addTo(m2).bindPopup('<a href="' + esc(p.href) + '"><strong>' + esc(p.name) + '</strong></a><br>' + esc(p.price) + ' / night')
        bounds.push([p.lat, p.lng])
      })
      if (bounds.length) m2.fitBounds(bounds, { padding: [30, 30], maxZoom: 12 })
    }
    var pin = document.getElementById('pin-map')
    if (pin) {
      var la = $('#lat'), ln = $('#lng')
      var m3 = L.map(pin).setView([+pin.dataset.lat, +pin.dataset.lng], la.value ? 13 : 8); tiles(m3)
      var mk = la.value ? L.marker([+la.value, +ln.value]).addTo(m3) : null
      var mu = document.getElementById('map-url')
      if (mu) mu.addEventListener('change', function () {
        var v = mu.value, mm = v.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || v.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || v.match(/[?&](?:q|ll|query|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/)
        if (!mm) return
        la.value = (+mm[1]).toFixed(6); ln.value = (+mm[2]).toFixed(6)
        var ll = [+la.value, +ln.value]
        if (mk) mk.setLatLng(ll); else mk = L.marker(ll).addTo(m3)
        m3.setView(ll, 14)
      })
      m3.on('click', function (e) {
        la.value = e.latlng.lat.toFixed(6); ln.value = e.latlng.lng.toFixed(6)
        if (mk) mk.setLatLng(e.latlng); else mk = L.marker(e.latlng).addTo(m3)
      })
    }
    charts()
  })

  // ---------- Availability calendar ----------
  var cal = $('.avail-cal')
  if (cal) {
    var full = {}; (json('full-dates') || []).forEach(function (d) { full[d] = 1 })
    var start = new Date(cal.dataset.from + 'T00:00:00Z')
    var today = cal.dataset.from
    var html = ''
    for (var mo = 0; mo < (+cal.dataset.months || 2); mo++) {
      var first = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + mo, 1))
      var days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
      html += '<div class="mcal"><table><caption>' + first.toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) + '</caption><tr>' + ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(function (d) { return '<th>' + d + '</th>' }).join('') + '</tr><tr>'
      for (var b = 0; b < first.getUTCDay(); b++) html += '<td></td>'
      for (var d = 1; d <= days; d++) {
        var iso = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), d)).toISOString().slice(0, 10)
        var cls = iso < today ? 'past' : full[iso] ? 'full' : ''
        html += '<td class="' + cls + '" title="' + (full[iso] ? 'Fully booked' : '') + '">' + d + '</td>'
        if ((first.getUTCDay() + d) % 7 === 0) html += '</tr><tr>'
      }
      html += '</tr></table></div>'
    }
    cal.innerHTML = html
  }

  // ---------- Booking box live price ----------
  var bf = $('form[data-price-url]')
  if (bf) {
    var box2 = $('.price-box', bf)
    var timer
    function refresh() {
      clearTimeout(timer)
      timer = setTimeout(function () {
        var fd = new FormData(bf)
        var enq = $('[data-enquiry-link]', bf)
        if (enq) {
          var u = new URL(enq.href, location.href)
          ;['checkIn', 'checkOut'].forEach(function (k) { if (fd.get(k)) u.searchParams.set(k, fd.get(k)) })
          u.searchParams.set('adults', fd.get('adults') || 2)
          enq.href = u.pathname + u.search
        }
        if (!fd.get('check_in') || !fd.get('check_out')) return
        post(bf.dataset.priceUrl, { room: fd.get('room'), checkIn: fd.get('check_in'), checkOut: fd.get('check_out'), rooms: fd.get('rooms'), adults: fd.get('adults'), children: fd.get('children') }).then(function (p) {
          if (p.errors && p.errors.length) { box2.innerHTML = '<span class="error small">' + esc(p.errors[0]) + '</span>'; return }
          box2.innerHTML = '<div class="muted small">Estimated price (confirmed in your quote)</div><table class="breakdown"><tr><td>' + p.nights + ' night' + (p.nights > 1 ? 's' : '') + ' × ' + p.roomsCount + ' room' + (p.roomsCount > 1 ? 's' : '') + '</td><td>' + gsPublicComparisonRate(p.roomCharges != null ? p.roomCharges : p.subtotal) + money(p.roomCharges != null ? p.roomCharges : p.subtotal) + '</td></tr>' +
            (p.extraGuests && p.extraGuests.total ? '<tr><td>Extra guests (' + [p.extraGuests.extraAdults ? p.extraGuests.extraAdults + ' adult' + (p.extraGuests.extraAdults > 1 ? 's' : '') : '', p.extraGuests.extraChildren ? p.extraGuests.extraChildren + ' child' + (p.extraGuests.extraChildren > 1 ? 'ren' : '') : ''].filter(Boolean).join(' + ') + ')</td><td>' + money(p.extraGuests.total) + '</td></tr>' : '') +
            (p.discount ? '<tr><td>Discount</td><td>− ' + money(p.discount) + '</td></tr>' : '') +
            '<tr><td>GST (' + p.taxRate + '%)</td><td>' + money(p.taxes) + '</td></tr><tr class="total"><td>Total</td><td>' + money(p.total) + '</td></tr></table>'
        }).catch(function () { box2.textContent = '' })
      }, 250)
    }
    $$('input,select', bf).forEach(function (i) { i.addEventListener('change', refresh) })
    var ci = $('input[name=check_in]', bf), co = $('input[name=check_out]', bf)
    ci.addEventListener('change', function () {
      if (ci.value && (!co.value || co.value <= ci.value)) { var d = new Date(ci.value + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); co.value = d.toISOString().slice(0, 10) }
      co.min = ci.value
    })
    refresh()
    var wantRoom = new URLSearchParams(location.search).get('room')
    if (wantRoom && $('#room-select option[value="' + wantRoom.replace(/\D/g, '') + '"]')) { $('#room-select').value = wantRoom; refresh(); $('#book').scrollIntoView() }
    $$('[data-pick-room]').forEach(function (b) {
      b.addEventListener('click', function () { $('#room-select').value = b.dataset.pickRoom; refresh(); $('#book').scrollIntoView({ behavior: 'smooth' }) })
    })
  }

  // ---------- Property Q&A ----------
  var qa = $('[data-qa]')
  if (qa) {
    var log = $('.qa-log', qa), qf = $('.qa-form', qa), hf = $('.qa-handoff', qa)
    qf.addEventListener('submit', function (e) {
      e.preventDefault()
      var q = qf.q.value.trim(); if (!q || qf.querySelector('button').disabled) return
      qf.querySelector('button').disabled = true
      log.insertAdjacentHTML('beforeend', '<div class="msg msg-guest">' + esc(q) + '</div><div class="msg msg-ai typing">…</div>')
      log.scrollTop = log.scrollHeight
      qf.q.value = ''
      post(qa.dataset.qa, { q: q }).then(function (r) {
        var t = $('.typing', log); t.classList.remove('typing'); t.textContent = r.answer || r.error || 'Sorry, something went wrong.'
        if (Array.isArray(r.sources) && r.sources.length) {
          var refs = document.createElement('div'); refs.className = 'small muted'; refs.textContent = 'External sources (please verify): '
          r.sources.slice(0, 6).forEach(function (value, index) {
            try {
              var url = new URL(value)
              if (url.protocol !== 'https:' || url.username || url.password) return
              var link = document.createElement('a'); link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = '[' + (index + 1) + '] ' + url.hostname + ' '; refs.appendChild(link)
            } catch (e) {}
          })
          t.appendChild(refs)
          if (typeof r.searchSuggestions === 'string' && r.searchSuggestions) {
            // Provider HTML is isolated, never inserted into the parent document or allowed scripts.
            var suggestions = document.createElement('iframe'); suggestions.title = 'Google Search suggestions'; suggestions.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox'); suggestions.setAttribute('referrerpolicy', 'no-referrer'); suggestions.style.cssText = 'width:100%;max-width:100%;height:100px;border:0'; suggestions.srcdoc = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src https://www.gstatic.com data:; form-action \'none\'; base-uri \'none\'">' + r.searchSuggestions; t.appendChild(suggestions)
          }
        }
        if (r.handoff) { hf.hidden = false; hf.message.value = 'Question from property page: ' + q }
        log.scrollTop = log.scrollHeight
      }).catch(function () { var t = $('.typing', log); if (t) { t.classList.remove('typing'); t.textContent = 'Sorry, please try again.' } }).finally(function () { qf.querySelector('button').disabled = false })
    })
  }

  // ---------- Help chat (Durable Object WebSocket) ----------
  var chat = $('[data-chat]')
  if (chat) {
    var clog = $('.chat-log', chat), cf = $('.chat-form', chat), contact = $('.chat-contact', chat)
    var room = null
    try { room = localStorage.getItem('gs_chat_room') } catch (e) {}
    if (!room) { room = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)).replace(/[^a-zA-Z0-9-]/g, ''); try { localStorage.setItem('gs_chat_room', room) } catch (e) {} }
    var ws, queue = [], retries = 0
    function line(l) {
      $$('.typing', clog).forEach(function (t) { t.remove() })
      var who = l.from === 'staff' ? (l.name || 'Go Sanchari team') : l.from === 'ai' ? 'Assistant' : ''
      clog.insertAdjacentHTML('beforeend', '<div class="msg msg-' + esc(l.from) + '">' + esc(l.text) + (who ? '<div class="muted small">' + esc(who) + '</div>' : '') + '</div>')
      clog.scrollTop = clog.scrollHeight
    }
    function connect() {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/chat/ws?room=' + encodeURIComponent(room))
      ws.onopen = function () { retries = 0; queue.splice(0).forEach(function (m) { ws.send(m) }) }
      ws.onmessage = function (ev) {
        var m = JSON.parse(ev.data)
        if (m.type === 'hello') { m.history.forEach(line); if (m.mode === 'human') $('[data-handoff]', chat).hidden = true }
        if (m.type === 'line') { line(m.line); if (m.mode === 'human') $('[data-handoff]', chat).hidden = true }
        if (m.type === 'typing') clog.insertAdjacentHTML('beforeend', '<div class="msg msg-ai typing">typing…</div>')
        if (m.type === 'need_contact') {
          if (chat.dataset.phone && !m.error) send({ type: 'handoff', name: chat.dataset.name, phone: chat.dataset.phone })
          else { contact.hidden = false; if (m.error) alert(m.error) }
        }
      }
      ws.onclose = function () { if (retries++ < 5) setTimeout(connect, 1000 * retries) }
    }
    function send(obj) { var s = JSON.stringify(obj); if (ws && ws.readyState === 1) ws.send(s); else queue.push(s) }
    connect()
    cf.addEventListener('submit', function (e) { e.preventDefault(); var t = cf.text.value.trim(); if (t) { send({ type: 'msg', text: t }); cf.text.value = '' } })
    $('[data-handoff]', chat).addEventListener('click', function () {
      if (chat.dataset.phone) send({ type: 'handoff', name: chat.dataset.name, phone: chat.dataset.phone })
      else contact.hidden = false
    })
    contact.addEventListener('submit', function (e) { e.preventDefault(); send({ type: 'handoff', name: contact.elements.name.value, phone: contact.elements.phone.value }); contact.hidden = true })
  }

  // ---------- Staff/admin AI buttons ----------
  $$('[data-ai-post]').forEach(function (b) {
    b.addEventListener('click', function (e) {
      e.preventDefault()
      var old = b.textContent; b.disabled = true; b.textContent = 'Working…'
      post(b.dataset.aiPost, {}).then(function (r) {
        b.disabled = false; b.textContent = old
        if (r.error) { alert(r.error); return }
        if (b.dataset.fill) { var t = $(b.dataset.fill); t.value = r.text; t.focus() }
        if (b.dataset.target) { var el = $(b.dataset.target); el.textContent = r.text; el.classList.add('translation') }
      }).catch(function () { b.disabled = false; b.textContent = old; alert('Something went wrong') })
    })
  })
  $$('.template-pick').forEach(function (s) {
    s.addEventListener('change', function () { if (s.value) { var t = $('#reply-text'); t.value = s.value; t.focus(); s.value = '' } })
  })
  var descBtn = $('[data-ai-desc]')
  if (descBtn) descBtn.addEventListener('click', function () {
    var f = $('#prop-form'); var old = descBtn.textContent; descBtn.disabled = true; descBtn.textContent = 'Writing…'
    post(descBtn.dataset.aiDesc, { name: f.elements.name.value, type: f.elements.type.value, destination: f.elements.destination.value, points: $('#desc-points').value }).then(function (r) {
      descBtn.disabled = false; descBtn.textContent = old
      if (r.error) return alert(r.error)
      $('#desc-en').value = r.en; if (r.ml) $('#desc-ml').value = r.ml
    })
  })
  // Property "Import with AI": notes + files + website link, AI fills the editor fields (staff review, then save).
  // Fields staff already filled are kept unless "Also replace values I already filled" is ticked; every AI-filled
  // field gets a small "AI · source" badge until staff edit it.
  var qfBtn = $('[data-ai-extract]')
  var qfForm = $('#prop-form')
  var QF_SRC = { notes: 'your notes', file: 'file', website: 'website' }
  function qfUnmark(box) {
    box.classList.remove('qf-filled')
    var b = $('.qf-src', box)
    if (b && b.parentNode) b.parentNode.removeChild(b)
  }
  if (qfBtn && qfForm) {
    var qfNew = /\/new$/.test(qfForm.getAttribute('action') || '')
    $$('input, select, textarea', qfForm).forEach(function (el) { el.dataset.qfInit = el.type === 'checkbox' || el.type === 'radio' ? (el.checked ? '1' : '') : el.value })
    var qfClear = function (e) {
      if (!e.isTrusted) return
      var box = e.target.closest('.qf-filled')
      if (box) qfUnmark(box)
    }
    qfForm.addEventListener('input', qfClear); qfForm.addEventListener('change', qfClear)
  }
  function qfPhotoSync() {
    var out = $('#qf-photo-urls')
    if (!out) return
    var urls = $$('#qf-photo-grid input:checked').map(function (x) { return x.value })
    out.value = urls.length ? JSON.stringify(urls) : ''
  }
  function qfPhotos(list) {
    var box = $('#qf-photos'), grid = $('#qf-photo-grid')
    if (!box) return
    if (!list || !list.length) { box.hidden = true; grid.innerHTML = ''; qfPhotoSync(); return }
    grid.innerHTML = list.map(function (u, i) {
      return '<label class="qf-photo"><input type="checkbox" value="' + esc(u) + '"><img src="' + esc(u) + '" alt="Website photo ' + (i + 1) + '" loading="lazy" referrerpolicy="no-referrer"></label>'
    }).join('')
    // Broken or blocked images are hidden so staff only see what can be imported.
    $$('img', grid).forEach(function (img) { img.addEventListener('error', function () { var l = img.closest('.qf-photo'); if (l) l.hidden = true; var c = l && $('input', l); if (c) c.checked = false; qfPhotoSync() }) })
    box.hidden = false
    qfPhotoSync()
  }
  document.addEventListener('change', function (e) { if (e.target.closest && e.target.closest('#qf-photo-grid')) qfPhotoSync() })
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-qf-photos-all],[data-qf-photos-none]')
    if (!btn) return
    var on = btn.hasAttribute('data-qf-photos-all')
    $$('#qf-photo-grid .qf-photo').forEach(function (l) { var c = $('input', l); if (c) c.checked = on && !l.hidden })
    qfPhotoSync()
  })
  if (qfBtn) qfBtn.addEventListener('click', function () {
    var f = qfForm, st = $('#qf-status'), text = $('#qf-text').value.trim(), docIn = $('#qf-doc'), docs = docIn ? Array.prototype.slice.call(docIn.files) : []
    var urlIn = $('#qf-url'), url = urlIn ? urlIn.value.trim() : '', careful = $('#qf-careful'), ow = $('#qf-overwrite'), overwrite = !!(ow && ow.checked)
    if (text.length < 20 && !docs.length && !url) { st.textContent = 'Paste a few lines about the property, attach a file, or give the resort’s website link.'; return }
    if (docs.length > 10) { st.textContent = 'Please attach at most 10 files at a time.'; return }
    var old = qfBtn.textContent; qfBtn.disabled = true; qfBtn.textContent = url ? 'Reading the website… (up to a minute)' : 'Reading… (up to a minute)'; st.textContent = ''
    var fd = new FormData(); fd.append('text', text); docs.forEach(function (d) { fd.append('doc', d) })
    if (url) fd.append('url', url)
    if (careful && careful.checked) fd.append('careful', '1')
    fetch(qfBtn.dataset.aiExtract, { method: 'POST', body: fd, headers: { Accept: 'application/json' }, credentials: 'same-origin' }).then(function (res) { return res.json() }).then(function (r) {
      qfBtn.disabled = false; qfBtn.textContent = old
      if (r.error) { st.textContent = r.error; return }
      $$('.qf-filled', f).forEach(qfUnmark)
      var n = 0, kept = [], srcs = r.sources || {}, carry = {}, carried = 0
      // The wizard's first step names some fields differently.
      var ALIAS = { themes: 'best_for' }
      Object.keys(r.fields || {}).forEach(function (k) {
        var name = $('[name="' + k + '"]', f) || !ALIAS[k] ? k : ALIAS[k]
        if (!$('[name="' + name + '"]', f)) { carry[k] = r.fields[k]; carried++; return }
        var res = fillField(f, name, r.fields[k], { overwrite: overwrite, isNew: qfNew, src: srcs[k] })
        if (res === 'filled') n++; else if (res === 'kept') kept.push(fieldLabel(f, name))
      })
      // Details with no field on this page (wizard step 1) are saved with the property.
      var carryIn = $('#qf-fields')
      if (carryIn) carryIn.value = carried ? JSON.stringify(carry) : ''
      var rooms = r.rooms || [], seasons = r.seasons || []
      var fromWeb = function (x) { return x.src === 'website' }
      // New property: rooms go straight into the room category blocks — except website-only rates, which wait for a tick.
      var blocks = $('#new-rooms'), listed = rooms
      if (blocks && rooms.length) {
        rooms.filter(function (x) { return !fromWeb(x) }).forEach(function (room, i) {
          var b = $$('.new-room', blocks)[i] || addRoomBlock()
          var idx = b.dataset.idx
          Object.keys(room).forEach(function (k) { if (k !== 'src') fillField(f, 'nr' + idx + '_' + k, room[k], { overwrite: overwrite, isNew: true, src: room.src }) })
        })
        listed = rooms.filter(fromWeb)
      }
      $('#qf-rooms').value = listed.length ? JSON.stringify(listed) : ''
      $('#qf-seasons').value = seasons.length ? JSON.stringify(seasons) : ''
      var box = $('#qf-extra'), list = $('#qf-extra-list'), apply = $('#qf-apply-extra')
      var tag = function (x) { return fromWeb(x) ? ' <span class="pill pill-warn">from website — please verify</span>' : '' }
      var webRates = listed.some(fromWeb) || seasons.some(fromWeb)
      if (listed.length || seasons.length) {
        list.innerHTML = (listed.length ? '<strong>Room categories found:</strong><ul>' + listed.map(function (x) {
          return '<li>' + esc(x.name) + (x.units ? ' · ' + esc(x.units) + ' room(s)' : '') + (x.capacity ? ' · sleeps ' + esc(x.capacity) : '') + (x.base_rate ? ' · ' + money(+x.base_rate) : '') + (x.weekend_rate ? ' / ' + money(+x.weekend_rate) + ' wknd' : '') + tag(x) + '</li>'
        }).join('') + '</ul>' : '') + (seasons.length ? '<strong>Seasons found:</strong><ul>' + seasons.map(function (x) {
          return '<li>' + esc(x.name) + ' · ' + esc(x.start_date) + ' to ' + esc(x.end_date) + ' · ' + Object.keys(x.rates).map(function (k) { return esc(k) + ' ' + money(x.rates[k]) }).join(', ') + tag(x) + '</li>'
        }).join('') + '</ul>' : '') + (webRates ? '<p class="muted small">Website rates are often old or rack rates. Check them, then tick the box to add them.</p>' : '')
        if (apply) apply.checked = !webRates
        box.hidden = false
      } else box.hidden = true
      qfPhotos(r.website && r.website.images)
      var parts = []
      parts.push(n ? 'Filled ' + n + ' field(s) — highlighted in yellow with where each came from. Please check them, then press Save.' : 'Could not find new details to fill.')
      if (carried && carryIn && !$('#basics')) parts.push(carried + ' more detail(s) (address, dining, policies, contacts…) will be saved with the property — check them later in the full property editor.')
      if (kept.length) parts.push('Kept ' + kept.length + ' field(s) you had already filled (AI suggested something different): ' + kept.slice(0, 6).join(', ') + (kept.length > 6 ? '…' : '') + '. Tick “Also replace values I already filled” to use the AI values.')
      if (r.website) parts.push('Read ' + r.website.pages.length + ' page(s) of the website' + (r.website.images.length ? ', found ' + r.website.images.length + ' photo(s) below.' : '.'))
      if (r.warning) parts.push(r.warning)
      st.textContent = parts.join(' ')
      var first = $('.qf-filled', f); if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }).catch(function () { qfBtn.disabled = false; qfBtn.textContent = old; st.textContent = 'Something went wrong. Please try again.' })
  })
  function fieldLabel(f, k) {
    var el = $('[name="' + k + '"]', f), box = el && (el.closest('.field') || el.closest('label'))
    var l = box && $('label, .label, span', box)
    return ((l && l.textContent) || k).replace(/\s+/g, ' ').trim().slice(0, 40)
  }
  function markFilled(el, src) {
    var box = el.closest('.field') || el.closest('label') || el
    box.classList.add('qf-filled')
    // Tick boxes (facility tiles, amenities) only get the highlight: a badge would cover the tile.
    if (box === el || el.type === 'checkbox' || el.type === 'radio') return
    var b = $('.qf-src', box)
    if (!b) { b = document.createElement('span'); b.className = 'qf-src'; box.appendChild(b) }
    b.textContent = 'AI' + (src && QF_SRC[src] ? ' · ' + QF_SRC[src] : '')
  }
  // Returns 'filled', 'kept' (a value staff already gave was left alone) or false (nothing to do).
  function fillField(f, k, v, o) {
    o = o || {}
    var els = $$('[name="' + k + '"]', f), result = false
    var untouched = function (el) { return (el.type === 'checkbox' ? (el.checked ? '1' : '') : el.value) === (el.dataset.qfInit || '') }
    var mayReplace = function (el) { return o.overwrite || (o.isNew && untouched(el)) }
    els.forEach(function (el) {
      var hit = false
      if (el.type === 'file' || el.type === 'hidden') return
      if (el.type === 'checkbox') {
        if (Array.isArray(v)) { if (v.indexOf(el.value) >= 0 && !el.checked) { el.checked = true; hit = true } }
        else if (typeof v === 'boolean' && el.checked !== v) { if (mayReplace(el)) { el.checked = v; hit = true } else if (result !== 'filled') result = 'kept' }
      } else if (el.tagName === 'SELECT') {
        if (el.value !== String(v) && $$('option', el).some(function (op) { return op.value === String(v) })) {
          if (el.value === '' || mayReplace(el)) { el.value = String(v); hit = true } else if (result !== 'filled') result = 'kept'
        }
      } else if ((typeof v === 'string' || typeof v === 'number') && v !== '' && el.value.trim() !== String(v).trim()) {
        if (!el.value.trim() || o.overwrite) { el.value = String(v); hit = true } else if (result !== 'filled') result = 'kept'
      }
      if (hit) { result = 'filled'; markFilled(el, o.src); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })) }
    })
    return result
  }
  // ---------- Staff AI assistant ----------
  var asBox = $('[data-assistant]')
  if (asBox) (function () {
    var log = $('#as-log'), formEl = $('#as-form'), q = $('#as-q'), KEY = 'gs-assistant'
    var state = { history: [], need: null, turns: [] }
    try { state = JSON.parse(sessionStorage.getItem(KEY)) || state } catch (e) {}
    var save = function () { try { sessionStorage.setItem(KEY, JSON.stringify(state)) } catch (e) {} }
    var fmt = function (t) { return esc(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/^\s*[-*•]\s+/gm, '• ') }
    var needForm = $('#as-need')
    function fillNeed() {
      var n = state.need
      if (!needForm || !n || n.intent === 'property_info') { if (needForm) needForm.hidden = true; return }
      needForm.hidden = false
      needForm.elements.destination.value = n.destination || ''
      needForm.elements.checkIn.value = n.checkIn || ''
      needForm.elements.checkOut.value = n.checkOut || ''
      needForm.elements.adults.value = n.adults || n.guests || ''
      needForm.elements.children.value = n.children || ''
      needForm.elements.priceMax.value = n.priceMax || ''
    }
    // Date bar: moving the check-in keeps the stay length; a check-out before it (or months later) is corrected.
    var nightsOf = function (a, b) { return a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 86400000) : 0 }
    var plusDays = function (d, n) { var x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
    if (needForm) {
      var lastIn = ''
      needForm.elements.checkIn.addEventListener('focus', function () { lastIn = needForm.elements.checkIn.value })
      needForm.elements.checkIn.addEventListener('change', function () {
        var el = needForm.elements, len = nightsOf(lastIn, el.checkOut.value)
        if (el.checkIn.value && (!el.checkOut.value || el.checkOut.value <= el.checkIn.value || nightsOf(el.checkIn.value, el.checkOut.value) > 30))
          el.checkOut.value = plusDays(el.checkIn.value, len > 0 && len <= 30 ? len : 1)
        lastIn = el.checkIn.value
      })
    }
    if (needForm) needForm.addEventListener('submit', function (e) {
      e.preventDefault()
      var stay = nightsOf(needForm.elements.checkIn.value, needForm.elements.checkOut.value)
      if (stay > 30 && !window.confirm('That is a ' + stay + '-night stay (' + needForm.elements.checkIn.value + ' → ' + needForm.elements.checkOut.value + '). Is that right?')) return
      var el = needForm.elements, n = Object.assign({}, state.need || {}, {
        destination: el.destination.value, checkIn: el.checkIn.value, checkOut: el.checkOut.value,
        adults: +el.adults.value || undefined, children: +el.children.value || 0, priceMax: +el.priceMax.value || undefined,
      })
      var label = [n.destination || 'Any destination', n.checkIn && n.checkOut ? n.checkIn + ' → ' + n.checkOut : '', n.adults ? (n.adults + (n.children || 0)) + ' guests' : '', n.priceMax ? 'max ' + money(n.priceMax) + '/room' : ''].filter(Boolean).join(' · ')
      ask('Updated: ' + label, n)
    })
    function card(o, d, best) {
      var qs = function (l) { return new URLSearchParams({ property: o.id, room: l.roomId, checkIn: d.checkIn, checkOut: d.checkOut, guests: l.count * l.capacity }).toString() }
      var main = o.lines.slice().sort(function (a, b) { return b.count * b.capacity - a.count * a.capacity })[0]
      return '<div class="card as-card' + (o.fits ? '' : ' as-nofit') + (best ? ' as-best' : '') + '">' + (best ? '<span class="pill pill-best">Best match</span>' : '') +
        '<div class="row-between"><strong><a href="/staff/rooms/' + o.id + '">' + esc(o.name) + '</a></strong><span class="muted small">' + esc(o.type) + ' · ' + esc(o.destination) + (o.rating ? ' · ★ ' + o.rating.toFixed(1) : '') + '</span></div>' +
        (o.fits ? '<ul class="small as-lines">' + o.lines.map(function (l) {
          return '<li>' + l.count + ' × ' + esc(l.room) + ' <span class="muted">(' + l.guests + ' guests' + (l.includedGuests < l.capacity ? '; rate covers ' + l.includedGuests + ', max ' + l.capacity + ' each' : '') + ')</span> — ' + (l.guestPerNight == null ? '<span class="err">guest rate not set</span>' : 'guest ' + money(l.guestPerNight) + '/night') +
            (l.extraGuests ? ' + <strong>' + l.extraGuests + ' extra guest' + (l.extraGuests > 1 ? 's' : '') + ' ' + money(l.extraCharge) + '</strong>' : '') +
            (l.staffPerNight ? ' · <span class="internal">staff ' + money(l.staffPerNight) + '</span>' : '') +
            (l.netPerNight ? ' · <span class="internal">net ' + money(l.netPerNight) + '</span>' : '') +
            (l.seasons.length ? ' <span class="pill pill-kind-special">' + esc(l.seasons.join(', ')) + '</span>' : '') + '</li>'
        }).join('') + '</ul>' : '<p class="small err">Not enough for the whole group — up to ' + o.maxSleeps + ' guests with the ' + o.freeRooms + ' free rooms.</p>') +
        (o.fits ? '<div class="as-totals">' + (o.guestTotal == null
          ? '<span>Guest total <strong>not set</strong> <span class="muted small">no website rate for these dates — quote from the staff rate</span></span>'
          : '<span>Guest total <strong>' + money(o.guestTotal) + '</strong> <span class="muted small">incl. GST ' + money(o.gst) + '</span></span>') +
          (o.staffTotal ? '<span class="internal">Staff total ' + money(o.staffTotal) + '</span>' : '') +
          (o.netTotal ? '<span class="internal">Net total ' + money(o.netTotal) + '</span>' : '') + '</div>' : '') +
        (o.minNightsIssue ? '<p class="small err">' + esc(o.minNightsIssue) + '</p>' : '') +
        '<div class="row wrap-row">' + (o.fits && main ? '<a class="btn btn-sm" href="/staff/quotes/new?' + qs(main) + '">Start quote</a>' : '') +
        '<a class="btn btn-sm btn-outline" href="/staff/rooms/' + o.id + '">Rooms & photos</a><a class="btn btn-sm btn-outline" href="/stay/' + esc(o.slug) + '" target="_blank" rel="noopener">Guest page</a></div></div>'
    }
    function render(turn) {
      var h = '<div class="msg msg-staff">' + esc(turn.q) + '</div>'
      if (turn.error) return h + '<div class="msg msg-bot err">' + esc(turn.error) + '</div>'
      h += '<div class="msg msg-bot"><div class="as-answer">' + fmt(turn.answer || '') + '</div>'
      if (turn.dates) h += '<div class="muted small">' + turn.dates.guests + ' guests · ' + turn.dates.nights + ' night(s) · ' + turn.dates.checkIn + ' → ' + turn.dates.checkOut + (turn.dates.assumed ? ' (dates assumed)' : '') + '</div>'
      if (turn.options && turn.options.length) {
        var bestIdx = turn.options.findIndex(function (o) { return o.fits && !o.minNightsIssue })
        if (bestIdx < 0) bestIdx = turn.options.findIndex(function (o) { return o.fits })
        h += '<div class="as-cards">' + turn.options.map(function (o, i) { return card(o, turn.dates, i === bestIdx) }).join('') + '</div>'
      }
      return h + '</div>'
    }
    function draw() {
      var hint = $('.as-hint', log)
      $$('.msg', log).forEach(function (m) { m.remove() })
      if (hint) hint.hidden = state.turns.length > 0
      log.insertAdjacentHTML('beforeend', state.turns.map(render).join(''))
      var last = $$('.msg-staff', log).pop(); if (last) last.scrollIntoView({ block: 'start' })
      fillNeed()
    }
    function ask(text, edited) {
      var btn = $('button', formEl); btn.disabled = true; btn.textContent = 'Thinking…'
      var pending = { q: text, answer: 'Searching our properties and calculating prices…' }
      state.turns.push(pending); draw()
      fetch(asBox.dataset.assistant, { method: 'POST', headers: { 'content-type': 'application/json', Accept: 'application/json' }, credentials: 'same-origin', body: JSON.stringify(edited ? { q: text, history: state.history, need: edited, edited: true } : { q: text, history: state.history, need: state.need }) })
        .then(function (r) { return r.json() })
        .then(function (r) {
          state.turns.pop()
          if (r.error) state.turns.push({ q: text, error: r.error })
          else {
            state.turns.push({ q: text, answer: r.answer, dates: r.dates, options: r.options })
            state.history.push({ role: 'user', content: text }, { role: 'assistant', content: r.answer })
            state.history = state.history.slice(-8); state.need = r.need
          }
          state.turns = state.turns.slice(-12); save(); draw()
        })
        .catch(function () { state.turns.pop(); state.turns.push({ q: text, error: 'Something went wrong. Please try again.' }); draw() })
        .then(function () { btn.disabled = false; btn.textContent = 'Ask' })
    }
    formEl.addEventListener('submit', function (e) { e.preventDefault(); var t = q.value.trim(); if (!t) return; q.value = ''; ask(t) })
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); formEl.requestSubmit() } })
    $$('[data-example]').forEach(function (b) { b.addEventListener('click', function () { ask(b.dataset.example) }) })
    $('[data-assistant-reset]').addEventListener('click', function () { state = { history: [], need: null, turns: [] }; save(); draw(); q.focus() })
    draw()
  })()

  // ---------- Admin property wizard ----------
  $$('[data-counter]').forEach(function (cnt) {
    var ta = cnt.previousElementSibling
    var upd = function () { cnt.textContent = ta.value.length + '/' + cnt.dataset.counter }
    if (ta) { ta.addEventListener('input', upd); upd() }
  })
  function nextIndex(sel, attr) { var m = -1; $$(sel).forEach(function (b) { var v = parseInt(b.getAttribute(attr), 10); if (v > m) m = v }); return m + 1 }
  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target.closest('[data-add-kind]') : null
    if (!t) return
    e.preventDefault()
    // Start from what was typed in the search box, and offer an existing near-match before adding a new item.
    var tw = t.closest('.tiles-wrap'), search = tw ? $('[data-tiles-search]', tw) : null
    var label = prompt('Name of the new item', search ? search.value.trim() : '')
    if (!label) return
    if (tw) {
      var n = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '') }, want = n(label), same = null
      $$('.tiles > .tile', tw).forEach(function (tile) {
        var l = n($$('span', tile).pop().textContent)
        if (!same && l && want && (l === want || (want.length >= 4 && (l.indexOf(want) !== -1 || want.indexOf(l) !== -1)))) same = tile
      })
      if (same && confirm('“' + $$('span', same).pop().textContent + '” already exists. Select it instead of adding a new one?')) {
        var box = $('input', same); box.checked = true; same.hidden = false; same.scrollIntoView({ block: 'center' }); return
      }
    }
    var fd = new FormData(); fd.append('kind', t.dataset.addKind); fd.append('label', label)
    fetch('/admin/taxonomy/add', { method: 'POST', body: fd, credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (r) { return r.json() }).then(function (r) {
      if (r.error) return alert(r.error)
      if (t.dataset.addSelect) { var s = document.getElementById(t.dataset.addSelect); var o = new Option(r.label, r.key, true, true); s.add(o) }
      if (t.dataset.addInput) { var inp = document.getElementById(t.dataset.addInput); inp.value = r.label; var dl = document.getElementById(inp.getAttribute('list')); if (dl) dl.appendChild(new Option(r.label)) }
      if (t.dataset.addTarget) {
        var wrap = t.closest('.tiles-wrap'), tiles = $('.tiles', wrap)
        // The server returns the existing item for a duplicate name: tick it rather than adding a second tile.
        var had = $$('input', tiles).filter(function (x) { return x.value === r.key })[0]
        if (had) { had.checked = true; had.closest('.tile').hidden = false; return }
        tiles.insertAdjacentHTML('beforeend', '<label class="tile"><input type="checkbox" name="' + esc(t.dataset.addTarget) + '" value="' + esc(r.key) + '" checked><span class="tile-ico">' + esc(r.icon) + '</span><span>' + esc(r.label) + '</span></label>')
      }
    })
  })
  $$('[data-add-block]').forEach(function (b) {
    b.addEventListener('click', function () {
      var kind = b.dataset.addBlock
      var tpl = document.getElementById(kind === 'room' ? 'room-block-tpl' : 'img-block-tpl')
      var list = document.getElementById(kind === 'room' ? 'room-blocks' : 'img-blocks')
      var i = kind === 'room' ? nextIndex('[data-room-block]', 'data-room-block') : $$('.img-block', list).length + 100
      list.insertAdjacentHTML('beforeend', tpl.innerHTML.replace(/__I__/g, String(i)))
      var last = list.lastElementChild; var h = $('h3', last); if (h && kind === 'img') h.textContent = 'Room Category ' + $$('.img-block', list).length
      var f = $('input:not([type=hidden]),select', last); if (f) f.focus()
      $$('[data-autosubmit]', last).forEach(autoSubmit)
    })
  })
  // Common-image covers: persist the existing property thumbnail without saving other fields.
  document.addEventListener('click', async function (event) {
    var button = event.target.closest('[data-select-common-thumbnail]');
    if (!button) return;
    event.preventDefault();
    var area = button.closest('[data-common-thumbnail]');
    if (!area || !area.dataset.thumbnailUrl || area.dataset.thumbnailBusy === '1') return;
    var status = $('[data-thumbnail-status]', area);
    area.dataset.thumbnailBusy = '1'; button.disabled = true;
    if (status) status.textContent = 'Saving thumbnail…';
    try {
      var data = new URLSearchParams(); data.set('photo_id', button.dataset.selectCommonThumbnail);
      var response = await fetch(area.dataset.thumbnailUrl, { method: 'POST', headers: { Accept: 'application/json' }, body: data });
      var result = await response.json();
      if (!response.ok || result.error || String(result.thumbnail_photo_id) !== button.dataset.selectCommonThumbnail) throw new Error(result.error || 'Could not save the thumbnail. Please retry.');
      $$('[data-select-common-thumbnail]', area).forEach(function (control) {
        var selected = control.dataset.selectCommonThumbnail === String(result.thumbnail_photo_id);
        control.setAttribute('aria-pressed', selected ? 'true' : 'false');
        control.textContent = selected ? 'Selected Thumbnail' : 'Use as Thumbnail'; control.disabled = selected;
      });
      if (status) status.textContent = 'Thumbnail saved. Public property cards use this image.';
    } catch (error) { if (status) status.textContent = error.message; button.disabled = button.getAttribute('aria-pressed') === 'true'; }
    finally { area.dataset.thumbnailBusy = '0'; }
  });
  // Common photos: preview selection; upload to the existing property's gallery without resaving fields.
  $$('[data-common-photos]').forEach(function (area) {
    var form = area.closest('form'), input = $('[data-common-photo-input]', area), thumbs = $('[data-common-photo-thumbs]', area), status = $('[data-common-photo-status]', area);
    var pending = [], busy = false;
    function state(text) { status.textContent = text; }
    function request(url, data, progress, create) {
      return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest(); xhr.open('POST', url); xhr.timeout = 120000;
        if (progress) xhr.upload.onprogress = function (event) { if (event.lengthComputable) { progress.value = event.loaded; progress.max = event.total; } };
        xhr.onload = function () {
          if (xhr.status < 200 || xhr.status >= 300) return reject(new Error('Upload failed. Please retry.'));
          if (create) {
            var target = new URL(xhr.responseURL, location.href), error = target.searchParams.get('err');
            if (error) return reject(new Error(error));
            var match = target.pathname.match(/^\/admin\/properties\/(\d+)\/setup\/2$/);
            return match ? resolve(match[1]) : reject(new Error('Unable to save property details. Please try again.'));
          }
          try { var result = JSON.parse(xhr.responseText); if (result.error) throw new Error(result.error); resolve(result); }
          catch (error) { reject(error); }
        };
        xhr.onerror = xhr.ontimeout = function () { reject(new Error('Upload interrupted. Please retry.')); };
        xhr.send(data);
      });
    }
    function bindRemove(button, card) {
      button.addEventListener('click', async function () {
        if (busy || area.dataset.thumbnailBusy === '1' || !confirm('Remove this common photo?')) return;
        busy = true; button.disabled = true; input.disabled = true;
        try { await request(area.dataset.uploadUrl + '/' + button.dataset.removeCommonPhoto + '/remove', new FormData()); card.remove(); pending = pending.filter(function (item) { return item.card !== card; }); state('Photo removed. Other photos are unchanged.'); }
        catch (error) { state(error.message); }
        finally { busy = false; button.disabled = false; input.disabled = false; }
      });
    }
    $$('[data-remove-common-photo]', area).forEach(function (button) { bindRemove(button, button.closest('[data-photo-id]')); });
    async function uploadAll() {
      busy = true; input.disabled = true;
      var failures = 0;
      for (var item of pending.slice()) {
        if (item.saved) continue;
        item.note.className = ''; item.note.textContent = 'Uploading…'; item.progress.hidden = false; item.retry.hidden = true;
        state('Uploading common photos… Please wait before leaving this step.');
        var data = new FormData(); data.append('photo', item.file); data.append('upload_key', item.token);
        try {
          var photo = await request(area.dataset.uploadUrl, data, item.progress);
          item.saved = true; item.card.dataset.photoId = String(photo.id); item.image.src = photo.url;
          URL.revokeObjectURL(item.preview); item.note.textContent = 'Saved'; item.remove.dataset.removeCommonPhoto = String(photo.id);
          bindRemove(item.remove, item.card);
          if (area.dataset.uploadUrl) {
            area.dataset.thumbnailUrl = area.dataset.uploadUrl.replace(/common-photos$/, 'common-thumbnail');
            if (!item.cover) { var cover = document.createElement('button'); cover.type = 'button'; cover.className = 'btn btn-sm btn-outline common-thumbnail-control'; cover.textContent = 'Use as Thumbnail'; cover.dataset.selectCommonThumbnail = String(photo.id); cover.setAttribute('aria-pressed', 'false'); item.card.appendChild(cover); item.cover = cover; }
          }
        } catch (error) { failures++; item.note.textContent = error.message; item.note.className = 'photo-failed'; item.retry.hidden = false; }
        item.progress.hidden = true;
      }
      busy = false; input.disabled = false;
      state(failures ? failures + ' photo(s) failed. Use Retry or remove the failed selection.' : 'Common photos saved.');
      return failures === 0;
    }
    input.addEventListener('change', function () {
      var files = Array.from(input.files); input.value = '';
      files.forEach(function (file) {
        var mime = (file.type || '').toLowerCase().split(';')[0].trim();
        var supported = /^image\/(jpeg|jpg|pjpeg|png|x-png|webp|avif|x-avif|gif|bmp|x-ms-bmp|apng)$/.test(mime);
        var untyped = !mime || /^(application|binary)\/octet-stream$/.test(mime);
        if ((!supported && !(untyped && /\.(jpe?g|jfif|png|webp|avif|gif|bmp|apng)$/i.test(file.name))) || file.size > 10 * 1024 * 1024 || !file.size) { state(file.name + ': choose JPG, PNG, WebP, AVIF, GIF, BMP or APNG up to 10 MB. Convert HEIC/TIFF photos before uploading.'); return; }
        if (pending.some(function (item) { return item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified; })) return;
        var card = document.createElement('span'); card.className = 'common-photo';
        var image = document.createElement('img'), preview = URL.createObjectURL(file); image.src = preview; image.alt = file.name;
        var remove = document.createElement('button'); remove.type = 'button'; remove.className = 'thumb-x'; remove.textContent = '×'; remove.setAttribute('aria-label', 'Remove ' + file.name);
        var note = document.createElement('small'); note.textContent = 'Selected — saved with Save & Continue';
        var progress = document.createElement('progress'); progress.hidden = true; progress.setAttribute('aria-label', 'Upload progress for ' + file.name);
        var retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn btn-sm btn-outline'; retry.textContent = 'Retry'; retry.hidden = true;
        var item = {file:file,token:crypto.randomUUID(),card:card,image:image,preview:preview,remove:remove,note:note,progress:progress,retry:retry,saved:false};
        card.append(image, remove, note, progress, retry); thumbs.appendChild(card); pending.push(item);
        remove.addEventListener('click', function () { if (busy || item.saved) return; pending = pending.filter(function (x) { return x !== item; }); URL.revokeObjectURL(preview); card.remove(); state('Selected photo removed.'); });
        retry.addEventListener('click', function () { if (!busy) uploadAll(); });
      });
      if (area.dataset.uploadUrl && !busy && pending.some(function (item) { return !item.saved; })) uploadAll();
    });
    form.addEventListener('submit', async function (event) {
      if (busy || area.dataset.thumbnailBusy === '1') { event.preventDefault(); state('Please wait for the current photo operation to finish.'); return; }
      if (!pending.some(function (item) { return !item.saved; })) return;
      event.preventDefault();
      if (!form.reportValidity()) return;
      if (!area.dataset.uploadUrl) {
        busy = true; state('Saving property details before uploading photos…');
        try {
          var data = new FormData(form); data.delete('photos');
          var id = await request(form.action, data, null, true);
          area.dataset.uploadUrl = '/admin/properties/' + id + '/common-photos';
          form.action = '/admin/properties/' + id + '/setup/1';
          history.replaceState(null, '', form.action);
        } catch (error) { busy = false; state(error.message); return; }
        busy = false;
      }
      if (await uploadAll()) form.requestSubmit();
    });
    document.addEventListener('click', function (event) { if (busy && event.target.closest('.wiz a')) { event.preventDefault(); state('Please wait for the current photo operation to finish.'); } });
    window.addEventListener('beforeunload', function (event) { if (busy || pending.some(function (item) { return !item.saved; })) { event.preventDefault(); event.returnValue = ''; } });
  });

  // Best For: checkboxes remain the submitted source of truth; chips only mirror them.
  $$('[data-best-for]').forEach(function (field) {
    var inputs = $$('input[name="best_for"]', field), summary = $('summary', field), tags = $('[data-best-for-tags]', field);
    function update() {
      var selected = inputs.filter(function (input) { return input.checked; });
      tags.replaceChildren();
      selected.forEach(function (input) {
        var tag = document.createElement('span'); tag.className = 'best-for-tag';
        var label = input.nextElementSibling.textContent;
        tag.appendChild(document.createTextNode(label));
        var remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×';
        remove.setAttribute('aria-label', 'Remove ' + label);
        remove.addEventListener('click', function (event) { event.preventDefault(); event.stopPropagation(); input.checked = false; update(); summary.focus(); });
        tag.appendChild(remove); tags.appendChild(tag);
      });
      if (!selected.length) tags.textContent = 'Select best suited options';
      if (inputs[0]) inputs[0].setCustomValidity(selected.length ? '' : 'Select at least one Best For option.');
    }
    inputs.forEach(function (input) {
      input.addEventListener('change', update);
      input.addEventListener('invalid', function () { field.open = true; });
    });
    field.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { field.open = false; summary.focus(); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); field.open = true;
        var index = inputs.indexOf(document.activeElement), direction = event.key === 'ArrowDown' ? 1 : -1;
        if (inputs.length) inputs[index < 0 ? (direction > 0 ? 0 : inputs.length - 1) : (index + direction + inputs.length) % inputs.length].focus();
      }
    });
    document.addEventListener('click', function (event) { if (!field.contains(event.target)) field.open = false; });
    field.closest('form').addEventListener('reset', function () { setTimeout(update, 0); });
    update();
  });

  var roomSel = $('[data-room-select]')
  function showRoom(id) {
    $$('[data-rate-room]').forEach(function (p) { p.hidden = p.dataset.rateRoom !== String(id) })
    // Move one live editor, never duplicate shared peak values into per-room drafts.
    var section = $('[data-shared-peak-section]'), slot = $('[data-peak-slot="' + id + '"]')
    if (section && slot) slot.appendChild(section)
    $$('[data-legacy-peak-room]').forEach(function (row) { row.hidden = row.dataset.legacyPeakRoom !== String(id) })
  }
  if (roomSel) {
    var rateForm = roomSel.closest('form'), panels = $$('[data-rate-room]', rateForm)
    var draftKey = 'room-rates:' + rateForm.dataset.ratesDraft + ':' + rateForm.getAttribute('action')
    function fieldValue(input, defaults) {
      if (input.tagName !== 'SELECT') return defaults ? input.defaultValue : input.value
      if (!defaults) return input.value
      var chosen = Array.prototype.find.call(input.options, function (o) { return o.defaultSelected }) || input.options[0]
      return chosen ? chosen.value : ''
    }
    function rateFields(panel) { return $$('input', panel).concat($$('select', panel)).filter(function (input) { return input.name && (!input.closest || !input.closest('[data-shared-peak-section]')) }) }
    function rateValues(defaults) {
      return panels.map(function (panel) {
        return { id: panel.dataset.rateRoom, fields: rateFields(panel).map(function (input) { return { name: input.name, value: fieldValue(input, defaults) } }) }
      })
    }
    // Several date ranges per period share one rate table: "+ Add another date range" / "×".
    function blankRange(row) {
      var copy = row.cloneNode(true)
      $$('input', copy).forEach(function (input) { input.value = ''; input.defaultValue = '' })
      $$('select', copy).forEach(function (select) { Array.prototype.forEach.call(select.options, function (o, i) { o.selected = o.defaultSelected = i === 0 }) })
      return copy
    }
    function setRangeCount(list, count) {
      count = Math.max(1, count)
      while (list.children.length < count) list.appendChild(blankRange(list.lastElementChild))
      while (list.children.length > count) list.removeChild(list.lastElementChild)
    }
    rateForm.addEventListener('click', function (event) {
      var add = event.target.closest('[data-add-range]'), del = event.target.closest('[data-del-range]')
      if (add) {
        var list = $('[data-ranges="' + add.dataset.addRange + '"]', rateForm)
        var row = blankRange(list.lastElementChild)
        list.appendChild(row); $('input', row).focus(); retainRates()
      } else if (del) {
        var rows = del.closest('[data-ranges]'), range = del.closest('[data-date-range]')
        if (rows.children.length > 1) rows.removeChild(range)
        else $$('input', range).forEach(function (input) { input.value = '' })
        retainRates()
      }
    })
    // Browser-restored values are drafts, not the saved server baseline.
    var savedValues = JSON.stringify(rateValues(true)), roomDrafts = rateValues(), activeRoom = roomSel.value
    function hydrateRoom(room) {
      var panel = panels.find(function (panel) { return panel.dataset.rateRoom === room.id })
      if (!panel) return
      var peaks = $('[data-peaks]', panel)
      var count = room.fields.filter(function (field) { return field.name === 'r' + room.id + '_peak_from' }).length
      while (peaks && peaks.children.length < count) peaks.appendChild(peaks.lastElementChild.cloneNode(true))
      $$('[data-ranges]', panel).forEach(function (list) {
        setRangeCount(list, room.fields.filter(function (field) { return field.name === list.dataset.ranges + '_from' }).length)
      })
      var offsets = {}
      rateFields(panel).forEach(function (input) {
        var matches = room.fields.filter(function (field) { return field.name === input.name })
        var index = offsets[input.name] || 0; offsets[input.name] = index + 1
        if (matches[index]) input.value = matches[index].value
      })
    }
    function rateStatus() {
      roomDrafts.forEach(function (room) {
        var panel = panels.find(function (panel) { return panel.dataset.rateRoom === room.id })
        var names = $$('input[type="number"]', panel).map(function (input) { return input.name })
        var added = room.fields.some(function (field) { return names.indexOf(field.name) !== -1 && field.value.trim() !== '' })
        $('[data-rate-status="' + room.id + '"]', rateForm).textContent = added ? 'Rates added ✓' : 'Not added'
      })
    }
    function retainRates() {
      // Only capture the room being edited; hidden controls must not overwrite its neighbours' drafts.
      var edited = rateValues().find(function (room) { return room.id === activeRoom })
      roomDrafts = roomDrafts.map(function (room) { return room.id === activeRoom ? edited : room })
      rateStatus()
      try { sessionStorage.setItem(draftKey, JSON.stringify({ base: savedValues, rooms: roomDrafts, selected: roomSel.value })) } catch (e) {}
    }
    // Drafts stay in this tab, scoped to the operator/property. Discard only rooms whose saved server values changed.
    // After a successful save the server is the source of truth: drop the draft so cleared rates (e.g. MAP) are never refilled.
    try {
      if (sessionStorage.getItem(draftKey + ':submitted')) {
        sessionStorage.removeItem(draftKey + ':submitted')
        if (!document.querySelector('.flash-err')) sessionStorage.removeItem(draftKey)
      }
    } catch (e) {}
    try {
      var draft = JSON.parse(sessionStorage.getItem(draftKey) || 'null')
      if (draft) {
        var baseline = JSON.parse(draft.base), current = rateValues(true)
        roomDrafts = roomDrafts.map(function (room) {
          var before = baseline.find(function (saved) { return saved.id === room.id })
          var now = current.find(function (saved) { return saved.id === room.id })
          if (JSON.stringify(before) !== JSON.stringify(now)) return room
          return draft.rooms.find(function (saved) { return saved.id === room.id }) || room
        })
        if (Array.prototype.some.call(roomSel.options, function (option) { return option.value === draft.selected })) roomSel.value = draft.selected
      } else sessionStorage.removeItem(draftKey)
    } catch (e) {}
    activeRoom = roomSel.value
    roomDrafts.forEach(hydrateRoom); rateStatus(); showRoom(activeRoom)
    function selectRateRoom(id) {
      retainRates()
      var room = roomDrafts.find(function (room) { return room.id === String(id) })
      if (!room) return
      hydrateRoom(room); roomSel.value = room.id; activeRoom = room.id; showRoom(room.id); retainRates()
    }
    rateForm.addEventListener('input', retainRates)
    window.addEventListener('pagehide', retainRates)
    rateForm.addEventListener('submit', function () { retainRates(); roomDrafts.forEach(hydrateRoom); try { sessionStorage.setItem(draftKey + ':submitted', '1') } catch (e) {} })
    $$('[data-view-rate-room]', rateForm).forEach(function (button) {
      button.addEventListener('click', function () {
        selectRateRoom(button.dataset.viewRateRoom)
        roomSel.scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
    })
    roomSel.addEventListener('change', function () { selectRateRoom(roomSel.value) })
    var nx = $('[data-next-room]')
    if (nx) nx.addEventListener('click', function () {
      retainRates()
      var i = roomSel.selectedIndex + 1
      if (i >= roomSel.options.length) { alert('All room categories are listed. Add more in Room Categories.'); return }
      selectRateRoom(roomSel.options[i].value); roomSel.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }
  // Shared Peak Time Charges: one editor inside the currently selected room.
  var sharedPeaks = $('[data-managed-peaks="common"]')
  if (sharedPeaks) {
    var peakForm = sharedPeaks.closest('form'), peakSection = sharedPeaks.closest('[data-shared-peak-section]')
    var entries = $('[data-peak-entries]', sharedPeaks), template = entries.firstElementChild.cloneNode(true)
    var peakDraftKey = 'shared-peaks:' + peakForm.dataset.ratesDraft + ':' + peakForm.getAttribute('action')
    function peakFields(row) { return $$('input[name]', row) }
    function peakSnapshot(defaults) { return Array.from(entries.children).map(function (row) { return peakFields(row).map(function (input) { return { name: input.name, value: defaults ? input.defaultValue : input.value } }) }) }
    var peakBaseline = JSON.stringify(peakSnapshot(true))
    function retainPeaks() {
      $$('[data-peak-entry]', sharedPeaks).forEach(function (row) {
        var key = $('input[name="common_managed_key"]', row)
        if (!key.value && peakFields(row).some(function (input) { return /_(from|to|amt|desc)$/.test(input.name) && input.value })) key.value = crypto.randomUUID()
        // Per-room-category charges belong to this peak period.
        $$('[data-room-peak-key]', row).forEach(function (input) { input.value = key.value })
      })
      try { sessionStorage.setItem(peakDraftKey, JSON.stringify({ base: peakBaseline, rows: peakSnapshot(false) })) } catch (e) {}
    }
    try {
      var peakDraft = JSON.parse(sessionStorage.getItem(peakDraftKey) || 'null')
      if (peakDraft && peakDraft.base === peakBaseline && Array.isArray(peakDraft.rows)) {
        entries.replaceChildren()
        peakDraft.rows.forEach(function (fields) {
          var row = template.cloneNode(true)
          peakFields(row).forEach(function (input) { var saved = fields.find(function (field) { return field.name === input.name }); if (saved) input.value = saved.value })
          row.hidden = $('input[name="common_managed_remove"]', row).value === '1'
          entries.appendChild(row)
        })
      }
    } catch (e) {}
    sharedPeaks.addEventListener('input', retainPeaks); sharedPeaks.addEventListener('change', retainPeaks)
    window.addEventListener('pagehide', retainPeaks); peakForm.addEventListener('submit', retainPeaks)
    peakSection.addEventListener('click', function (event) {
      if (event.target.closest('[data-add-managed-peak]')) {
        var row = template.cloneNode(true)
        peakFields(row).forEach(function (input) { input.value = input.name.endsWith('_remove') ? '0' : '' })
        $$('details', row).forEach(function (d) { d.open = false })
        row.hidden = false; entries.appendChild(row); retainPeaks()
      }
      var remove = event.target.closest('[data-remove-managed-peak]')
      if (remove) { var row = remove.closest('[data-peak-entry]'); $('input[name="common_managed_remove"]', row).value = '1'; row.hidden = true; retainPeaks() }
    })
  }

  function cloneClean(container, first) {
    var row = first.cloneNode(true)
    $$('input', row).forEach(function (i) { if (i.type === 'checkbox') i.checked = false; else if (i.type === 'hidden') i.value = '0'; else i.value = ''; i.required = false })
    $$('b', row).forEach(function (x) { x.remove() })
    container.appendChild(row)
  }
  var acts = $('[data-acts]')
  if (acts) {
    var nextActivity = Math.max.apply(null, $$('[data-act-row]', acts).map(function (row) { return Number(row.dataset.actRow); })) + 1;
    $('[data-add-activity]').addEventListener('click', function () {
      cloneClean(acts, acts.firstElementChild);
      var row = acts.lastElementChild; row.dataset.actRow = String(nextActivity++);
      $('input[name=act_key]', row).value = row.dataset.actRow;
      $('[data-act-items]', row).replaceChildren();
    })
    acts.addEventListener('click', function (e) {
      var removeItem = e.target.closest('[data-del-act-item]');
      if (removeItem) { removeItem.closest('[data-act-item]').remove(); return; }
      var addItem = e.target.closest('[data-add-act-item]');
      if (addItem) {
        var parent = addItem.closest('[data-act-row]'), name = $('input[name=act_name]', parent);
        if (!name.value.trim()) { alert('Select an activity before adding an item.'); name.focus(); return; }
        var item = document.getElementById('activity-item-tpl').content.firstElementChild.cloneNode(true);
        $$('input[name]', item).forEach(function (input) { input.name = input.name.replace('__ACT__', parent.dataset.actRow); });
        $('[data-act-items]', parent).appendChild(item); $('input', item).focus(); return;
      }
      var d = e.target.closest('[data-del-row]'); if (!d) return
      var tr = d.closest('tr'); if (acts.children.length > 1) tr.remove(); else { $('[data-act-items]', tr).replaceChildren(); $$('input', tr).forEach(function (i) { if (i.type === 'checkbox') i.checked = false; else if (i.name === 'act_free') i.value = '0'; else if (i.type !== 'hidden') i.value = '' }); }
    })
    // Named hidden amounts keep submission positions intact for disabled complimentary inputs.
    acts.addEventListener('input', function (e) {
      var item = e.target.closest('[data-act-item]');
      if (item && e.target.classList.contains('act-item-amount')) $('.act-item-value', item).value = e.target.value;
    })
    acts.addEventListener('change', function (e) {
      var item = e.target.closest('[data-act-item]');
      if (item) {
        var free = $('.act-item-free', item), amount = $('.act-item-amount', item), state = $('.act-item-state', item);
        if (free.checked) amount.value = '';
        amount.disabled = free.checked;
        $('.act-item-value', item).value = amount.value;
        state.value = free.checked ? '1' : '0'; return;
      }
      var tr = e.target.closest('tr'); if (!tr) return
      if (e.target.classList.contains('act-free')) {
        $('input[name=act_free]', tr).value = e.target.checked ? '1' : '0'
        if (e.target.checked) { $('.act-charge', tr).checked = false; $('input[name=act_amt]', tr).value = '' }
      }
      if (e.target.classList.contains('act-charge') && e.target.checked) { $('.act-free', tr).checked = false; $('input[name=act_free]', tr).value = '0'; $('input[name=act_amt]', tr).focus() }
    })
  }
  var contacts = $('[data-contacts]')
  if (contacts) $('[data-add-contact]').addEventListener('click', function () { cloneClean(contacts, contacts.firstElementChild) })
  function autoSubmit(inp) { inp.addEventListener('change', function () { if (inp.files.length) inp.form.submit() }) }
  $$('[data-autosubmit]').forEach(autoSubmit)

  // Staff home-screen tip: phones only, hidden once installed or dismissed.
  ;(function () {
    var tip = $('[data-install-tip]')
    if (!tip) return
    var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone
    var dismissed = false
    try { dismissed = localStorage.getItem('gs-install-tip') === 'no' } catch (e) {}
    if (standalone || dismissed || !/Android|iPhone|iPad|Mobi/i.test(navigator.userAgent)) return
    tip.hidden = false
    var prompt = null, btn = $('[data-install-app]', tip)
    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); prompt = e; btn.hidden = false })
    btn.addEventListener('click', function () { if (prompt) { prompt.prompt(); prompt = null; btn.hidden = true } })
    window.addEventListener('appinstalled', function () { tip.hidden = true })
    $('[data-install-dismiss]', tip).addEventListener('click', function () {
      tip.hidden = true
      try { localStorage.setItem('gs-install-tip', 'no') } catch (e) {}
    })
  })()

  // Forms that need a yes before they run (e.g. delete)
  $$('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) { if (!confirm(f.dataset.confirm)) e.preventDefault() })
  })
  $$('button[data-confirm]').forEach(function (b) {
    b.addEventListener('click', function (e) { if (!confirm(b.dataset.confirm)) e.preventDefault() })
  })
  // Wizard room blocks: unsaved ones are just removed from the page; saved ones are deleted on the server
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-remove-room-block]')
    if (b) b.closest('[data-room-block]').remove()
    var d = e.target.closest && e.target.closest('[data-delete-room]')
    if (d && !e.defaultPrevented) {
      var f = document.createElement('form'); f.method = 'post'; f.action = d.dataset.deleteRoom
      var i = document.createElement('input'); i.type = 'hidden'; i.name = 'back'; i.value = 'wizard'; f.appendChild(i)
      document.body.appendChild(f); f.submit()
    }
  })

  if (location.pathname === '/review-stay' && /^#[A-Za-z0-9_-]{43}$/.test(location.hash)) {
    var reviewToken = location.hash.slice(1)
    history.replaceState(null, '', location.pathname)
    var reviewForm = document.createElement('form')
    reviewForm.method = 'post'
    reviewForm.action = '/review-stay/open'
    var reviewInput = document.createElement('input')
    reviewInput.type = 'hidden'
    reviewInput.name = 'token'
    reviewInput.value = reviewToken
    reviewForm.appendChild(reviewInput)
    document.body.appendChild(reviewForm)
    reviewForm.submit()
  }

  $$('[data-copy-review-link]').forEach(function (button) {
    button.addEventListener('click', function () {
      var fallback = function () { prompt('Copy this review link', button.dataset.copyReviewLink) }
      if (!navigator.clipboard) { fallback(); return }
      navigator.clipboard.writeText(button.dataset.copyReviewLink).then(function () { button.textContent = 'Link copied' }, fallback)
    })
  })

  // Share a link: phone share sheet when available, otherwise copy to clipboard
  function shareOrCopy(b, d) {
    var url = d.url, old = b.textContent
    var done = function (msg) { b.textContent = msg; setTimeout(function () { b.textContent = old }, 1800) }
    if (navigator.share && /Mobi|Android|iPhone/i.test(navigator.userAgent)) {
      navigator.share({ title: d.title || document.title, text: d.text || '', url: d.text ? undefined : url }).catch(function () {})
    } else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { done('Link copied ✓') }, function () { prompt('Copy this link', url) })
    else prompt('Copy this link', url)
  }
  $$('[data-share]').forEach(function (b) {
    b.addEventListener('click', function () { shareOrCopy(b, { url: b.dataset.share, title: b.dataset.shareTitle, text: b.dataset.shareText }) })
  })
  // New property: add more room category blocks
  var roomTpl = document.getElementById('new-room-tpl')
  function addRoomBlock() {
    var list = $('#new-rooms'), next = 0
    $$('.new-room', list).forEach(function (b) { next = Math.max(next, +b.dataset.idx + 1) })
    list.insertAdjacentHTML('beforeend', roomTpl.innerHTML.replace(/__IDX__/g, String(next)))
    return $$('.new-room', list).pop()
  }
  var addRoomBtn = $('[data-add-room]')
  if (addRoomBtn && roomTpl) addRoomBtn.addEventListener('click', function () { var b = addRoomBlock(); var i = $('input', b); if (i) i.focus() })
  var seoBtn = $('[data-ai-seo]')
  if (seoBtn) seoBtn.addEventListener('click', function () {
    var f = $('#prop-form'); seoBtn.disabled = true
    post(seoBtn.dataset.aiSeo, { name: f.elements.name.value, type: f.elements.type.value, destination: f.elements.destination.value, description: $('#desc-en').value }).then(function (r) {
      seoBtn.disabled = false
      if (r.error) return alert(r.error)
      $('#seo-title').value = r.title; $('#seo-desc').value = r.description
    })
  })
  // Delegated so rows added later (Property finder "Load more") are limited too.
  document.addEventListener('change', function (event) {
    var cb = event.target
    if (!cb.matches || !cb.matches('input[data-max]')) return
    var group = $$('input[name="' + cb.name + '"]:checked')
    if (group.length > +cb.dataset.max) { cb.checked = false; alert('Compare up to ' + cb.dataset.max + ' properties') }
  })

  // ---------- Charts ----------
  function charts() {
    if (!window.Chart) return
    var green = '#137a70', palette = ['#137a70', '#6d4ae0', '#e6a700', '#c0392b', '#2e86de', '#8e44ad', '#16a085', '#d35400']
    var d = json('dash-data')
    if (d) {
      new Chart($('#ch-bookings'), { type: 'line', data: { labels: d.days, datasets: [{ label: 'Bookings', data: d.bookings, borderColor: green, backgroundColor: 'rgba(19,122,112,.12)', fill: true, tension: .3 }] }, options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } } })
      new Chart($('#ch-revenue'), { type: 'bar', data: { labels: d.revenueByProp.labels, datasets: [{ label: 'Revenue ₹', data: d.revenueByProp.values, backgroundColor: green }] }, options: { indexAxis: 'y', plugins: { legend: { display: false } } } })
      new Chart($('#ch-sources'), { type: 'doughnut', data: { labels: d.sources.labels, datasets: [{ data: d.sources.values, backgroundColor: palette }] } })
    }
    var r = json('report-data')
    if (r) new Chart($('#ch-report'), { data: { labels: r.labels, datasets: [{ type: 'bar', label: 'Bookings', data: r.bookings, backgroundColor: green, yAxisID: 'y' }, { type: 'line', label: 'Revenue ₹', data: r.revenue, borderColor: '#6d4ae0', yAxisID: 'y1' }] }, options: { scales: { y: { beginAtZero: true, position: 'left' }, y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false } } } } })
    var a = json('ask-data')
    if (a) new Chart($('#ch-ask'), { type: 'bar', data: { labels: a.labels, datasets: [{ label: a.label, data: a.values, backgroundColor: green }] }, options: { plugins: { legend: { display: false } } } })
  }

})();

// Homepage destination combobox: suggestions are a read-only public catalogue.
(function () {
  var root = document.querySelector('[data-destination-autocomplete]');
  if (!root) return;
  var input = root.querySelector('input'), list = root.querySelector('[role="listbox"]');
  var status = root.querySelector('[data-destination-status]');
  var active = -1, labels = [], stays = [], generation = 0, timer, controller;
  // Escape hero stacking/clipping while keeping the combobox association by ID.
  document.body.appendChild(list);
  function position() {
    if (list.hidden) return;
    var rect = input.getBoundingClientRect(), viewport = window.visualViewport;
    var left = viewport ? viewport.offsetLeft : 0, top = viewport ? viewport.offsetTop : 0;
    var width = viewport ? viewport.width : window.innerWidth;
    var height = viewport ? viewport.height : window.innerHeight;
    var bottom = top + height, margin = 12, gap = 4;
    if (rect.bottom <= top || rect.top >= bottom) { close(); return; }
    var below = Math.max(0, bottom - margin - rect.bottom - gap);
    var above = Math.max(0, rect.top - top - margin - gap);
    var upwards = below < 160 && above > below;
    var panelHeight = Math.min(240, upwards ? above : below);
    var panelWidth = Math.min(Math.max(rect.width, 260), width - margin * 2);
    list.style.width = panelWidth + 'px';
    list.style.left = Math.max(left + margin, Math.min(rect.left, left + width - margin - panelWidth)) + 'px';
    list.style.maxHeight = panelHeight + 'px';
    list.style.top = upwards ? 'auto' : rect.bottom + gap + 'px';
    list.style.bottom = upwards ? window.innerHeight - rect.top + gap + 'px' : 'auto';
  }
  function close() {
    generation++; clearTimeout(timer);
    if (controller) controller.abort();
    list.hidden = true; input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant'); active = -1;
  }
  function select(index) {
    if (!labels[index]) return;
    var stay = stays[index];
    if (stay) {
      // A stay suggestion opens that property's page, carrying the dates and guests already entered.
      var form = root.closest ? root.closest('form') : null, params = new URLSearchParams();
      if (form) ['checkIn', 'checkOut', 'guests', 'children'].forEach(function (name) { var field = form.querySelector('[name="' + name + '"]'); if (field && field.value) params.set(name, field.value); });
      close(); window.location.href = '/stay/' + encodeURIComponent(stay.slug) + (params.toString() ? '?' + params : '');
      return;
    }
    input.value = labels[index]; close(); input.focus();
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function highlight(index) {
    active = index;
    Array.from(list.children).forEach(function (option, i) {
      option.setAttribute('aria-selected', String(i === active));
    });
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', 'destination-option-' + active);
      list.children[active].scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }
  async function suggest(version) {
    controller = new AbortController();
    try {
      var response = await fetch('/api/public/suggest?q=' + encodeURIComponent(input.value), { signal: controller.signal });
      if (!response.ok) throw new Error('Suggestions unavailable');
      var values = await response.json();
      if (version !== generation || document.activeElement !== input) return;
      // Destinations first, then matching stays (a plain list means destinations only).
      var places = Array.isArray(values) ? values : (values.destinations || []);
      var found = Array.isArray(values) ? [] : (values.stays || []);
      labels = places.concat(found.map(function (s) { return s.name + ' · ' + s.destination; }));
      stays = places.map(function () { return null; }).concat(found);
      active = -1; list.replaceChildren();
      input.removeAttribute('aria-activedescendant');
      labels.forEach(function (label, index) {
        var option = document.createElement('div');
        option.id = 'destination-option-' + index;
        option.setAttribute('role', 'option'); option.setAttribute('aria-selected', 'false');
        option.textContent = label;
        if (stays[index]) option.className = 'suggest-stay';
        option.addEventListener('pointerdown', function (event) { event.preventDefault(); });
        option.addEventListener('click', function () { select(index); });
        list.appendChild(option);
      });
      if (!labels.length) {
        var empty = document.createElement('div');
        empty.className = 'destination-empty'; empty.textContent = 'No matching destinations or stays. Press Find My Stay to search all words.';
        list.appendChild(empty);
      }
      list.hidden = false; position(); input.setAttribute('aria-expanded', String(!list.hidden));
      status.textContent = labels.length ? labels.length + ' destinations suggested.' : 'No matching destinations.';
    } catch (error) {
      if (version !== generation || error.name === 'AbortError') return;
      close(); status.textContent = 'Suggestions unavailable. You can still type a destination and search.';
    }
  }
  function schedule(delay) {
    close(); labels = [];
    var version = generation;
    timer = setTimeout(function () { suggest(version); }, delay);
  }
  input.addEventListener('focus', function () { schedule(0); });
  input.addEventListener('input', function () { schedule(160); });
  input.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') { close(); return; }
    if (event.key === 'Tab') { close(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) { schedule(0); return; }
      if (labels.length) highlight(active < 0 ? (event.key === 'ArrowDown' ? 0 : labels.length - 1) : (active + (event.key === 'ArrowDown' ? 1 : -1) + labels.length) % labels.length);
    } else if (event.key === 'Enter' && !list.hidden && active >= 0) {
      event.preventDefault(); select(active);
    }
  });
  input.addEventListener('blur', close);
  document.addEventListener('pointerdown', function (event) { if (!root.contains(event.target) && !list.contains(event.target)) close(); });
  window.addEventListener('resize', position);
  window.addEventListener('scroll', position, true);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', position);
    window.visualViewport.addEventListener('scroll', position);
  }
  root.closest('form').addEventListener('submit', close);
})();
// End homepage destination combobox.

// Homepage banner carousel: no navigation or pricing side effects.
(function () {
  'use strict';
  var carousel = document.querySelector('[data-home-hero-slider]');
  if (!carousel) return;
  var slides = Array.from(carousel.querySelectorAll('[data-hero-slide]'));
  var pause = carousel.querySelector('[data-hero-pause]');
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  var index = 0, timer = null, paused = reduced.matches, hovering = false, focused = false;
  function schedule() {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    if (!paused && !reduced.matches && !hovering && !focused && !document.hidden && slides.length > 1) {
      timer = window.setTimeout(function () { show(index + 1); }, 4000);
    }
  }
  function show(next) {
    next = (next + slides.length) % slides.length;
    var image = slides[next].querySelector('img');
    // Never fade to a blank banner while a slow connection is still loading it.
    if (image.complete && image.naturalWidth > 0) {
      index = next;
      slides.forEach(function (slide, i) {
        slide.classList.toggle('is-active', i === index);
        slide.setAttribute('aria-hidden', String(i !== index));
      });
    } else if (!image.complete) { image.loading = 'eager'; }
    schedule();
  }
  function updatePause() {
    pause.textContent = paused ? 'Play slideshow' : 'Pause slideshow';
    pause.setAttribute('aria-pressed', String(paused));
    schedule();
  }
  carousel.querySelector('[data-hero-prev]').addEventListener('click', function () { show(index - 1); });
  carousel.querySelector('[data-hero-next]').addEventListener('click', function () { show(index + 1); });
  pause.addEventListener('click', function () { paused = !paused; updatePause(); });
  carousel.addEventListener('mouseenter', function () { hovering = true; schedule(); });
  carousel.addEventListener('mouseleave', function () { hovering = false; schedule(); });
  carousel.addEventListener('focusin', function () { focused = true; schedule(); });
  carousel.addEventListener('focusout', function (event) { focused = carousel.contains(event.relatedTarget); schedule(); });
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', function () { if (reduced.matches) paused = true; updatePause(); });
  window.addEventListener('pagehide', function () { if (timer !== null) window.clearTimeout(timer); timer = null; });
  window.addEventListener('pageshow', schedule);
  updatePause();
})();
// End homepage banner carousel.

// Reference navigation, stay preview and quote review. Existing URLs remain usable without JS.
(function () {
  document.querySelectorAll('.nav-dropdown').forEach(function (item) {
    item.addEventListener('toggle', function () { if (item.open) document.querySelectorAll('.nav-dropdown').forEach(function (other) { if (other !== item) other.open = false; }); });
  });
  document.addEventListener('click', function (event) { document.querySelectorAll('.nav-dropdown,.guest-picker').forEach(function (item) { if (!item.contains(event.target)) item.open = false; }); });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape') document.querySelectorAll('.nav-dropdown,.guest-picker').forEach(function (item) { item.open = false; }); });
  var search = document.querySelector('[data-stay-search]');
  if (search) {
    search.addEventListener('input', function () {
      var start = search.elements.checkIn, end = search.elements.checkOut;
      end.min = start.value || start.min;
      end.setCustomValidity(start.value && end.value && end.value <= start.value ? 'Check-out must be after check-in.' : '');
      search.querySelector('[data-guest-summary]').textContent = search.elements.guests.value + ' Adults, ' + search.elements.children.value + ' Kids';
    });
  }
  document.querySelectorAll('[data-carousel]').forEach(function (button) { button.addEventListener('click', function () { var track = button.parentElement.querySelector('[data-stay-track]'); track.scrollBy({ left: Number(button.dataset.carousel) * track.clientWidth }); }); });
  function closeDialog(dialog) { dialog.close(); dialog.remove(); }
  document.querySelectorAll('[data-stay-preview]').forEach(function (link) {
    link.addEventListener('click', function (event) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || typeof HTMLDialogElement === 'undefined') return;
      event.preventDefault();
      var dialog = document.createElement('dialog'); dialog.className = 'stay-dialog'; dialog.setAttribute('aria-label', 'Property details');
      var head = document.createElement('div'); head.className = 'stay-dialog-head';
      var title = document.createElement('strong'); title.textContent = 'Property details';
      var close = document.createElement('button'); close.type = 'button'; close.className = 'dialog-close'; close.textContent = '×'; close.setAttribute('aria-label', 'Close property details');
      var loading = document.createElement('div'); loading.className = 'stay-preview-loading'; loading.setAttribute('role', 'status'); loading.textContent = 'Loading property details…';
      var frame = document.createElement('iframe'); var url = new URL(link.href); url.searchParams.set('preview', '1'); frame.src = url.href; frame.title = 'Property details and enquiry'; frame.allow = 'web-share; clipboard-write';
      head.append(title, close); dialog.append(head, loading, frame); document.body.append(dialog);
      var previousBodyOverflow = document.body.style.overflow, previousRootOverflow = document.documentElement.style.overflow;
      document.body.style.overflow = 'hidden'; document.documentElement.style.overflow = 'hidden';
      dialog.showModal(); close.focus();
      function dismiss() {
        dialog.close(); dialog.remove(); document.body.style.overflow = previousBodyOverflow; document.documentElement.style.overflow = previousRootOverflow; link.focus({ preventScroll: true });
      }
      close.addEventListener('click', dismiss);
      dialog.addEventListener('cancel', function (e) { e.preventDefault(); dismiss(); });
      dialog.addEventListener('click', function (e) {
        var rect = dialog.getBoundingClientRect();
        if (e.target === dialog && (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)) dismiss();
      });
      frame.addEventListener('load', function () {
        loading.remove();
        try {
          var doc = frame.contentDocument, name = doc.querySelector('.property-title');
          if (name) { title.textContent = name.textContent; dialog.setAttribute('aria-label', name.textContent + ' — Property details'); }
          doc.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && !doc.querySelector('dialog[open], .lightbox')) { e.preventDefault(); dismiss(); }
          }, true);
        } catch (_) { /* Native close and direct links remain available. */ }
      });
    });
  });
  // Preview uses the existing gallery/lightbox links; these controls only select an image.
  document.querySelectorAll('[data-preview-gallery]').forEach(function (gallery) {
    var thumbs = Array.from(gallery.querySelectorAll('[data-gallery-index]')), current = 0;
    var image = gallery.querySelector('[data-gallery-main]'), counter = gallery.querySelector('[data-gallery-counter]');
    function select(index) {
      current = (index + thumbs.length) % thumbs.length;
      image.src = thumbs[current].dataset.image; image.alt = thumbs[current].dataset.caption;
      counter.textContent = (current + 1) + ' / ' + thumbs.length;
      thumbs.forEach(function (thumb, i) { thumb.setAttribute('aria-pressed', i === current ? 'true' : 'false'); });
      thumbs[current].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    thumbs.forEach(function (thumb, i) { thumb.addEventListener('click', function () { select(i); }); });
    gallery.querySelectorAll('[data-gallery-step]').forEach(function (button) { button.addEventListener('click', function () { select(current + Number(button.dataset.galleryStep)); }); });
    gallery.querySelector('[data-gallery-open]').addEventListener('click', function () { gallery.querySelectorAll('[data-full]')[current].click(); });
  });
  // Room-card estimates reuse the public endpoint, its default meal plan and its privacy rules.
  var previewForm = document.querySelector('.embedded-stay form[data-price-url]');
  if (previewForm) {
    var previewTimer, previewRevision = 0;
    var roomPrices = Array.from(document.querySelectorAll('[data-preview-room]'));
    function refreshRoomPrices() {
      var version = ++previewRevision; clearTimeout(previewTimer);
      roomPrices.forEach(function (room) { room.querySelector('[data-preview-room-price]').textContent = 'Pick dates and guests below for a personalised quote.'; });
      previewTimer = setTimeout(function () {
        var f = previewForm.elements;
        if (!f.check_in.value || !f.check_out.value || f.check_out.value <= f.check_in.value) return;
        roomPrices.forEach(async function (room) {
          var label = room.querySelector('[data-preview-room-price]'); label.textContent = 'Updating estimate…';
          try {
            var data = new FormData(previewForm); data.set('room', room.dataset.previewRoom); data.set('checkIn', f.check_in.value); data.set('checkOut', f.check_out.value);
            var response = await fetch(previewForm.dataset.priceUrl, { method: 'POST', body: data });
            var price = await response.json(); if (version !== previewRevision) return;
            if (!response.ok || price.errors?.length || !(price.roomCharges > 0) || !(price.nights > 0)) { label.textContent = 'For a personalised offer, fill in your details below and enquire.'; return; }
            var nightlyRate = price.roomCharges / (price.nights * price.roomsCount);
            label.innerHTML = gsPublicComparisonRate(nightlyRate) + new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(nightlyRate) + ' / room / night · estimated for your dates';
          } catch (_) { if (version === previewRevision) label.textContent = 'Estimate unavailable. Please enquire.'; }
        });
      }, 250);
    }
    previewForm.addEventListener('change', function (event) { if (['check_in','check_out','adults','children','rooms'].includes(event.target.name)) refreshRoomPrices(); });
    refreshRoomPrices();
  }
  var quoteButton = document.querySelector('[data-trip-quote]');
  if (quoteButton) quoteButton.addEventListener('click', async function () {
    var form = quoteButton.form, start = form.elements.check_in, end = form.elements.check_out;
    start.required = true; end.required = true;
    end.setCustomValidity(start.value && end.value && end.value <= start.value ? 'Check-out must be after check-in.' : '');
    // A preview needs dates and occupancy; contact information is requested when sending the enquiry.
    if (!start.reportValidity() || !end.reportValidity()) return;
    var data = new FormData(form); data.set('checkIn', start.value); data.set('checkOut', end.value);
    quoteButton.disabled = true; quoteButton.textContent = 'Calculating…';
    try {
      var response = await fetch(form.dataset.priceUrl, { method: 'POST', body: data });
      if (!response.ok) throw new Error('Unable to calculate the quote. Please try again.');
      var estimate = await response.json();
      if (estimate.errors && estimate.errors.length) throw new Error(estimate.errors.join('. '));
      var dialog = document.createElement('dialog'); dialog.className = 'trip-dialog'; dialog.setAttribute('aria-label', 'Your trip quote');
      dialog.innerHTML = '<button class="dialog-close" aria-label="Close trip quote">×</button><div class="trip-layout"><div class="trip-photo"><img alt="Selected property"><h2></h2></div><div class="trip-content"><div class="quote-notice"><strong>This is not the confirmation voucher.</strong><br>This is an estimated quote. Our team will confirm availability and final rates.</div><h2>Your Trip Quote</h2><div class="trip-facts"></div><div class="trip-estimate"></div><div class="trip-actions"><button class="btn btn-outline" data-back>← Back to Search</button><a class="btn btn-wa" target="_blank" rel="noopener">Proceed on WhatsApp →</a></div></div></div>';
      var title = document.querySelector('.property-title').textContent, photo = document.querySelector('.gallery img');
      if (photo) dialog.querySelector('img').src = photo.src;
      dialog.querySelector('.trip-photo h2').textContent = title;
      var room = form.elements.room;
      [['Property', title], ['Check-in', start.value], ['Check-out', end.value], ['Adults', form.elements.adults.value], ['Children', form.elements.children.value], ['Selected room', room.options[room.selectedIndex].text]].forEach(function (fact) { var item = document.createElement('div'); item.textContent = fact[0]; var value = document.createElement('strong'); value.textContent = fact[1]; item.append(value); dialog.querySelector('.trip-facts').append(item); });
      var box = form.querySelector('.price-box');
      dialog.querySelector('.trip-estimate').textContent = 'Estimated quote (subject to availability): ' + (estimate.total != null ? new Intl.NumberFormat('en-IN', { style:'currency', currency:'INR' }).format(estimate.total) + ' including GST' : box.textContent);
      var wa = document.querySelector('[data-advisor-whatsapp], .wa-float'); var href = new URL(wa.href); href.searchParams.set('text', 'Please confirm availability and final rates for ' + title + ', ' + room.options[room.selectedIndex].text + ', ' + start.value + ' to ' + end.value + ', ' + form.elements.adults.value + ' adults and ' + form.elements.children.value + ' children.'); dialog.querySelector('.btn-wa').href = href.href;
      document.body.append(dialog); dialog.showModal();
      var close = dialog.querySelector('.dialog-close'); close.onclick = function () { closeDialog(dialog); quoteButton.focus(); }; dialog.querySelector('[data-back]').onclick = close.onclick; dialog.addEventListener('cancel', function (e) { e.preventDefault(); close.click(); });
    } catch (error) { form.querySelector('.price-box').textContent = error.message; }
    finally { quoteButton.disabled = false; quoteButton.textContent = 'Get Quote →'; }
  });
})();

// Configured category totals only; advisory and independent of quotation pricing.
(function () {
  document.querySelectorAll('[data-quote-option]').forEach(function (option) {
    var room = option.querySelector('[data-inventory-room]'), count = option.querySelector('[data-inventory-count]');
    var label = option.querySelector('[data-inventory-label]'), warning = option.querySelector('[data-inventory-warning]');
    if (!room || !count || !label || !warning) return;
    function updateInventory() {
      var raw = room.options[room.selectedIndex]?.getAttribute('data-units');
      var units = raw == null || raw.trim() === '' ? null : Number(raw), requested = Number(count.value);
      if (units == null || !Number.isFinite(units) || units < 0) {
        label.textContent = 'Category inventory not supplied'; warning.hidden = true; warning.textContent = ''; return;
      }
      label.textContent = 'Total rooms in category: ' + units + ' — live availability not verified.';
      warning.hidden = !(requested > units);
      warning.textContent = requested > units ? 'Requested ' + requested + ' rooms; configured category inventory is ' + units + '. Please verify with the property or choose another category.' : '';
    }
    room.addEventListener('change', updateInventory); count.addEventListener('input', updateInventory); count.addEventListener('change', updateInventory); updateInventory();
  });
})();

// Unsaved Staff quotation price preview. The server remains the pricing authority.
(function () {
  var form = document.querySelector('[data-quote-recalculate]');
  function payment(section, total) {
    var box = section.querySelector('[data-quotation-payment]');
    if (!box) return;
    if (total != null) box.dataset.paymentTotal = String(total);
    var amount = box.querySelector('[data-reported-advance]'), error = box.querySelector('[data-payment-error]');
    var payable = Number(box.dataset.paymentTotal), value = Number(amount.value || 0);
    amount.max = String(payable);
    var valid = Number.isSafeInteger(value) && value >= 0 && value <= payable;
    box.querySelector('[data-payment-total-label]').textContent = '₹' + payable.toLocaleString('en-IN');
    box.querySelector('[data-payment-balance]').textContent = valid ? '₹' + (payable - value).toLocaleString('en-IN') : 'Check advance amount';
    error.textContent = valid ? '' : 'Advance Received must be a non-negative whole-rupee amount no greater than Total Amount.';
    error.hidden = valid;
    amount.setCustomValidity(valid ? '' : error.textContent);
  }
  document.querySelectorAll('[data-confirmation-payment]').forEach(function (confirmation) {
    payment(confirmation);
    confirmation.addEventListener('input', function (event) {
      if (event.target.hasAttribute('data-reported-advance')) payment(confirmation);
    });
  });
  if (!form) return;
  form.querySelectorAll('[data-quote-option]').forEach(function (section) { payment(section); });
  var timer, controller, revision = 0;
  function status(message) {
    form.querySelectorAll('[data-price-status]').forEach(function (node) { node.textContent = message; });
  }
  async function update(version) {
    controller = new AbortController();
    try {
      var response = await fetch(form.dataset.quoteRecalculate, { method: 'POST', body: new FormData(form), signal: controller.signal });
      var data = await response.json();
      if (version !== revision) return;
      if (!response.ok) throw new Error(data.error || 'Could not update price. Please try again.');
      data.options.forEach(function (option) {
        var section = form.querySelector('[data-quote-option="' + option.id + '"]');
        if (!section) return;
        payment(section, option.total);
        var table = section.querySelector('[data-price-breakdown]');
        table.replaceChildren();
        option.rows.forEach(function (row) {
          var tr = document.createElement('tr');
          if (row[0] === 'Total') tr.className = 'total';
          if (row[0] === 'Room margin (internal, before GST)') tr.className = 'internal';
          row.forEach(function (text) { var td = document.createElement('td'); td.textContent = text; tr.append(td); });
          table.append(tr);
        });
        var roomSummary = section.querySelector('[data-combined-room-summary]');
        if (roomSummary && option.roomSummary) roomSummary.textContent = option.roomSummary;
        section.querySelectorAll('[data-extra-room]').forEach(function (row, k) {
          var rate = row.querySelector('[data-extra-room-rate]'), line = option.rateLines && option.rateLines[k];
          if (rate) rate.textContent = line ? line.label : 'Rate could not be resolved.';
        });
        var benchmarks = section.querySelector('[data-price-benchmarks]');
        benchmarks.textContent = option.benchmarks.join(' · ');
        var discount = form.elements['discount_' + option.id];
        var hint = discount && discount.parentElement.querySelector('.hint');
        if (hint) hint.textContent = option.discountHint;
        var discountError = section.querySelector('[data-discount-error]');
        discountError.textContent = option.discountError;
        discountError.hidden = !option.discountError;
        if (discount) discount.setAttribute('aria-invalid', option.discountError ? 'true' : 'false');
        section.querySelector('[data-price-status]').textContent = option.errors.length ? option.errors.join(' ') : 'Price updated. Save to retain your changes.';
      });
    } catch (error) {
      if (version === revision && error.name !== 'AbortError') { status(error.message || 'Could not update price. Please try again.'); form.querySelectorAll('[data-extra-room-rate]').forEach(function (rate) { rate.textContent = 'Rate could not be resolved.'; }); }
    }
  }
  function changed(event) {
    var field = event.target;
    if (/^advance_\d+$/.test(field.name || '')) {
      payment(field.closest('[data-quote-option]'));
      // Balance is display arithmetic, not a second pricing engine. Invalidate pending prices.
    }
    if (!/^(apply_gst|(?:room|in|out|rooms|adults|children|kids|meal|grate|discount|advance|extra|extralabel|addon|addonqty|xroom|xrooms|xgrate)_\d+(?:_\d+)?)$/.test(field.name || '')) return;
    revision++;
    clearTimeout(timer);
    if (controller) controller.abort();
    status('Updating price…');
    form.querySelectorAll('[data-extra-room-rate]').forEach(function (rate) { rate.textContent = 'Resolving rate…'; });
    var version = revision;
    if (event.type === 'change' && (field.tagName === 'SELECT' || field.type === 'checkbox' || field.type === 'date')) update(version);
    else timer = setTimeout(function () { update(version); }, 300);
  }
  form.addEventListener('input', changed);
  form.addEventListener('change', changed);
})();



// Approval uses the saved revision, never unsaved edits from the adjacent form.
(function () {
  var edit = document.querySelector('[data-confirmation-edit]') || document.querySelector('[data-quotation-admin-edit]');
  var approve = document.querySelector('[data-confirmation-approve]') || document.querySelector('[data-quotation-approve]');
  if (!edit || !approve) return;
  edit.addEventListener('input', function () { approve.disabled = true; approve.textContent = 'Save Admin edits before approving'; });
})();

// Recoverable quotation deletion: native dialog handles focus trapping and Escape.
(function () {
  var dialog = document.querySelector('[data-quotation-archive-dialog]');
  if (!dialog || typeof dialog.showModal !== 'function') return;
  var form = dialog.querySelector('[data-quotation-archive-form]'), trigger;
  document.querySelectorAll('[data-quotation-archive-url]').forEach(function (link) {
    link.addEventListener('click', function (event) {
      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); trigger = link; form.reset();
      form.action = link.dataset.quotationArchiveUrl;
      form.elements.reviewed_at.value = link.dataset.archiveVersion;
      form.elements.archive_revision.value = link.dataset.archiveRevision;
      dialog.querySelector('[data-quotation-archive-code]').textContent = link.dataset.archiveCode;
      form.querySelector('[data-archive-submit]').disabled = false;
      dialog.showModal(); dialog.querySelector('[data-archive-cancel]').focus();
    });
  });
  dialog.querySelector('[data-archive-cancel]').addEventListener('click', function () { dialog.close(); });
  dialog.addEventListener('close', function () { if (trigger) trigger.focus(); });
  dialog.addEventListener('click', function (event) { if (event.target === dialog) { var r=dialog.getBoundingClientRect(); if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close(); } });
  form.addEventListener('submit', function () { form.querySelector('[data-archive-submit]').disabled = true; });
})();

// Guest quote page: option tabs, photo counters and the sticky "Accept" bar follow the chosen option.
(function () {
  'use strict'
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return
  var root = document.querySelector('[data-qapp]')
  if (!root || typeof root.querySelectorAll !== 'function' || typeof root.querySelector !== 'function') return
  root.querySelectorAll('[data-qgallery]').forEach(function (g) {
    var track = g.querySelector('.qgallery-track'), count = g.querySelector('[data-qcount]')
    if (!track || !count) return
    var total = track.children.length
    track.addEventListener('scroll', function () {
      var n = Math.round(track.scrollLeft / Math.max(1, track.clientWidth)) + 1
      count.textContent = Math.min(total, Math.max(1, n)) + ' / ' + total
    }, { passive: true })
  })
  var tabs = root.querySelector('[data-qtabs]')
  var opts = root.querySelectorAll('[data-qopt]')
  var barOption = root.querySelector('[data-qbar-option]'), barTotal = root.querySelector('[data-qbar-total]'), barLabel = root.querySelector('[data-qbar-label]')
  function select(id, scroll) {
    opts.forEach(function (o) {
      var on = o.getAttribute('data-qopt') === id
      o.hidden = !on
      if (on) {
        if (barOption) barOption.value = id
        if (barTotal) barTotal.textContent = o.getAttribute('data-qtotal')
        if (barLabel) barLabel.textContent = o.getAttribute('data-qlabel')
      }
    })
    if (tabs) tabs.querySelectorAll('[data-qtab]').forEach(function (t) { t.setAttribute('aria-selected', t.getAttribute('data-qtab') === id ? 'true' : 'false') })
    if (scroll && tabs && tabs.getBoundingClientRect().top < 0) tabs.scrollIntoView({ block: 'start' })
  }
  if (tabs && opts.length > 1) {
    tabs.hidden = false
    root.classList.add('qtabs-on')
    tabs.addEventListener('click', function (e) {
      var t = e.target.closest('[data-qtab]')
      if (t) select(t.getAttribute('data-qtab'), true)
    })
    var hash = (location.hash.match(/^#qopt-(\d+)$/) || [])[1]
    select(hash && root.querySelector('[data-qopt="' + hash + '"]') ? hash : opts[0].getAttribute('data-qopt'), false)
  }
})();

// Property code chips ("GS-014"): click to copy the code.
(function () {
  'use strict'
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest && e.target.closest('[data-copy-code]')
    if (!btn) return
    e.preventDefault()
    var code = btn.getAttribute('data-copy-code')
    function done() { btn.classList.add('copied'); setTimeout(function () { btn.classList.remove('copied') }, 1500) }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, function () {})
  })
})();

// Images with backups: <img data-fallback="url1|url2"> tries the next URL when one fails to load.
(function () {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function' || typeof document.querySelectorAll !== 'function') return
  function next(img) {
    var list = (img.getAttribute('data-fallback') || '').split('|').filter(Boolean)
    if (!list.length) return
    img.setAttribute('data-fallback', list.slice(1).join('|'))
    img.src = list[0]
  }
  document.addEventListener('error', function (e) { var t = e.target; if (t && t.tagName === 'IMG' && t.hasAttribute('data-fallback')) next(t) }, true)
  // Images that failed before this script ran.
  document.querySelectorAll('img[data-fallback]').forEach(function (img) { if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) next(img) })
})();

// Compact header while scrolling (public pages): one class on <html>, updated at most once per frame.
(function () {
  if (typeof window === 'undefined' || !window.addEventListener) return
  var root = document.documentElement, ticking = false, on = false
  function update() {
    ticking = false
    var next = window.scrollY > 40
    if (next !== on) { on = next; root.classList.toggle('is-scrolled', on) }
  }
  window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(update) } }, { passive: true })
  update()
})();
