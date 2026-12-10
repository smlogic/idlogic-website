export const CONSENT_KEY = 'idlogic.analytics-consent.v1';
export const CONSENT_DAYS = 180;
const MAX_AGE = CONSENT_DAYS * 86400000;
const productionHosts = new Set(['idlogic.pl', 'www.idlogic.pl']);

// A controller separated from the UI so the consent boundary can be tested
// without contacting Google or generating artificial production traffic.
export function createAnalyticsController(win, doc, measurementId, language) {
  let choice = null;
  let memoryChoice = null;
  let started = false;
  let expiryTimer;
  const disabledKey = `ga-disable-${measurementId}`;
  const validId = /^G-[A-Z0-9]+$/.test(measurementId);
  const permittedHost = productionHosts.has(win.location.hostname);
  win[disabledKey] = true;

  function read() {
    let value;
    let raw;
    try { raw = win.localStorage.getItem(CONSENT_KEY); }
    catch { raw = JSON.stringify(memoryChoice); }
    try { value = JSON.parse(raw || 'null'); } catch { return null; }
    if (!value || value.version !== 1 || !['granted', 'denied'].includes(value.state)
      || !Number.isFinite(value.savedAt) || value.savedAt > Date.now()
      || Date.now() - value.savedAt >= MAX_AGE) return null;
    return value;
  }

  function clearAnalyticsCookies() {
    for (const entry of doc.cookie.split(';')) {
      const name = entry.trim().split('=')[0];
      if (/^idlogic_ga(?:_|$)/.test(name)) {
        doc.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax; Secure`;
      }
    }
  }

  function pageUrl() { return `${win.location.origin}${win.location.pathname}`; }
  function referrer() {
    try { return new URL(doc.referrer).origin + '/'; } catch { return ''; }
  }
  function start() {
    if (started || !validId || !permittedHost || choice !== 'granted') return;
    started = true;
    win[disabledKey] = false;
    win.dataLayer = win.dataLayer || [];
    win.gtag = function () { win.dataLayer.push(arguments); };
    win.gtag('consent', 'default', {
      analytics_storage: 'denied', ad_storage: 'denied',
      ad_user_data: 'denied', ad_personalization: 'denied'
    });
    win.gtag('consent', 'update', { analytics_storage: 'granted' });
    win.gtag('js', new Date());
    win.gtag('config', measurementId, {
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      cookie_domain: 'none',
      cookie_prefix: 'idlogic',
      cookie_expires: CONSENT_DAYS * 86400,
      cookie_update: false,
      cookie_flags: 'SameSite=Lax;Secure',
      page_location: pageUrl(),
      page_referrer: referrer()
    });
    win.gtag('event', 'page_view', {
      page_location: pageUrl(), page_referrer: referrer(),
      page_title: doc.title, page_language: language
    });
    const tag = doc.createElement('script');
    tag.async = true;
    tag.id = 'idlogic-google-analytics';
    tag.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
    doc.head.appendChild(tag);
  }

  function apply(record) {
    const hadStarted = started;
    choice = record?.state || null;
    win.clearTimeout(expiryTimer);
    if (choice === 'granted') {
      start();
      expiryTimer = win.setTimeout(() => refresh(), Math.min(record.savedAt + MAX_AGE - Date.now(), 2147483647));
    } else {
      win[disabledKey] = true;
      clearAnalyticsCookies();
      // Remove the already-loaded Google code on withdrawal, including queued
      // automatic measurements. Refusal before activation never loads it.
      if (hadStarted) win.location.reload();
    }
    return choice;
  }

  function refresh() { return apply(read()); }
  function decide(state) {
    if (!['granted', 'denied'].includes(state)) return;
    const record = { version: 1, state, savedAt: Date.now() };
    memoryChoice = record;
    try { win.localStorage.setItem(CONSENT_KEY, JSON.stringify(record)); } catch { /* Per-page choice still works with blocked storage. */ }
    apply(record);
  }

  function track(action, placement) {
    if (choice !== 'granted' || !started || win[disabledKey]) return;
    const fresh = read();
    if (fresh?.state !== 'granted') { apply(fresh); return; }
    const names = ['configurator_open', 'demo_preview', 'demo_open', 'contact_click'];
    if (!names.includes(action)) return;
    win.gtag('event', action, {
      page_language: language,
      placement: ['header', 'footer', 'content'].includes(placement) ? placement : 'content',
      page_location: pageUrl(),
      transport_type: 'beacon'
    });
  }

  return { refresh, decide, track, getChoice: () => choice };
}

export function initConsentBanner() {
  const panel = document.getElementById('analytics-consent');
  if (!panel) return;
  const controller = createAnalyticsController(window, document, panel.dataset.measurementId, panel.dataset.language);
  const openers = document.querySelectorAll('[data-consent-open]');
  const close = panel.querySelector('[data-consent-close]');
  const title = panel.querySelector('#consent-title');
  const status = document.querySelector('[data-consent-status]');
  let returnFocus = null;
  let revealTimer;

  function hide() {
    window.clearTimeout(revealTimer);
    panel.hidden = true;
    returnFocus?.focus({ preventScroll: true });
    returnFocus = null;
  }
  function show(manual = false) {
    window.clearTimeout(revealTimer);
    close.hidden = !controller.getChoice();
    panel.hidden = false;
    if (manual) title.focus({ preventScroll: true });
  }
  function sync() {
    if (controller.refresh()) hide();
    else {
      window.clearTimeout(revealTimer);
      revealTimer = window.setTimeout(() => show(), 1800);
    }
  }
  function choose(state) {
    hide();
    controller.decide(state);
    status.textContent = panel.dataset.savedMessage;
  }
  panel.querySelector('[data-consent-accept]').addEventListener('click', () => choose('granted'));
  panel.querySelector('[data-consent-reject]').addEventListener('click', () => choose('denied'));
  close.addEventListener('click', hide);
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && controller.getChoice()) hide();
  });
  openers.forEach((opener) => {
    opener.hidden = false;
    opener.addEventListener('click', () => { returnFocus = opener; show(true); });
  });
  window.addEventListener('storage', (event) => { if (event.key === CONSENT_KEY || event.key === null) sync(); });
  window.addEventListener('pageshow', sync);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync();
  });
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link) return;
    const placement = link.closest('header') ? 'header' : link.closest('footer') ? 'footer' : 'content';
    let target;
    try { target = new URL(link.href, window.location.href); } catch { return; }
    if (link.hasAttribute('data-demo-open') && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      controller.track('demo_preview', placement);
    } else if (target.hostname === 'configurator.idlogic.pl') controller.track('configurator_open', placement);
    else if (target.hostname === 'demo.idlogic.pl') controller.track('demo_open', placement);
    else if (target.protocol === 'mailto:' || target.protocol === 'tel:') controller.track('contact_click', placement);
  });
  sync();
}
