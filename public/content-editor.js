// Admin content editing: property FAQ rows (add/remove) and the blog rich-text editor.
// Loaded only on the property Add/Edit pages and the blog editor (not part of app.js).

// Property SEO Details: repeatable FAQ rows (question + answer) with add / remove.
(function () {
  'use strict'
  document.querySelectorAll('[data-faq-editor]').forEach(function (box) {
    var list = box.querySelector('[data-faq-list]'), tpl = box.querySelector('[data-faq-template]'), add = box.querySelector('[data-faq-add]')
    var max = parseInt(box.getAttribute('data-faq-max'), 10) || 20
    if (!list || !tpl || !add) return
    function sync() { add.hidden = list.querySelectorAll('[data-faq-row]').length >= max }
    add.addEventListener('click', function () {
      if (list.querySelectorAll('[data-faq-row]').length >= max) return
      list.appendChild(tpl.content.cloneNode(true))
      var rows = list.querySelectorAll('[data-faq-row]'), input = rows[rows.length - 1].querySelector('input')
      if (input) input.focus()
      sync()
    })
    list.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-faq-remove]')
      if (!btn) return
      var row = btn.closest('[data-faq-row]')
      if (row) row.remove()
      sync()
      add.focus()
    })
    sync()
  })
})();

// Blog: small rich-text editor (no library). The server sanitizes whatever is submitted (src/lib/sanitize.ts);
// without JavaScript the plain HTML textarea is used instead.
(function () {
  'use strict'
  document.querySelectorAll('[data-rich-editor]').forEach(function (box) {
    var area = box.querySelector('[data-rich-area]'), source = box.querySelector('[data-rich-source]')
    var picker = box.querySelector('[data-rich-image]'), status = box.querySelector('[data-rich-status]')
    if (!area || !source || !document.execCommand) return
    area.hidden = false
    source.hidden = true
    try { document.execCommand('defaultParagraphSeparator', false, 'p') } catch (e) { /* older browsers */ }
    if (!area.innerHTML.trim()) area.innerHTML = '<p><br></p>'
    function sync() { source.value = area.innerHTML }
    function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') }
    var saved = null
    function keep() { var s = window.getSelection(); if (s && s.rangeCount && area.contains(s.anchorNode)) saved = s.getRangeAt(0).cloneRange() }
    function restore() { area.focus(); if (saved) { var s = window.getSelection(); s.removeAllRanges(); s.addRange(saved) } }
    area.addEventListener('keyup', keep); area.addEventListener('mouseup', keep); area.addEventListener('input', function () { keep(); sync() })
    area.addEventListener('paste', function (e) {
      // Pasted text keeps its paragraphs but not its original formatting.
      var text = (e.clipboardData || window.clipboardData).getData('text/plain')
      if (text == null) return
      e.preventDefault()
      var html = text.split(/\n{2,}/).map(function (para) { return '<p>' + esc(para).replace(/\n/g, '<br>') + '</p>' }).join('')
      document.execCommand('insertHTML', false, html)
      sync()
    })
    box.querySelectorAll('[data-cmd]').forEach(function (btn) {
      btn.addEventListener('mousedown', function (e) { e.preventDefault() })
      btn.addEventListener('click', function () {
        var cmd = btn.getAttribute('data-cmd'), arg = null
        restore()
        if (cmd.indexOf('formatBlock:') === 0) { arg = '<' + cmd.slice(12) + '>'; cmd = 'formatBlock' }
        if (cmd === 'link') {
          var url = window.prompt('Link address (https://… or /page):', 'https://')
          if (!url || url === 'https://') return
          if (!/^(https?:\/\/|mailto:|tel:|\/|#)/i.test(url)) { window.alert('Use a link that starts with https://, http://, mailto:, tel: or /'); return }
          cmd = 'createLink'; arg = url
        }
        if (cmd === 'image') { picker.value = ''; picker.click(); return }
        document.execCommand(cmd, false, arg)
        keep(); sync()
      })
    })
    picker && picker.addEventListener('change', function () {
      var file = picker.files && picker.files[0]
      if (!file) return
      var alt = window.prompt('Describe this image (alt text):', '') || ''
      var data = new FormData(); data.append('image', file)
      if (status) status.textContent = 'Uploading image…'
      fetch(box.getAttribute('data-upload-url'), { method: 'POST', body: data, credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Upload failed'); return j }) })
        .then(function (j) {
          restore()
          document.execCommand('insertHTML', false, '<p><img src="' + esc(j.url) + '" alt="' + esc(alt) + '"></p>')
          sync()
          if (status) status.textContent = 'Image added.'
        })
        .catch(function (err) { if (status) status.textContent = err.message || 'Upload failed.' })
    })
    var formEl = box.closest('form')
    if (formEl) formEl.addEventListener('submit', sync)
  })
  // Suggest a slug from the title until the slug is edited by hand.
  document.querySelectorAll('[data-blog-form]').forEach(function (f) {
    var title = f.querySelector('[data-blog-title]'), slug = f.querySelector('[data-blog-slug]')
    if (!title || !slug || slug.value) return
    var touched = false
    slug.addEventListener('input', function () { touched = true })
    title.addEventListener('input', function () {
      if (touched) return
      slug.value = title.value.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
    })
  })
})();

// Amenities / facilities tick-boxes: a search box that filters the tiles as you type (ignoring case, spaces and
// punctuation), so staff find an existing item instead of adding a duplicate. Works for room blocks added later.
;(function () {
  'use strict'
  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '') }
  function labelOf(tile) { var spans = tile.querySelectorAll('span'); return spans.length ? spans[spans.length - 1].textContent : tile.textContent }
  function filter(wrap) {
    var input = wrap.querySelector('[data-tiles-search]'), count = wrap.querySelector('[data-tiles-count]'), empty = wrap.querySelector('[data-tiles-empty]')
    if (!input) return
    var words = input.value.toLowerCase().split(/\s+/).map(norm).filter(Boolean)
    var tiles = wrap.querySelectorAll('.tiles > .tile'), shown = 0
    tiles.forEach(function (tile) {
      var label = norm(labelOf(tile))
      var match = !words.length || words.every(function (w) { return label.indexOf(w) !== -1 })
      tile.hidden = !match
      if (match) shown++
    })
    if (count) count.textContent = words.length ? shown + ' of ' + tiles.length : tiles.length + ' items'
    if (empty) empty.hidden = !(words.length && !shown)
  }
  function setup(root) {
    (root.querySelectorAll ? root : document).querySelectorAll('[data-tiles-search-row]').forEach(function (row) {
      if (row.dataset.ready) return
      row.dataset.ready = '1'
      row.hidden = false
      var wrap = row.closest('[data-tiles-wrap]')
      if (wrap) filter(wrap)
    })
  }
  document.addEventListener('input', function (e) {
    var input = e.target.closest && e.target.closest('[data-tiles-search]')
    if (input) filter(input.closest('[data-tiles-wrap]'))
  })
  // Enter in the search box must not submit the whole property form.
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.target.closest && e.target.closest('[data-tiles-search]')) e.preventDefault()
  })
  setup(document)
  // Room blocks added with "Add Next Room Category", and tiles added with "Add New …".
  new MutationObserver(function (records) {
    records.forEach(function (r) {
      r.addedNodes.forEach(function (n) {
        if (n.nodeType !== 1) return
        setup(n)
        var wrap = n.closest && n.closest('[data-tiles-wrap]')
        if (wrap) filter(wrap)
      })
    })
  }).observe(document.body, { childList: true, subtree: true })
})();

// Payment links: "Copy link" buttons, and "Find booking" that fills the reference, guest name and phone.
;(function () {
  'use strict'
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-copy-text]')
    if (!btn) return
    var text = btn.getAttribute('data-copy-text'), label = btn.textContent
    function done(ok) { btn.textContent = ok ? 'Copied!' : 'Copy failed — select the link and copy it'; setTimeout(function () { btn.textContent = label }, 2000) }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true) }, function () { done(false) })
    else { var src = document.querySelector('[data-copy-source]'); if (src) { src.select(); done(document.execCommand('copy')) } else done(false) }
  })
  document.querySelectorAll('[data-booking-lookup]').forEach(function (box) {
    var input = box.querySelector('[data-lookup-input]'), list = box.querySelector('[data-lookup-results]'), form = box.closest('form'), timer = null, seq = 0
    if (!input || !list || !form) return
    function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') }
    function fill(item) {
      ;[['ref', item.ref], ['guest_name', item.guest_name], ['guest_phone', item.guest_phone]].forEach(function (p) {
        var f = form.querySelector('[data-fill="' + p[0] + '"]'); if (f && p[1]) f.value = p[1]
      })
      list.hidden = true; input.value = item.ref
      var amount = form.querySelector('[name=amount]'); if (amount) amount.focus()
    }
    input.addEventListener('input', function () {
      clearTimeout(timer)
      var q = input.value.trim()
      if (q.length < 2) { list.hidden = true; return }
      timer = setTimeout(function () {
        var mine = ++seq
        fetch(box.getAttribute('data-lookup-url') + '?q=' + encodeURIComponent(q), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
          .then(function (r) { return r.json() })
          .then(function (j) {
            if (mine !== seq) return
            var items = j.results || []
            list.innerHTML = items.length ? items.map(function (it, i) {
              return '<li><button type="button" class="linklike" data-pick="' + i + '"><strong>' + esc(it.ref) + '</strong> · ' + esc(it.guest_name) + (it.property ? ' · ' + esc(it.property) : '') + (it.check_in ? ' · ' + esc(it.check_in) : '') + '</button></li>'
            }).join('') : '<li class="muted small">No booking found. Type the details below.</li>'
            list.hidden = false
            list.querySelectorAll('[data-pick]').forEach(function (b) { b.addEventListener('click', function () { fill(items[+b.getAttribute('data-pick')]) }) })
          })
          .catch(function () { list.hidden = true })
      }, 250)
    })
  })
})();
