import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalyticsController, CONSENT_KEY, CONSENT_DAYS } from '../src/scripts/analytics-consent.js';

const id = 'G-5JWWRS11EM';
function fixture({ state = null, age = 0, host = 'idlogic.pl', brokenStorage = false } = {}) {
  const saved = state ? JSON.stringify({ version: 1, state, savedAt: Date.now() - age }) : null;
  const storage = new Map(saved ? [[CONSENT_KEY, saved]] : []);
  const scripts = [];
  const deleted = [];
  const timers = new Map();
  let reloads = 0;
  let timerId = 0;
  const win = {
    location: { hostname: host, origin: `https://${host}`, pathname: '/smart-home/',
      href: `https://${host}/smart-home/?email=private@example.com#secret`, reload: () => { reloads++; } },
    localStorage: {
      getItem: key => { if (brokenStorage) throw Error('Storage blocked'); return storage.get(key) ?? null; },
      setItem: (key, value) => { if (brokenStorage) throw Error('Storage blocked'); storage.set(key, value); }
    },
    setTimeout: (callback, ms) => { timers.set(++timerId, { callback, ms }); return timerId; },
    clearTimeout: handle => timers.delete(handle)
  };
  const doc = {
    title: 'Smart home | IDLogic', referrer: 'https://example.com/?email=private@example.com',
    createElement: name => ({ tagName: name }), head: { appendChild: node => scripts.push(node) },
    get cookie() { return 'idlogic_ga=one; idlogic_ga_5JWWRS11EM=two; unrelated=keep'; },
    set cookie(value) { deleted.push(value); }
  };
  const controller = createAnalyticsController(win, doc, id, 'pl');
  return { win, doc, storage, scripts, deleted, timers, controller,
    commands: () => (win.dataLayer || []).map(args => [...args]), reloads: () => reloads };
}

test('a first visit and a refusal never load Google or send any analytics', () => {
  const f = fixture();
  assert.equal(f.controller.refresh(), null);
  f.controller.track('configurator_open', 'header');
  f.controller.decide('denied');
  assert.equal(f.controller.refresh(), 'denied');
  assert.deepEqual(f.scripts, []);
  assert.deepEqual(f.commands(), []);
  assert.equal(f.reloads(), 0);
  assert.equal(JSON.parse(f.storage.get(CONSENT_KEY)).state, 'denied');
});

test('an explicit acceptance loads one tag and sends exactly one page view', () => {
  const f = fixture();
  f.controller.refresh();
  f.controller.decide('granted');
  f.controller.refresh();
  f.controller.decide('granted');
  assert.equal(f.scripts.length, 1);
  assert.equal(f.scripts[0].src, `https://www.googletagmanager.com/gtag/js?id=${id}`);
  assert.equal(f.commands().filter(x => x[0] === 'event' && x[1] === 'page_view').length, 1);
  const consent = f.commands().filter(x => x[0] === 'consent');
  assert.equal(consent[0][2].ad_storage, 'denied');
  assert.equal(consent[0][2].ad_user_data, 'denied');
  assert.equal(consent[0][2].ad_personalization, 'denied');
  assert.deepEqual(consent[1][2], { analytics_storage: 'granted' });
  assert.equal(f.commands().find(x => x[0] === 'config')[2].allow_google_signals, false);
});

test('saved acceptance and saved refusal work on subsequent pages', () => {
  const accepted = fixture({ state: 'granted' });
  assert.equal(accepted.controller.refresh(), 'granted');
  assert.equal(accepted.scripts.length, 1);
  const rejected = fixture({ state: 'denied' });
  assert.equal(rejected.controller.refresh(), 'denied');
  assert.equal(rejected.scripts.length, 0);
});

test('expired, future or malformed choices cannot authorize analytics', () => {
  for (const age of [CONSENT_DAYS * 86400000 + 1, -86400000]) {
    const f = fixture({ state: 'granted', age });
    assert.equal(f.controller.refresh(), null);
    assert.equal(f.scripts.length, 0);
  }
  for (const data of ['{broken', '{"state":"granted"}', '{"version":1,"state":"maybe","savedAt":0}']) {
    const f = fixture(); f.storage.set(CONSENT_KEY, data);
    assert.equal(f.controller.refresh(), null);
    assert.equal(f.scripts.length, 0);
  }
});

test('withdrawal disables measurement, removes only this site’s analytics cookies and reloads', () => {
  const f = fixture(); f.controller.decide('granted');
  const before = f.commands().length;
  f.controller.decide('denied');
  f.controller.track('contact_click', 'footer');
  assert.equal(f.win[`ga-disable-${id}`], true);
  assert.equal(f.commands().length, before);
  assert.equal(f.reloads(), 1);
  assert.ok(f.deleted.some(c => c.startsWith('idlogic_ga=')));
  assert.ok(f.deleted.every(c => !c.startsWith('unrelated=')));
});

test('withdrawal in another tab stops subsequent events', () => {
  const f = fixture(); f.controller.decide('granted');
  f.storage.set(CONSENT_KEY, JSON.stringify({ version: 1, state: 'denied', savedAt: Date.now() }));
  f.controller.track('configurator_open', 'header');
  assert.equal(f.reloads(), 1);
  assert.equal(f.commands().filter(c => c[1] === 'configurator_open').length, 0);
});

test('corrupted saved consent after activation cannot keep measurement running', () => {
  const f = fixture(); f.controller.decide('granted');
  f.storage.set(CONSENT_KEY, '{broken');
  assert.equal(f.controller.refresh(), null);
  assert.equal(f.win[`ga-disable-${id}`], true);
  assert.equal(f.reloads(), 1);
});

test('events do not include URL query data, fragments, referrer queries or arbitrary action text', () => {
  const f = fixture(); f.controller.decide('granted');
  f.controller.track('configurator_open', 'header');
  f.controller.track('private@example.com', 'anything');
  const events = f.commands().filter(c => c[0] === 'event');
  assert.deepEqual(events.map(c => c[1]), ['page_view', 'configurator_open']);
  assert.equal(events[0][2].page_location, 'https://idlogic.pl/smart-home/');
  assert.equal(events[0][2].page_referrer, 'https://example.com/');
  assert.ok(!JSON.stringify(f.commands()).includes('private@example.com'));
  assert.ok(!JSON.stringify(f.commands()).includes('#secret'));
});

test('local and preview builds never send traffic to the production property', () => {
  for (const host of ['localhost', 'preview.example.com', 'idlogic.pl.example.com']) {
    const f = fixture({ host }); f.controller.decide('granted');
    f.controller.track('demo_open', 'content');
    assert.equal(f.scripts.length, 0);
    assert.deepEqual(f.commands(), []);
  }
});

test('blocked storage does not break the page or imply consent', () => {
  const f = fixture({ brokenStorage: true });
  assert.equal(f.controller.refresh(), null);
  assert.equal(f.scripts.length, 0);
  f.controller.decide('granted');
  assert.equal(f.controller.refresh(), 'granted');
  assert.equal(f.scripts.length, 1);
  f.controller.decide('denied');
  assert.equal(f.win[`ga-disable-${id}`], true);
});
