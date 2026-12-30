/* Consent-first GA4. No Google requests until opt-in; page categories contain no user input. */
(() => {
  'use strict';
  const root = document.getElementById('public-analytics');
  if (!root || window.__gsAnalytics) return;
  window.__gsAnalytics = true;
  const id = 'G-GKM3ZDK7XT';
  const paths = ['/', '/search', '/offers', '/about', '/contact', '/policies/privacy', '/policies/terms', '/policies/cancellation', '/stay/property', '/blog', '/plan', '/enquiry/thanks', '/stays'];
  const path = root.dataset.page;
  if (location.origin !== 'https://gosanchari.com' || !(paths.includes(path) || /^\/blog\/[a-z0-9-]{1,100}$/.test(path) || /^\/destinations\/[a-z0-9-]{2,60}$/.test(path))) return;
  // Enquiry thank-you page: one generate_lead with a fixed channel name (never the enquiry number or form data).
  const leads = ['enquiry_form', 'property_page', 'blog', 'package_builder', 'chat'];
  const lead = path === '/enquiry/thanks' && leads.includes(root.dataset.lead) ? root.dataset.lead : null;
  const key = 'gs-analytics-consent-v1';
  const consentCookie = 'gs_analytics_consent';
  const panel = root.querySelector('[data-consent-panel]');
  const preferences = root.querySelector('[data-consent-settings]');
  let loaded = false;
  let send = null;
  let withdrawn = false;
  let tag;
  const queued = [];
  let choice;
  let consentAt = 0;
  let channel;
  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  panel.appendChild(notice);
  function cookieValue() {
    return document.cookie.split(';').map(c => c.trim()).find(c => c.startsWith(consentCookie + '='))?.slice(consentCookie.length + 1);
  }
  function persist(record) {
    // Rotate a verification marker even on restoration; writing an unchanged value
    // cannot detect browsers that silently refuse writes. This is not a user identifier.
    const next = { value: record.value, at: record.at, check: Math.random().toString(36).slice(2) };
    const raw = JSON.stringify(next);
    const marker = next.value + '.' + next.at + '.' + next.check;
    let localOK = false, cookieOK = false;
    // Attempt both independently: rejection in either store invalidates an old acceptance.
    try {
      localStorage.setItem(key, raw);
      localOK = localStorage.getItem(key) === raw;
    } catch (_) {}
    try {
      document.cookie = consentCookie + '=' + marker + '; Max-Age=15552000; Path=/; SameSite=Lax; Secure';
      cookieOK = cookieValue() === marker;
    } catch (_) {}
    return localOK && cookieOK;
  }
  try {
    const stored = JSON.parse(localStorage.getItem(key) || 'null');
    const age = Date.now() - stored?.at;
    if (stored && Number.isFinite(stored.at) && age >= 0 && age < 180 * 86400000 &&
        ['accepted', 'rejected'].includes(stored.value)) {
      // Reusing consent requires matching, writable stores. Never trust stale read-only acceptance.
      const matched = typeof stored.check === 'string' && cookieValue() === stored.value + '.' + stored.at + '.' + stored.check;
      if (matched && persist(stored)) { choice = stored.value; consentAt = stored.at; }
    }
  } catch (_) { /* Storage unavailable: default to no tracking. */ }
  function start() {
    if (loaded || withdrawn) return;
    loaded = true;
    window['ga-disable-' + id] = false;
    window.dataLayer = window.dataLayer || [];
    function gtag() { queued.push(arguments); window.dataLayer.push(arguments); }
    gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
    gtag('js', new Date());
    const safe = { page_location: 'https://gosanchari.com' + path, page_title: path === '/' ? 'Home' : path.slice(1), page_referrer: '' };
    gtag('config', id, Object.assign({}, safe, {
      send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
      cookie_flags: 'SameSite=Lax;Secure', cookie_expires: 15552000, cookie_update: false,
    }));
    gtag('event', 'page_view', Object.assign({ send_to: id }, safe));
    send = (name, params) => { if (!withdrawn) gtag('event', name, Object.assign({ send_to: id, transport_type: 'beacon' }, params)); };
    if (lead) gtag('event', 'generate_lead', { send_to: id, lead_source: lead });
    tag = document.createElement('script');
    tag.async = true;
    tag.referrerPolicy = 'no-referrer';
    tag.src = 'https://www.googletagmanager.com/gtag/js?id=' + id;
    document.head.appendChild(tag);
  }
  function stop() {
    // This must happen before any storage access, including when every write fails.
    withdrawn = true;
    window['ga-disable-' + id] = true;
    tag?.remove();
    // A slow-loading tag must not later consume our previously queued consent/config/events.
    if (window.dataLayer) for (let i = window.dataLayer.length - 1; i >= 0; i--) {
      if (queued.includes(window.dataLayer[i])) window.dataLayer.splice(i, 1);
    }
    try {
      for (const cookie of document.cookie.split(';')) {
        const name = cookie.trim().split('=')[0];
        if (!/^_ga(?:_|$)/.test(name)) continue;
        for (const domain of ['', '; Domain=gosanchari.com', '; Domain=.gosanchari.com']) {
          document.cookie = name + '=; Max-Age=0; Path=/' + domain + '; SameSite=Lax; Secure';
        }
      }
    } catch (_) { /* Collection remains disabled even when cookie access fails. */ }
  }
  function validWithdrawal(at) {
    return Number.isSafeInteger(at) && at >= consentAt && at <= Date.now() && Date.now() - at < 180 * 86400000;
  }
  function receiveWithdrawal(at, save) {
    if (!validWithdrawal(at)) return;
    stop();
    consentAt = at;
    // BroadcastChannel also works when the sending tab cannot write localStorage.
    // Attempt a durable rejection here, but never depend on successful storage to stop.
    const saved = !save || persist({ value: 'rejected', at });
    panel.hidden = false;
    notice.textContent = saved ? 'Analytics is off. Consent was withdrawn in another tab.' : 'Analytics is off. Your preference could not be saved; tracking will remain off while consent storage is unavailable.';
  }
  window.addEventListener('storage', event => {
    try {
      if (event.storageArea !== localStorage || (event.key !== key && event.key !== null)) return;
      if (event.newValue === null) { receiveWithdrawal(Date.now(), false); return; }
      const record = JSON.parse(event.newValue);
      if (record?.value === 'rejected' && typeof record.check === 'string' && /^[a-z0-9]+$/.test(record.check)) receiveWithdrawal(record.at, false);
      // Cross-tab acceptance never starts this document's analytics.
    } catch (_) { /* Malformed messages cannot grant consent. */ }
  });
  try {
    if (typeof window.BroadcastChannel === 'function') {
      channel = new window.BroadcastChannel('gs-analytics-consent-v1');
      channel.addEventListener('message', event => {
        const message = event.data;
        // This channel carries withdrawal only, never acceptance, identifiers or page data.
        if (message && Object.keys(message).length === 3 && message.version === 1 && message.type === 'withdraw') receiveWithdrawal(message.at, true);
      });
    }
  } catch (_) { /* Native storage events remain available without BroadcastChannel. */ }
  function announceWithdrawal(at) {
    try { channel?.postMessage({ version: 1, type: 'withdraw', at }); } catch (_) {}
  }
  function choose(value) {
    const at = Date.now();
    consentAt = at;
    if (value === 'rejected') { stop(); announceWithdrawal(at); }
    const saved = persist({ value, at });
    if (!saved) {
      stop();
      if (value !== 'rejected') announceWithdrawal(at);
      panel.hidden = false;
      notice.textContent = 'Analytics is off. Your preference could not be saved; tracking will remain off while consent storage is unavailable.';
      return;
    }
    // Never reload after withdrawal, whether persistence succeeded or failed.
    panel.hidden = false;
    if (value === 'accepted' && withdrawn) {
      notice.textContent = 'Analytics remains off on this page. Your choice is saved for your next visit.';
      return;
    }
    notice.textContent = '';
    panel.hidden = true;
    if (value === 'accepted') start();
    preferences.focus();
  }
  root.querySelector('[data-consent-accept]').addEventListener('click', () => choose('accepted'));
  root.querySelector('[data-consent-reject]').addEventListener('click', () => choose('rejected'));
  preferences.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) root.querySelector('[data-consent-reject]').focus();
  });
  panel.hidden = choice === 'accepted' || choice === 'rejected';
  if (choice === 'accepted') start();
  // WhatsApp button clicks: counted separately from enquiries and bookings (a click is not a lead). Only our own
  // number (wa.me/<number>), not "share on WhatsApp" links; the location is a fixed name, never the message text.
  const pageNames = { '/': 'home', '/stay/property': 'property_page', '/enquiry/thanks': 'enquiry_thanks', '/plan': 'package_builder' };
  document.addEventListener?.('click', event => {
    const link = typeof event.target?.closest === 'function' && event.target.closest('a[href*="wa.me/"]');
    if (!link || !send || !/wa\.me\/\d{8,15}(?:[?/]|$)/.test(link.href)) return;
    const where = link.dataset.wa || (link.classList.contains('wa-float') ? 'need_help' : link.closest('header') ? 'header'
      : pageNames[path] || (path.startsWith('/blog/') ? 'blog' : path.startsWith('/destinations/') ? 'destination_page' : path.slice(1).replace(/\//g, '_')));
    send('whatsapp_click', { wa_location: where, page_category: path });
  }, true);
})();
