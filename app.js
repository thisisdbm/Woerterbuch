/* Wörterbuch — offline German ⇄ English dictionary (PWA) */
'use strict';

const DATA = 'data/';
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const qInput = $('#q');
const LS = {
  get(k, d) { try { const v = localStorage.getItem('wb.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('wb.' + k, JSON.stringify(v)); } catch {} },
};

/* ---- theme: 'auto' follows the iPhone, 'light' / 'dark' force it */
function applyTheme(t = LS.get('theme', 'auto')) {
  const root = document.documentElement;
  if (t === 'light' || t === 'dark') root.dataset.theme = t; else delete root.dataset.theme;
  const bg = { light: '#f6f4ef', dark: '#0f1012' };
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => {
    const own = m.media.includes('dark') ? 'dark' : 'light';
    m.content = bg[t === 'light' || t === 'dark' ? t : own];
  });
}
applyTheme();

/* ------------------------------------------------------------ keys (must match build_data.py) */
function fold(s) {
  s = String(s).trim().toLowerCase().replace(/ß|ẞ/g, 'ss');
  s = s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/’/g, "'").replace(/\s+/g, ' ');
  return s;
}
function enKey(s) { return fold(s).replace(/^(to|a|an|the)\s+/i, ''); }
function pad(k) { return Array.from((k + '___').slice(0, 3)).map(c => (c >= 'a' && c <= 'z') ? c : '_').join(''); }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ------------------------------------------------------------ data layer */
let META = null;            // meta in use
let shardSets = null;       // {de:Set, en:Set}
const mem = new Map();      // path -> Promise<json>
const cacheName = v => 'wb-data-' + v;

async function loadMeta() {
  const installed = LS.get('installedMeta', null);
  let net = null;
  try {
    const r = await fetch(DATA + 'meta.json', { cache: 'no-store' });
    if (r.ok) net = await r.json();
  } catch {}
  META = installed || net;
  if (!META) throw new Error('offline-no-data');
  window.NET_META = net;
  shardSets = { de: new Set(META.shards.de), en: new Set(META.shards.en) };
}

function shardOf(ns, key) {
  const p = pad(key);
  if (shardSets[ns].has(p)) return p;
  if (shardSets[ns].has(p.slice(0, 2))) return p.slice(0, 2);
  return null;
}

async function getJSON(path) {
  if (mem.has(path)) return mem.get(path);
  const pr = (async () => {
    const url = new URL(DATA + path, location.href).href;
    let cache = null;
    try { cache = await caches.open(cacheName(META.version)); } catch {}
    if (cache) {
      const hit = await cache.match(url);
      if (hit) return hit.json();
    }
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if (cache) { try { await cache.put(url, r.clone()); } catch {} }
    return r.json();
  })();
  mem.set(path, pr);
  pr.catch(() => mem.delete(path));
  if (mem.size > 60) { const first = mem.keys().next().value; if (first !== path) mem.delete(first); }
  return pr;
}

async function shard(ns, key) {
  const name = shardOf(ns, key);
  if (!name) return { e: {}, f: {} };
  return getJSON(`${ns}/${name}.json`);
}
async function dingLine(id) {
  const c = META.dingChunk || 1500;
  const arr = await getJSON(`dl/${Math.floor(id / c)}.json`);
  return arr[id % c];
}
async function dingLines(ids) { return Promise.all(ids.map(dingLine)); }

/* ------------------------------------------------------------ offline download */
async function downloadAll(onProgress, meta = window.NET_META || META) {
  const cache = await caches.open(cacheName(meta.version));
  const files = meta.files;
  const total = files.reduce((a, f) => a + f[1], 0);
  let done = 0, i = 0, failed = 0;
  async function worker() {
    while (i < files.length) {
      const [path, size] = files[i++];
      const url = new URL(DATA + path, location.href).href;
      let ok = !!(await cache.match(url));
      for (let attempt = 0; !ok && attempt < 3; attempt++) {
        try {
          const r = await fetch(url, { cache: 'no-store' });
          if (r.ok) { await cache.put(url, r); ok = true; }
        } catch { await new Promise(res => setTimeout(res, 800)); }
      }
      if (!ok) failed++;
      done += size;
      onProgress(done / total, done, total);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  if (failed) throw new Error(failed + ' Dateien fehlgeschlagen');
  await cache.put(new URL(DATA + 'meta.json', location.href).href, new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
  LS.set('installedMeta', meta);
  for (const k of await caches.keys()) if (k.startsWith('wb-data-') && k !== cacheName(meta.version)) await caches.delete(k);
  try { await navigator.storage?.persist?.(); } catch {}
  META = meta; shardSets = { de: new Set(meta.shards.de), en: new Set(meta.shards.en) }; mem.clear();
}
const isInstalled = () => !!LS.get('installedMeta', null);
const mb = b => (b / 1e6).toFixed(b > 1e7 ? 0 : 1) + ' MB';

/* ------------------------------------------------------------ speech */
let voices = [];
function loadVoices() { voices = speechSynthesis?.getVoices?.() || []; }
if ('speechSynthesis' in window) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
function speak(text, lang = 'de-DE') {
  if (!('speechSynthesis' in window)) return toast('Sprachausgabe nicht verfügbar');
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  const pref = voices.filter(v => v.lang && v.lang.replace('_', '-').startsWith(lang.slice(0, 2)));
  const best = pref.find(v => /premium|enhanced|erweitert/i.test(v.name)) || pref.find(v => v.lang.replace('_', '-') === lang) || pref[0];
  if (best) u.voice = best;
  u.rate = LS.get('rate', 0.92);
  speechSynthesis.speak(u);
}
const SPK = '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 010 7M18 6a8.5 8.5 0 010 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const STAR = '<svg viewBox="0 0 24 24" width="21" height="21"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9 6.8 19.6l1-5.8L3.5 9.7l5.9-.8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const STAR_ON = STAR.replace('fill="none"', 'fill="currentColor"');

/* ------------------------------------------------------------ helpers */
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
const ART = { m: 'der', f: 'die', n: 'das', pl: 'die' };
function dingText(s) {
  return esc(s)
    .replace(/\{([^}]*)\}/g, '<span class="gram">$1</span>')
    .replace(/\[([^\]]*)\]/g, '<span class="reg">$1</span>')
    .replace(/&lt;[^&]*?&gt;/g, '');
}
function cleanDing(s) {
  return String(s).replace(/\{[^}]*\}|\[[^\]]*\]|<[^>]*>|\/[A-Z][^/]*\//g, '').replace(/\([^)]*\)/g, '').replace(/[⇆⇔↔→←†©®™●◊]/g, '').replace(/\s+/g, ' ').replace(/\s+([;,.!?])/g, '$1').trim().replace(/^[,;:]+|[,;:]+$/g, '');
}
function splitVariants(s) {
  const out = []; let depth = 0, cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ('{[(<'.includes(ch)) depth++;
    else if ('}])>'.includes(ch)) depth = Math.max(0, depth - 1);
    if (depth === 0 && s.startsWith('; ', i)) { out.push(cur.trim()); cur = ''; i++; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const DE_OBJ = /^((sich|etw\.|jdn\.|jdm\.|jds\.|jdm\.\/jdn\.|jdn\.\/etw\.|jdm\.\/etw\.|etw\.\/jdn\.)\s+)+/;
function dingGender(variant) {
  const m = variant.match(/\{(m|f|n|pl)\}/); return m ? m[1] : '';
}
// German text with every word tappable
function tokens(text, hi) {
  return esc(text).replace(/[A-Za-zÄÖÜäöüßẞ]+(?:-[A-Za-zÄÖÜäöüß]+)*/g, w => `<span class="tok${hi && hi.has(fold(w)) ? ' hl' : ''}" data-w="${w}">${w}</span>`);
}
function link(ns, key) { return `#${ns}/${encodeURIComponent(key)}`; }

/* ------------------------------------------------------------ state + routing */
let dir = LS.get('dir', 'auto');
const history_ = () => LS.get('history', []);
function addHistory(item) {
  const h = history_().filter(x => !(x.ns === item.ns && x.key === item.key));
  h.unshift(item); LS.set('history', h.slice(0, 60));
  logAct('look');
}
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/* ---- activity: streak + daily goal (stored per day number) */
const today = () => dayNumber();
const acts = () => LS.get('act', {});
function logAct(kind, n = 1) {
  const a = acts(), d = today();
  a[d] = a[d] || {}; a[d][kind] = (a[d][kind] || 0) + n;
  for (const k of Object.keys(a)) if (+k < d - 120) delete a[k];
  LS.set('act', a);
}
function streak() { const a = acts(); let d = today(); if (!a[d]) d--; let s = 0; while (a[d]) { s++; d--; } return s; }
const learnedOn = d => { const x = acts()[d] || {}; return (x.rev || 0) + (x.quiz || 0); };
const goal = () => LS.get('goal', 10);

/* ---- deck: saved words are flashcards (Leitner boxes with growing intervals) */
const INT = [0, 1, 2, 4, 8, 16, 32, 64, 120];
function newCard(x) {
  return { ns: x.ns, key: x.key, h: x.h, gen: x.gen || '', m: x.m || x.g || '', ex: x.ex || null, k: x.k || '', de: x.de || '',
    src: x.src || 'dict', box: 0, due: today(), reps: 0, lapses: 0, added: today() };
}
function deck() {
  let d = LS.get('deck', null);
  if (!d) { d = LS.get('saved', []).map(newCard); LS.set('deck', d); }   // starred words from earlier versions become cards
  return d;
}
const saveDeck = d => LS.set('deck', d);
const cid = c => c.ns + ':' + c.key;
const inDeck = (ns, key) => deck().some(c => c.ns === ns && c.key === key);
function toggleCard(item) {
  let d = deck();
  if (d.some(c => c.ns === item.ns && c.key === item.key)) { saveDeck(d.filter(c => !(c.ns === item.ns && c.key === item.key))); return false; }
  d.unshift(newCard(item)); saveDeck(d); return true;
}
const dueCards = () => deck().filter(c => c.due <= today());
function grade(c, g) {
  c.reps++;
  if (g === 0) { c.box = 0; c.lapses++; c.due = today(); }
  else if (g === 1) { c.box = Math.max(1, c.box); c.due = today() + Math.max(1, Math.round(INT[c.box] / 2)); }
  else { c.box = Math.min(INT.length - 1, c.box + 1); c.due = today() + INT[c.box]; }
}
function nextLabel(c, g) {
  if (g === 0) return 'gleich';
  const box = g === 1 ? Math.max(1, c.box) : Math.min(INT.length - 1, c.box + 1);
  const days = g === 1 ? Math.max(1, Math.round(INT[box] / 2)) : INT[box];
  return days === 1 ? '1 Tag' : days < 60 ? days + ' Tage' : Math.round(days / 30) + ' Mon.';
}
const dots = c => `<span class="lv">${[1, 2, 3, 4, 5].map(i => `<i class="${c.box >= i ? 'on' : ''}"></i>`).join('')}</span>`;
function stripArt(h, gen) { const a = ART[gen]; return a && h.startsWith(a + ' ') ? h.slice(a.length + 1) : h; }
const CARDS_ICO = '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="4" y="6.5" width="13" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 4.5h9.5A2.5 2.5 0 0120 7v9.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const CHECK_ICO = '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const FLAME = '<svg class="flame" viewBox="0 0 24 24"><path d="M12 2.5c.6 3.2-1.4 4.9-3 6.7C7.4 11 6 12.9 6 15.4 6 19 8.8 21.5 12 21.5s6-2.5 6-6.1c0-2.6-1.3-4.4-2.6-5.7-.3 1.4-1 2.4-2.1 2.9.4-3.6-.3-7.1-1.3-10.1z" fill="currentColor"/></svg>';
function learnBtn(item) {
  const on = inDeck(item.ns, item.key);
  return `<button class="pill ${on ? 'on' : ''}" data-learn='${esc(JSON.stringify(item))}'>${on ? CHECK_ICO + 'Im Wortschatz' : CARDS_ICO + 'Lernen'}</button>`;
}

const ADD_ICO = '<svg viewBox="0 0 24 24" width="24" height="24"><rect x="7" y="7.5" width="13" height="12" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M9.5 4.5h9A2.5 2.5 0 0121 7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><circle cx="6.5" cy="17.5" r="4.2" fill="var(--card)" stroke="currentColor" stroke-width="1.9"/><path d="M6.5 15.6v3.8M4.6 17.5h3.8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';
const DONE_ICO = '<svg viewBox="0 0 24 24" width="24" height="24"><rect x="5" y="7.5" width="14" height="12" rx="2.6" fill="currentColor" opacity=".18"/><rect x="5" y="7.5" width="14" height="12" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M8.5 4.5h9A2.5 2.5 0 0120 7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M8.6 13.6l2.4 2.4 4.6-4.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// header button on entry pages: add / remove the word from the flashcards
function setTopLearn(item) { const b = $('#learnTop'); b._item = item; b.hidden = false; paintLearnState(); }
function paintLearnState() {
  const b = $('#learnTop');
  if (b._item && !b.hidden) {
    const on = inDeck(b._item.ns, b._item.key);
    b.classList.toggle('on', on); b.innerHTML = on ? DONE_ICO : ADD_ICO; b.setAttribute('aria-label', on ? 'Im Wortschatz' : 'Lernen');
  }
  view.querySelectorAll('[data-learn]').forEach(x => {
    const it = JSON.parse(x.dataset.learn), on = inDeck(it.ns, it.key);
    x.classList.toggle('on', on); x.innerHTML = on ? CHECK_ICO + 'Im Wortschatz' : CARDS_ICO + 'Lernen';
  });
}
$('#learnTop').onclick = () => {
  const it = $('#learnTop')._item; if (!it) return;
  const on = toggleCard(it); paintLearnState();
  toast(on ? 'Zum Lernen hinzugefügt' : 'Aus dem Wortschatz entfernt');
};

/* ---- view helper: render with a gentle entrance */
function paint(html, mode = '') {
  view.innerHTML = html;
  view.dataset.mode = mode;
  view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter');
}

/* ---- routing: #lernen, #wortschatz, #review, #de/<key>, #en/<key> */
const TABS = ['lernen', 'wortschatz'];
const TITLES = { '': 'Wörterbuch', lernen: 'Lernen', wortschatz: 'Wortschatz', review: 'Karteikarten' };
function setTab(t) { document.querySelectorAll('#tabbar a').forEach(a => a.classList.toggle('on', a.dataset.tab === t)); }
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  const m = h.match(/^(de|en)\/(.+)$/);
  const focus = h === 'review';
  document.body.classList.toggle('entry', !!m);
  document.body.classList.toggle('focus', focus);
  $('#back').hidden = !(m || focus);
  $('#learnTop').hidden = true;
  $('#apptitle').textContent = m ? '' : (TITLES[h] ?? 'Wörterbuch');
  if (m) { setTab(null); showEntry(m[1], m[2]); return; }
  if (h === 'review') { setTab(null); showReview(); return; }
  if (h !== 'review' && RV && RV.done) RV = null;
  const q = qInput.value.trim();
  if (!h && q) { setTab(null); doSearch(q); return; }
  const tab = TABS.includes(h) ? h : 'home';
  setTab(tab);
  if (tab === 'lernen') showLernen(); else if (tab === 'wortschatz') showWortschatz(); else showHome();
}
window.addEventListener('hashchange', route);

$('#back').onclick = () => {
  const h = location.hash.slice(1);
  if (history.length > 1) history.back(); else location.hash = h === 'review' ? 'lernen' : '';
};
function clearSearch() { qInput.value = ''; $('#clear').hidden = true; document.body.classList.remove('searching'); }
$('#cancel').onclick = () => {
  clearTimeout(tmr); clearSearch(); qInput.blur();
  if (/^#(de|en)\//.test(location.hash)) route(); else if (location.hash) location.hash = ''; else route();
};
$('#clear').onmousedown = ev => ev.preventDefault();
$('#clear').onclick = () => { qInput.value = ''; $('#clear').hidden = true; if (location.hash) location.hash = ''; showRecent(); qInput.focus(); };
document.querySelectorAll('#tabbar a').forEach(a => a.addEventListener('click', ev => {
  ev.preventDefault();
  clearSearch(); qInput.blur();
  const target = a.dataset.tab === 'home' ? '' : a.dataset.tab;
  if (location.hash.slice(1) === target) { route(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
  else location.hash = target;
}));
document.querySelectorAll('.dirs button').forEach(b => {
  b.classList.toggle('on', b.dataset.dir === dir);
  b.onmousedown = ev => ev.preventDefault();          // keep the keyboard open
  b.onclick = () => {
    dir = b.dataset.dir; LS.set('dir', dir);
    document.querySelectorAll('.dirs button').forEach(x => x.classList.toggle('on', x === b));
    if (qInput.value.trim()) doSearch(qInput.value.trim());
  };
});
let tmr, blurTmr, focusHash = null;
qInput.addEventListener('input', () => {
  $('#clear').hidden = !qInput.value;
  clearTimeout(tmr);
  tmr = setTimeout(() => {
    const q = qInput.value.trim();
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    document.body.classList.remove('entry', 'focus'); $('#back').hidden = true; $('#learnTop').hidden = true; $('#apptitle').textContent = 'Suchen'; setTab(null);
    if (q) doSearch(q); else showRecent();
  }, 120);
});
qInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') { const first = view.querySelector('.res'); if (first) first.click(); qInput.blur(); }
});
qInput.addEventListener('focus', () => {
  clearTimeout(blurTmr);
  document.body.classList.add('searching');
  focusHash = location.hash;
  if (!qInput.value.trim()) showRecent(); else if (location.hash) qInput.select();
});
qInput.addEventListener('blur', () => {
  blurTmr = setTimeout(() => {
    if (qInput.value.trim()) return;
    document.body.classList.remove('searching');
    if (view.dataset.mode === 'recent' && location.hash === focusHash) route();
  }, 250);
});
function showRecent() {
  const h = history_().slice(0, 8);
  paint(h.length ? `<div class="h2t">Zuletzt gesucht</div><div class="card results">${h.map(resItem).join('')}</div>`
    : `<div class="empty">Deutsch oder English eingeben.<br><span class="tiny">Inflected forms work too („ging“ → gehen), and umlauts are optional („uber“ → über).</span></div>`, 'recent');
}

view.addEventListener('click', e => {
  const t = e.target;
  const tok = t.closest('.tok');
  if (tok) { e.preventDefault(); go('de', fold(tok.dataset.w)); return; }
  const sp = t.closest('[data-speak]');
  if (sp) { e.preventDefault(); e.stopPropagation(); speak(sp.dataset.speak, sp.dataset.lang || 'de-DE'); return; }
  const lb = t.closest('[data-learn]');
  if (lb) {
    const item = JSON.parse(lb.dataset.learn); const on = toggleCard(item);
    paintLearnState();
    toast(on ? 'Zum Lernen hinzugefügt' : 'Aus dem Wortschatz entfernt'); return;
  }
  const wn = t.closest('[data-wnav]');
  if (wn) { wdOff[wn.dataset.wnav] += +wn.dataset.d; const w = $('#wotd'); if (w) w.innerHTML = wotdHtml(); return; }
  const op = t.closest('[data-open]');
  if (op) { e.preventDefault(); openWord(op.dataset.k); return; }
  const rv = t.closest('[data-rv]');
  if (rv) { reviewAction(rv.dataset.rv); return; }
  const st = t.closest('[data-set]');
  if (st) { const [k, v] = st.dataset.set.split(':'); LS.set(k, isNaN(+v) ? v : +v); route(); return; }
  const ws = t.closest('[data-ws]');
  if (ws) { wsAction(ws.dataset.ws); return; }
});
function go(ns, key) { location.hash = `${ns}/${encodeURIComponent(key)}`; }

/* ------------------------------------------------------------ home (Heute) */
function greeting() {
  const h = new Date().getHours(), n = String(LS.get('name', '')).trim();
  const g = h < 5 ? 'Gute Nacht' : h < 11 ? 'Guten Morgen' : h < 14 ? 'Mahlzeit' : h < 18 ? 'Guten Tag' : h < 23 ? 'Guten Abend' : 'Gute Nacht';
  return g + (n ? ', ' + n : '');
}
function ringHtml(val, max) {
  const r = 36, C = +(2 * Math.PI * r).toFixed(2), p = Math.min(1, val / max);
  return `<div class="ring ${p >= 1 ? 'done' : ''}"><svg viewBox="0 0 84 84"><circle class="track" cx="42" cy="42" r="${r}"/><circle class="val" cx="42" cy="42" r="${r}" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-to="${(C * (1 - p)).toFixed(2)}"/></svg><div class="num"><b>${val}</b><span>von ${max}</span></div></div>`;
}
function animateRings() { requestAnimationFrame(() => setTimeout(() => view.querySelectorAll('circle[data-to]').forEach(c => c.setAttribute('stroke-dashoffset', c.dataset.to)), 60)); }
function showHome() {
  window.scrollTo(0, 0);
  const inst = isInstalled(), net = window.NET_META, upd = inst && net && net.version !== META.version;
  const st = streak(), done = learnedOn(today()), g = goal(), due = dueCards().length;
  const date = new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
  const flame = FLAME.replace('class="flame"', `class="flame ${st ? '' : 'off'}"`);
  let html = `<div class="card hello">
    <div class="greet">${esc(greeting())}</div><div class="date">${esc(date)}</div>
    <div class="hello-row">${ringHtml(done, g)}
      <div class="hello-stats">
        <div class="stat-line">${flame}${st ? `<b>${st}</b>&nbsp;${st === 1 ? 'Tag' : 'Tage'} in Folge` : 'Starte heute deine Serie'}</div>
        <div class="stat-line" style="color:var(--accent)">${CARDS_ICO}<span style="color:var(--ink)"><b>${due}</b>&nbsp;${due === 1 ? 'Karte' : 'Karten'} fällig</span></div>
        <div class="tiny">${done >= g ? 'Tagesziel erreicht – stark!' : `Noch ${g - done} bis zum Tagesziel`}</div>
      </div></div>
    <div class="cta">${due ? `<a class="btn" href="#review">Wiederholen</a><a class="btn secondary" href="#lernen">Lernen</a>` : `<a class="btn secondary" href="#lernen">Lernen</a>`}</div>
  </div>`;
  if (!inst) {
    html += `<div class="card"><div class="banner"><div class="txt"><b>Offline bereit machen</b><span class="tiny">Einmal laden (${mb(META.bytes)}, am besten im WLAN) – danach geht alles ohne Internet.</span></div><button class="btn" id="dl">Laden</button></div>
      <div id="dlp" hidden><div class="progress"><div></div></div><div class="tiny" id="dlt"></div></div></div>`;
  } else if (upd) {
    html += `<div class="card"><div class="banner"><div class="txt"><b>Update verfügbar</b><span class="tiny">Neue Wörterbuchdaten vom ${esc(net.built)}</span></div><button class="btn secondary" id="dl">Laden</button></div>
      <div id="dlp" hidden><div class="progress"><div></div></div><div class="tiny" id="dlt"></div></div></div>`;
  }
  if (window.WOTD) html += `<div id="wotd">${wotdHtml()}</div>`;
  const h = history_();
  if (h.length) html += `<div class="h2t">Zuletzt nachgeschlagen</div><div class="hscroll">${h.slice(0, 14).map(x =>
    `<a class="chip" href="${link(x.ns, x.key)}">${x.gen && ART[x.gen] ? `<span class="art ${x.gen}">${ART[x.gen]}</span>` : ''}${esc(x.h)}</a>`).join('')}</div>`;
  paint(html, 'home');
  animateRings();
  const b = $('#dl');
  if (b) b.onclick = async () => {
    b.disabled = true; $('#dlp').hidden = false;
    const bar = $('#dlp .progress > div'), t = $('#dlt');
    try {
      await downloadAll((p, d, tot) => { bar.style.width = (p * 100).toFixed(1) + '%'; t.textContent = `${mb(d)} von ${mb(tot)}`; });
      toast('Fertig – das Wörterbuch funktioniert jetzt offline.', 3500); showHome();
    } catch (err) { b.disabled = false; t.textContent = 'Unterbrochen: ' + err.message + '. Tippe erneut, es geht dort weiter.'; }
  };
}
function resItem(x) {
  const art = x.gen && ART[x.gen] ? `<span class="art ${x.gen}">${ART[x.gen]}</span>` : '';
  const pre = x.ns === 'en' ? '<span class="tag-en">EN</span>' : '';
  return `<a class="res ${x.gen ? 'g-' + x.gen : ''}" href="${link(x.ns, x.key)}"><div class="w">${pre}${art}${esc(x.h)}${x.via ? ` <span class="arrow">→ ${esc(x.via)}</span>` : ''}</div>${x.g ? `<div class="g">${esc(x.g)}</div>` : ''}</a>`;
}

/* ------------------------------------------------------------ search */
let searchSeq = 0;
function genderOfEntry(e) {
  for (const c of e.c || []) {
    for (const w of c.w || []) if (w.gen) return w.gen.length === 1 ? w.gen : '';
  }
  return '';
}
function headsOf(e) { return (e.c || []).map(c => c.h); }

async function searchDe(q) {
  const k = fold(q); const out = [];
  if (!k) return out;
  const s = await shard('de', k);
  const seen = new Set();
  const push = (key, e, via) => {
    if (!e || seen.has(key + (via || ''))) return; seen.add(key + (via || ''));
    out.push({ ns: 'de', key, h: headsOf(e).slice(0, 3).join(' · ') || key, g: e.g, gen: genderOfEntry(e), via, r: e.r || 0 });
  };
  if (s.e[k]) push(k, s.e[k]);
  // inflected form -> lemma
  const lemmas = s.f?.[k] || [];
  for (const l of lemmas) {
    const lk = fold(l); const ls = await shard('de', lk);
    if (ls.e[lk]) out.push({ ns: 'de', key: lk, h: q, via: l, g: ls.e[lk].g, gen: '', r: 1e9 });
  }
  if (k.length >= 2) {
    const pref = [];
    for (const key in s.e) if (key !== k && key.startsWith(k)) pref.push(key);
    pref.sort((a, b) => (s.e[b].r || 0) - (s.e[a].r || 0) || a.length - b.length || a.localeCompare(b));
    for (const key of pref.slice(0, k.length < 3 ? 6 : 14)) push(key, s.e[key]);
  }
  return out;
}
async function searchEn(q) {
  const k = enKey(q); const out = [];
  if (!k) return out;
  const s = await shard('en', k);
  if (s.e[k]) out.push({ ns: 'en', key: k, h: s.e[k].h || k, g: s.e[k].g });
  if (k.length >= 2) {
    const pref = [];
    for (const key in s.e) if (key !== k && key.startsWith(k)) pref.push(key);
    pref.sort((a, b) => (s.e[b].r || 0) - (s.e[a].r || 0) || a.length - b.length);
    for (const key of pref.slice(0, k.length < 3 ? 5 : 10)) out.push({ ns: 'en', key, h: s.e[key].h || key, g: s.e[key].g });
  }
  return out;
}
function umlautVariants(q) {
  const v = q.replace(/ae/g, 'ä').replace(/oe/g, 'ö').replace(/ue/g, 'ü');
  return v !== q ? [v] : [];
}
async function doSearch(q) {
  const my = ++searchSeq;
  window.scrollTo(0, 0);
  if (!view.querySelector('.results')) view.innerHTML = '<div class="empty"><span class="spin"></span></div>';
  try {
    let de = [], en = [];
    const tasks = [];
    if (dir !== 'en') tasks.push(searchDe(q).then(r => (de = r)));
    if (dir !== 'de') tasks.push(searchEn(q).then(r => (en = r)));
    await Promise.all(tasks);
    if (dir !== 'en' && !de.length) for (const v of umlautVariants(q.toLowerCase())) de = await searchDe(v);
    if (my !== searchSeq) return;
    // put exact English match first if the German side has no exact match
    const exactDe = de.length && (de[0].key === fold(q) || de[0].via);
    const exactEn = en.length && en[0].key === enKey(q);
    let html = '';
    const deHtml = de.length ? `<div class="h2t">Deutsch → English</div><div class="card results">${de.map(resItem).join('')}</div>` : '';
    const enHtml = en.length ? `<div class="h2t">English → Deutsch</div><div class="card results">${en.map(resItem).join('')}</div>` : '';
    html = (!exactDe && exactEn) ? enHtml + deHtml : deHtml + enHtml;
    if (!html) html = `<div class="empty">Nichts gefunden für „${esc(q)}“.<br><span class="tiny">${isInstalled() ? '' : 'Offline? Download the dictionary on the home screen first.'}</span></div>`;
    view.innerHTML = html; view.dataset.mode = 'search';
  } catch (err) {
    if (my !== searchSeq) return;
    view.innerHTML = `<div class="empty">Konnte nicht laden (${esc(err.message)}).<br><span class="tiny">You seem to be offline and the dictionary isn't downloaded yet.</span></div>`;
  }
}

/* ------------------------------------------------------------ word of the day */
const wdOff = { de: 0, en: 0 };
function dayNumber() { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5); }
// a fixed stride walks through the whole list before repeating; "‹" shows yesterday's word
function wotdPick(list, off, stride, salt) { const n = list.length; return list[((((dayNumber() + off) * stride + salt) % n) + n) % n]; }
function dayLabel(off, lang) {
  if (off === 0) return lang === 'de' ? 'Heute' : 'Today';
  if (off === -1) return lang === 'de' ? 'Gestern' : 'Yesterday';
  const d = new Date(); d.setDate(d.getDate() + off);
  return d.toLocaleDateString(lang === 'de' ? 'de-DE' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
const sayDe = t => t.replace(/\betw\./g, 'etwas').replace(/\bjdm\./g, 'jemandem').replace(/\bjdn\./g, 'jemanden').replace(/\bjds\./g, 'jemandes');
const sayEn = t => t.replace(/\bsb’s\b/g, 'somebody’s').replace(/\bsb\b/g, 'somebody').replace(/\bsth\b/g, 'something');
function navBtns(ns) {
  return `<span class="nav"><button data-wnav="${ns}" data-d="-1" aria-label="Zurück">‹</button><button data-wnav="${ns}" data-d="1" aria-label="Weiter">›</button></span>`;
}
const HUES_DE = [222, 258, 198, 332, 165, 16, 288, 236, 145];
const HUES_EN = [28, 352, 40, 12, 300];
function wotdHtml() {
  const W = window.WOTD; let out = '';
  const exSpeak = (t, lang) => `<button class="icon-btn" style="color:#fff" data-speak="${esc(t)}"${lang ? ` data-lang="${lang}"` : ''} aria-label="Anhören">${SPK}</button>`;
  if (W.de?.length) {
    const e = wotdPick(W.de, wdOff.de, 7, 3);
    const art = e.g && ART[e.g] ? ART[e.g] : '';
    const head = art && e.h.startsWith(art + ' ') ? e.h.slice(art.length + 1) : e.h;
    const hue = HUES_DE[((dayNumber() + wdOff.de) % HUES_DE.length + HUES_DE.length) % HUES_DE.length];
    out += `<div class="h2t">Wort des Tages</div>
    <div class="wcard" style="--h:${hue}">
      <div class="wtop"><span class="lvl">${esc(e.lvl)}</span><span>${esc(dayLabel(wdOff.de, 'de'))}</span>${navBtns('de')}</div>
      <div class="wword"><h2>${art ? `<span class="wart">${art}</span>` : ''}${esc(head)}</h2>
        <button class="icon-btn" data-speak="${esc(sayDe((art ? art + ' ' : '') + head))}" aria-label="Aussprechen">${SPK}</button></div>
      <div class="meta">${esc(e.f)}</div>
      <div class="mean">${esc(e.en)}</div>
      <div class="q">„${tokens(e.x)}“ ${exSpeak(e.x)}</div><div class="qe">${esc(e.xe)}</div>
      ${e.n ? `<div class="note">${esc(e.n)}</div>` : ''}
      <div class="acts">${learnBtn({ ns: 'de', key: fold(e.k), k: e.k, h: e.h, gen: e.g || '', m: e.en, ex: [e.x, e.xe], src: 'wotd' })}<button class="gbtn" data-open="de" data-k="${esc(e.k)}">Im Wörterbuch →</button></div>
    </div>`;
  }
  if (W.en?.length) {
    const e = wotdPick(W.en, wdOff.en, 11, 5);
    const hue = HUES_EN[((dayNumber() + wdOff.en) % HUES_EN.length + HUES_EN.length) % HUES_EN.length];
    out += `<div class="h2t">Word of the day</div>
    <div class="wcard" style="--h:${hue}">
      <div class="wtop"><span class="lvl">EN</span><span>${esc(dayLabel(wdOff.en, 'en'))}</span>${navBtns('en')}</div>
      <div class="wword"><h2>${esc(e.w)}</h2>
        <button class="icon-btn" data-speak="${esc(sayEn(e.w))}" data-lang="en-GB" aria-label="Pronounce">${SPK}</button></div>
      <div class="meta">${e.ipa ? esc(e.ipa) + ' · ' : ''}${esc(e.pos)}</div>
      <div class="mean">${esc(e.d)}</div>
      <div class="q">“${esc(e.x)}” ${exSpeak(e.x, 'en-GB')}</div>
      ${e.n ? `<div class="note">${esc(e.n)}</div>` : ''}
      <div class="acts">${learnBtn({ ns: 'en', key: enKey(e.w), h: e.w, m: e.d, de: e.de, ex: [e.x, ''], src: 'wotd' })}${e.de.split(/,\s*|;\s*/).map(w => `<button class="chip" data-open="de" data-k="${esc(w)}">${esc(w)}</button>`).join('')}</div>
    </div>`;
  }
  return out;
}

// open a German word or phrase: exact entry → inflected form → its longest content word → plain search
const STOP = /^(der|die|das|den|dem|des|ein|eine|einen|einem|einer|auf|unter|mit|zur|zum|im|in|von|und|über|ist|sich|aus|an)$/i;
async function openWord(k) {
  const clean = String(k).replace(/\([^)]*\)/g, ' ').replace(/(^|\s)(sich|etw\.|jdm\.|jdn\.|jds\.)(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  const words = clean.split(/[\s–—]+/).filter(w => w.length > 2 && !STOP.test(w)).sort((a, b) => b.length - a.length);
  for (const c of [clean, ...words]) {
    const key = fold(c);
    try {
      const sh = await shard('de', key);
      if (sh.e[key]) { go('de', key); return; }
      const lem = sh.f?.[key];
      if (lem && lem.length) { go('de', fold(lem[0])); return; }
    } catch {}
  }
  qInput.value = clean; $('#clear').hidden = false; doSearch(clean);
}

// keep the bottom search bar above the iOS keyboard
(function dockFollowsKeyboard() {
  const vv = window.visualViewport, dock = $('#dock');
  if (!vv || !dock) return;
  const place = () => {
    const off = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    dock.style.transform = off > 1 ? `translateY(${-off}px)` : '';
    document.body.classList.toggle('kb', off > 1);
  };
  vv.addEventListener('resize', place);
  vv.addEventListener('scroll', place);
})();

/* ------------------------------------------------------------ inflection tables */
const PERSONS = [['first-person', 'singular', 'ich'], ['second-person', 'singular', 'du'], ['third-person', 'singular', 'er/sie/es'],
  ['first-person', 'plural', 'wir'], ['second-person', 'plural', 'ihr'], ['third-person', 'plural', 'sie/Sie']];
const CASES = [['nominative', 'Nom.'], ['genitive', 'Gen.'], ['dative', 'Dat.'], ['accusative', 'Akk.']];
const PERSON_T = new Set(['first-person', 'second-person', 'third-person']);
const NUMBER_T = new Set(['singular', 'plural']);
const CASE_T = new Set(CASES.map(c => c[0]));
const GENDER_T = { masculine: 'm', feminine: 'f', neuter: 'n' };
const DROP_T = new Set(['indicative', 'positive', 'error-unknown-tag', 'form-of', 'canonical', 'main-clause', 'table-tags', 'error-unrecognized-form',
  'without-article', 'with-article', 'with-definite-article', 'with-indefinite-article', 'multiword-construction', 'includes-article']);
// variants that would clutter the tables (regional/rare/old forms are skipped)
const QUAL_T = new Set(['regional', 'rare', 'uncommon', 'archaic', 'dated', 'obsolete', 'nonstandard', 'poetic', 'proscribed', 'dialectal', 'colloquial', 'informal']);
const LABEL = {
  present: ['Präsens', 'present'], preterite: ['Präteritum', 'simple past'], past: ['Präteritum', 'simple past'],
  'subjunctive-i': ['Konjunktiv I', 'reported speech'], 'subjunctive-ii': ['Konjunktiv II', 'would / unreal'],
  imperative: ['Imperativ', 'commands'], comparative: ['Komparativ', 'comparative'], superlative: ['Superlativ', 'superlative'],
  strong: ['stark', 'no article'], weak: ['schwach', 'after der/die/das'], mixed: ['gemischt', 'after ein/kein/mein'],
  'subordinate-clause': ['Nebensatz', 'subordinate clause'], dependent: ['Nebensatz', 'subordinate clause'],
  perfect: ['Perfekt', 'present perfect'], pluperfect: ['Plusquamperfekt', 'past perfect'], future: ['Futur', 'future'],
  'future-i': ['Futur I', 'future'], 'future-ii': ['Futur II', 'future perfect'], definite: ['bestimmt', 'definite'], indefinite: ['unbestimmt', 'indefinite'],
  subjunctive: ['Konjunktiv', 'subjunctive'],
};
function groupLabel(tags) {
  let t = tags.filter(x => !DROP_T.has(x));
  if (t.includes('subjunctive-i') || t.includes('subjunctive-ii')) t = t.filter(x => x !== 'present' && x !== 'preterite' && x !== 'past' && x !== 'subjunctive');
  if (t.includes('future-i') || t.includes('future-ii')) t = t.filter(x => x !== 'future');
  if (t.includes('future') && !t.includes('future-ii') && !t.includes('perfect')) t = t.map(x => x === 'future' ? 'future-i' : x);
  if (t.includes('future-i') && t.includes('subjunctive-ii')) return { de: 'würde-Form', en: 'would + verb (everyday Konjunktiv II)' };
  // tense first, then mood: "Perfekt · Konjunktiv", "Futur II · Konjunktiv I"
  const order = ['present', 'preterite', 'past', 'perfect', 'pluperfect', 'future-i', 'future-ii', 'subjunctive', 'subjunctive-i', 'subjunctive-ii', 'imperative', 'comparative', 'superlative', 'strong', 'weak', 'mixed', 'definite', 'indefinite', 'subordinate-clause', 'dependent'];
  t.sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  const de = [], en = [];
  for (const x of t) { const l = LABEL[x]; de.push(l ? l[0] : x); if (l) en.push(l[1]); }
  return { de: de.join(' · ') || '—', en: en.join(', ') };
}

function analyseForms(w) {
  const ts = META.tagsets || [];
  const forms = (w.f || []).map(([form, ti]) => ({ form, tags: (ts[ti] || '').split(' ').filter(Boolean) }));
  const groups = new Map(); // label -> {tags, cells: Map(row|col -> [forms])}
  const misc = [];
  const info = { aux: [], pp: '', inf: '', pres3: '', pret: '', plural: '', gen: '', comp: '', sup: '', zu: '' };
  for (const { form, tags } of forms) {
    if (tags.some(x => QUAL_T.has(x))) continue;
    const T = new Set(tags);
    if (T.has('auxiliary')) { if (!info.aux.includes(form)) info.aux.push(form); continue; }
    if (T.has('participle') && T.has('past') && !info.pp) info.pp = form;
    if (T.has('infinitive') && !T.has('zu-infinitive') && !info.inf) info.inf = form;
    if (T.has('zu-infinitive') && !info.zu) info.zu = form;
    if (T.has('comparative') && !T.has('strong') && !T.has('weak') && !T.has('mixed') && !info.comp) info.comp = form;
    if (T.has('superlative') && !T.has('strong') && !T.has('weak') && !T.has('mixed') && !info.sup) info.sup = form;
    if (T.has('article') || /^(der|die|das|des|dem|den|ein|eine|eines|einem|einen|einer|kein|keine)$/i.test(form) && tags.some(x => x === 'definite' || x === 'indefinite')) continue;
    const person = tags.find(x => PERSON_T.has(x));
    const number = tags.find(x => NUMBER_T.has(x));
    const cas = tags.find(x => CASE_T.has(x));
    let row = null, col = '', rest;
    if (person && number) { row = person + ' ' + number; rest = tags.filter(x => !PERSON_T.has(x) && !NUMBER_T.has(x)); }
    else if (T.has('imperative') && number) { row = number === 'singular' ? 'second-person singular' : 'second-person plural'; rest = tags.filter(x => !NUMBER_T.has(x)); }
    else if (cas) {
      row = cas;
      const g = tags.find(x => GENDER_T[x]);
      col = g ? GENDER_T[g] : (T.has('plural') ? 'pl' : (T.has('singular') ? 'sg' : 'sg'));
      rest = tags.filter(x => !CASE_T.has(x) && !GENDER_T[x] && !NUMBER_T.has(x));
    } else {
      misc.push({ form, tags });
      if (T.has('present') && T.has('third-person') && T.has('singular')) info.pres3 = info.pres3 || form;
      if ((T.has('past') || T.has('preterite')) && !T.has('participle')) info.pret = info.pret || form;
      if (T.has('plural') && !cas) info.plural = info.plural || form;
      if (T.has('genitive')) info.gen = info.gen || form;
      continue;
    }
    const lab = groupLabel(rest);
    const gk = lab.de;
    if (!groups.has(gk)) groups.set(gk, { lab, rest, cells: new Map(), kind: cas ? 'case' : 'person' });
    const cells = groups.get(gk).cells;
    const ck = row + '|' + col;
    if (!cells.has(ck)) cells.set(ck, []);
    if (!cells.get(ck).includes(form)) cells.get(ck).push(form);
  }
  // drop groups whose every cell is contained in a bigger group (e.g. head-word summaries)
  const arr = [...groups.values()];
  for (const g of arr) {
    g.drop = arr.some(o => o !== g && o.cells.size > g.cells.size && [...g.cells].every(([k, v]) => o.cells.has(k) && v.every(f => o.cells.get(k).includes(f))));
  }
  for (const g of arr) {
    if (g.kind === 'person') {
      const c = g.cells;
      if (g.lab.de.startsWith('Präsens') && !info.pres3) info.pres3 = (c.get('third-person singular|') || [])[0] || '';
      if (g.lab.de.startsWith('Präteritum') && !info.pret) info.pret = (c.get('third-person singular|') || [])[0] || '';
    } else {
      if (!info.plural) info.plural = (g.cells.get('nominative|pl') || [])[0] || '';
      if (!info.gen) info.gen = (g.cells.get('genitive|sg') || [])[0] || '';
    }
  }
  return { groups: arr.filter(g => !g.drop), misc, info };
}

const AUXP = {
  haben: { pres: ['habe', 'hast', 'hat', 'haben', 'habt', 'haben'], pret: ['hatte', 'hattest', 'hatte', 'hatten', 'hattet', 'hatten'] },
  sein: { pres: ['bin', 'bist', 'ist', 'sind', 'seid', 'sind'], pret: ['war', 'warst', 'war', 'waren', 'wart', 'waren'] },
};
const WERDEN = ['werde', 'wirst', 'wird', 'werden', 'werdet', 'werden'];
const WUERDE = ['würde', 'würdest', 'würde', 'würden', 'würdet', 'würden'];

function tableHtml(t) {
  return `<div class="tbl wide"><div class="th">${esc(t.title)}${t.sub ? `<small>${esc(t.sub)}</small>` : ''}</div><table>${t.rows.filter(r => r[1]).map(r =>
    `<tr><td class="p">${r[0]}</td><td class="v">${r[1]}</td></tr>`).join('')}</table></div>`;
}
const personRows = vals => PERSONS.map((p, i) => [p[2], vals[i]]);

function verbTables(w, word) {
  const { groups, info } = analyseForms(w);
  const pg = groups.filter(g => g.kind === 'person');
  if (!pg.length && !info.pp) return '';
  const auxes = info.aux.filter(a => AUXP[a]);
  const inf = info.inf || word;
  const T = []; // {title, sub, rows, vals}
  for (const g of pg) {
    if (g.lab.de.startsWith('Imperativ')) {
      const sg = (g.cells.get('second-person singular|') || []).map(esc).join(', ');
      const pl = (g.cells.get('second-person plural|') || []).map(esc).join(', ');
      T.push({ title: g.lab.de, sub: g.lab.en, rows: [['du', sg && sg + '!'], ['ihr', pl && pl + '!'], ['Sie', inf && esc(formalImperative(inf)) + '!']] });
    } else {
      const vals = PERSONS.map(p => (g.cells.get(`${p[0]} ${p[1]}|`) || []).map(esc).join(', '));
      T.push({ title: g.lab.de, sub: g.lab.en, vals, rows: personRows(vals) });
    }
  }
  const addT = t => { if (!T.some(x => x.title === t.title || (t.title === 'Futur I' && x.title === 'Futur'))) T.push(t); };
  if (info.pp && auxes.length) {
    const pp = esc(info.pp);
    const comb = key => PERSONS.map((_, i) => auxes.map(a => AUXP[a][key][i]).join('/') + ' ' + pp);
    const v1 = comb('pres'), v2 = comb('pret'), v3 = WERDEN.map(x => `${x} ${pp} ${auxes.join('/')}`);
    addT({ title: 'Perfekt', sub: 'present perfect · spoken past', vals: v1, rows: personRows(v1) });
    addT({ title: 'Plusquamperfekt', sub: 'past perfect', vals: v2, rows: personRows(v2) });
    addT({ title: 'Futur II', sub: 'future perfect', vals: v3, rows: personRows(v3) });
  }
  if (inf) {
    const v4 = WERDEN.map(x => `${x} ${esc(inf)}`), v5 = WUERDE.map(x => `${x} ${esc(inf)}`);
    addT({ title: 'Futur I', sub: 'future', vals: v4, rows: personRows(v4) });
    addT({ title: 'würde-Form', sub: 'would + verb (everyday Konjunktiv II)', vals: v5, rows: personRows(v5) });
  }
  const rank = t => {
    const L = t.title;
    const tense = [['Plusquamperfekt', 3], ['Perfekt', 2], ['Präteritum', 1], ['Präsens', 0], ['Futur II', 5], ['Futur I', 4], ['würde-Form', 38], ['Imperativ', 39]];
    let r = 30;
    for (const [k, v] of tense) if (L.startsWith(k)) { r = v; break; }
    if (L === 'Konjunktiv I') r = 10; else if (L === 'Konjunktiv II') r = 20;
    else if (/Konjunktiv II/.test(L)) r += 20; else if (/Konjunktiv/.test(L)) r += 10;
    if (L.includes('Nebensatz')) r += 50;
    return r;
  };
  T.sort((a, b) => rank(a) - rank(b));
  // overview: Präsens | Präteritum | Perfekt side by side
  const ovCols = ['Präsens', 'Präteritum', 'Perfekt'].map(n => T.find(t => t.title === n)).filter(t => t && t.vals);
  const panes = [];
  if (ovCols.length >= 2) {
    panes.push({ title: 'Überblick', html: `<div class="tbl wide ov"><table>
      <tr><td class="p"></td>${ovCols.map(t => `<td class="h">${t.title}</td>`).join('')}</tr>
      ${PERSONS.map((p, i) => `<tr><td class="p">${p[2]}</td>${ovCols.map(t => `<td class="v">${t.vals[i] || '—'}</td>`).join('')}</tr>`).join('')}
    </table></div>` });
  }
  for (const t of T) panes.push({ title: t.title, html: tableHtml(t) });
  const stems = [inf, info.pres3 && 'er ' + info.pres3, info.pret && 'er ' + info.pret,
    info.pp && (auxes.length ? 'er ' + auxes.map(a => AUXP[a].pres[2]).join('/') + ' ' : '') + info.pp].filter(Boolean);
  return `<div class="stems">${stems.map(esc).join('<span class="sep">·</span>')}</div>
    <div class="tabs">${panes.map((p, i) => `<button data-tab="${i}" class="${i ? '' : 'on'}">${esc(p.title)}</button>`).join('')}</div>
    <div>${panes.map((p, i) => `<div data-pane="${i}" ${i ? 'hidden' : ''}>${p.html}</div>`).join('')}</div>
    ${info.pp && auxes.length ? `<div class="gen-note">Perfekt, Plusquamperfekt and Futur use the auxiliary „${esc(auxes.join('/'))}“ + participle; Futur I and würde-Form use the infinitive.</div>` : ''}`;
}
function formalImperative(inf) { return inf.split(' ')[0] + ' Sie' + (inf.includes(' ') ? ' ' + inf.split(' ').slice(1).join(' ') : ''); }

function nounTable(w, gen) {
  const { groups, info } = analyseForms(w);
  const cg = groups.filter(g => g.kind === 'case');
  if (!cg.length) return '';
  const DEF = { m: ['der', 'des', 'dem', 'den'], f: ['die', 'der', 'der', 'die'], n: ['das', 'des', 'dem', 'das'], pl: ['die', 'der', 'den', 'die'] };
  const size = g => g.cells.size;
  const g0 = cg.find(g => g.lab.de === '—' && size(g) >= 4) || [...cg].sort((a, b) => size(b) - size(a))[0];
  const sg = CASES.map(c => (g0.cells.get(c[0] + '|sg') || []));
  const pl = CASES.map(c => (g0.cells.get(c[0] + '|pl') || []));
  const hasPl = pl.some(x => x.length);
  const g = gen && gen.length === 1 ? gen : '';
  const cell = (forms, art) => forms.length ? (art ? `<span class="muted">${art}</span> ` : '') + forms.map(esc).join(', ') : '—';
  return `<div class="tbl wide"><table>
    <tr><td class="p"></td><td class="h">Singular</td>${hasPl ? '<td class="h">Plural</td>' : ''}</tr>
    ${CASES.map((c, i) => `<tr><td class="p">${c[1]}</td><td class="v">${cell(sg[i], g && DEF[g][i])}</td>${hasPl ? `<td class="v">${cell(pl[i], DEF.pl[i])}</td>` : ''}</tr>`).join('')}
  </table></div>`;
}

function adjTables(w) {
  const { groups, info } = analyseForms(w);
  const cg = groups.filter(g => g.kind === 'case');
  const stems = [info.comp, info.sup].filter(Boolean);
  if (!cg.length && !stems.length) return '';
  const order = g => (g.lab.de.includes('Komparativ') ? 10 : g.lab.de.includes('Superlativ') ? 20 : 0) + (g.lab.de.includes('stark') ? 0 : g.lab.de.includes('schwach') ? 1 : 2);
  cg.sort((a, b) => order(a) - order(b));
  const COLS = [['m', 'mask.'], ['f', 'fem.'], ['n', 'neutr.'], ['pl', 'Plural']];
  const tabs = cg.map((g, i) => `<button data-tab="${i}" class="${i ? '' : 'on'}">${esc(g.lab.de)}</button>`).join('');
  const panes = cg.map((g, i) => `<div class="tbl wide adj" data-pane="${i}" ${i ? 'hidden' : ''}><div class="th">${esc(g.lab.de)}<small>${esc(g.lab.en)}</small></div><table>
    <tr><td class="p"></td>${COLS.map(c => `<td class="h">${c[1]}</td>`).join('')}</tr>
    ${CASES.map(c => `<tr><td class="p">${c[1]}</td>${COLS.map(col => `<td class="v">${(g.cells.get(c[0] + '|' + col[0]) || []).map(esc).join(', ') || '—'}</td>`).join('')}</tr>`).join('')}
  </table></div>`).join('');
  return `${(info.comp || info.sup) ? `<div class="stems">${[w._word, info.comp, info.sup].filter(Boolean).map(esc).join('<span class="sep">·</span>')}</div>` : ''}
    ${cg.length > 1 ? `<div class="tabs">${tabs}</div>` : ''}<div class="tgrid">${panes}</div>`;
}

/* ------------------------------------------------------------ entry view */
async function showEntry(ns, key) {
  window.scrollTo(0, 0);
  view.innerHTML = '<div class="empty"><span class="spin"></span></div>';
  try {
    if (ns === 'en') await showEn(key); else await showDe(key);
  } catch (err) {
    view.innerHTML = `<div class="empty">Konnte nicht laden (${esc(err.message)}).<br><span class="tiny">Offline and not downloaded yet?</span></div>`;
  }
}

const POSDE = { verb: 'Verb', noun: 'Substantiv', adj: 'Adjektiv', adv: 'Adverb', name: 'Eigenname', pron: 'Pronomen', prep: 'Präposition', conj: 'Konjunktion',
  intj: 'Interjektion', num: 'Zahlwort', det: 'Artikelwort', article: 'Artikel', particle: 'Partikel', phrase: 'Wendung', prep_phrase: 'Präpositionalgruppe',
  suffix: 'Suffix', prefix: 'Präfix', abbrev: 'Abkürzung', proverb: 'Sprichwort', contraction: 'Kontraktion', character: 'Zeichen', symbol: 'Symbol' };
const posName = p => POSDE[p] || p;
const SPK_BIG = '<svg viewBox="0 0 24 24"><path d="M3.5 9.5h3.5L11.5 5.5v13l-4.5-4H3.5z" fill="currentColor"/><path d="M15 9a4.2 4.2 0 010 6M17.6 6.6a7.8 7.8 0 010 10.8M20.2 4.4a11 11 0 010 15.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const sec = (k, title, body, btn = '') => `<section class="sec k-${k}"><div class="sec-h"><h3>${title}</h3>${btn}</div><div class="sec-b">${body}</div></section>`;
const listMore = (items, n, cls = '') => `<ul class="pairs ${cls}" data-list>${items.map((x, i) => `<li ${i >= n ? 'hidden' : ''}>${x}</li>`).join('')}</ul>${items.length > n ? `<button class="more" data-more>Alle ${items.length} zeigen</button>` : ''}`;
const sayBtn = (t, lang) => `<button class="icon-btn" data-speak="${esc(t)}"${lang ? ` data-lang="${lang}"` : ''} aria-label="Anhören">${SPK}</button>`;
function learnSecBtn(item) {
  const on = inDeck(item.ns, item.key);
  return `<button class="sec-btn ${on ? 'on' : ''}" data-learn='${esc(JSON.stringify(item))}'>${on ? CHECK_ICO + 'Im Wortschatz' : CARDS_ICO + 'Lernen'}</button>`;
}

async function showDe(key) {
  const s = await shard('de', key);
  let e = s.e[key];
  if (!e) {
    const lem = s.f?.[key];
    if (lem && lem.length) { location.replace(link('de', fold(lem[0]))); return; }
    view.innerHTML = `<div class="empty">Kein Eintrag für „${esc(key)}“.</div>`; return;
  }
  const lemmaOf = s.f?.[key] || [];
  const cards = e.c || [];
  // load all Ding lines
  const lineMap = new Map();
  const ids = [...new Set(cards.flatMap(c => c.d || []))];
  (await dingLines(ids)).forEach((l, i) => lineMap.set(ids[i], l));

  let html = '';
  // sort cards: those with Wiktionary data first, then by Ding line count
  const sorted = [...cards].sort((a, b) => (b.w ? 1 : 0) - (a.w ? 1 : 0) || (b.d?.length || 0) - (a.d?.length || 0));
  const phrases = [], sents = [], formsD = [];
  for (const c of sorted) {
    for (const id of c.d || []) {
      const L = lineMap.get(id) || [];
      for (let i = 1; i < L.length; i++) {
        const [d, en, t] = L[i];
        const bucket = t === 's' ? sents : t === 'f' ? formsD : phrases;
        if (!bucket.some(x => x[0] === d)) bucket.push([d, en]);
      }
    }
  }
  // the word and all its forms, highlighted in example sentences
  const STOP_HL = new Set(['der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'ich', 'du', 'er', 'sie', 'es', 'wir', 'ihr', 'man', 'sich', 'zu', 'nicht',
    'haben', 'hat', 'habe', 'hast', 'habt', 'hatte', 'sein', 'ist', 'bin', 'bist', 'sind', 'seid', 'war', 'waren', 'werden', 'wird', 'werde', 'wirst', 'wurde']);
  const hi = new Set([key]);
  const addHi = t => String(t).split(/[\s,]+/).forEach(x => { const k = fold(x); if (k && !STOP_HL.has(k)) hi.add(k); });
  for (const c of sorted) { addHi(c.h); for (const w of c.w || []) for (const f of w.f || []) addHi(f[0]); }
  let firstHead = null, exSlot = false;
  for (const c of sorted) {
    const ws = c.w || [];
    let gen = '';
    for (const w of ws) if (w.gen) { gen = w.gen; break; }
    const mainLines = (c.d || []).map(id => lineMap.get(id)).filter(Boolean);
    if (!gen) for (const L of mainLines) {
      for (const v of splitVariants(L[0][0])) if (cleanDing(v).replace(DE_OBJ, '') === c.h || cleanDing(v) === c.h) { gen = dingGender(v); if (gen) break; }
      if (gen) break;
    }
    const g1 = gen.length === 1 || gen === 'pl' ? gen : '';
    const ipa = ws.find(w => w.ipa)?.ipa;
    const item = { ns: 'de', key, h: c.h, g: e.g, gen: g1 };
    let cex = null;
    for (const w of ws) for (const sn of w.s) for (const x of sn.x || []) if (!cex && x[1]) cex = [x[0], x[1]];
    const strip = t => String(t).replace(/\[[^\]]*\]|\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
    if (!cex && sents.length) cex = [strip(sents[0][0]), strip(sents[0][1])];
    if (!cex && e.x?.length) cex = e.x[0];
    const enMain = [];
    for (const L of mainLines.slice(0, 2)) for (const v of splitVariants(L[0][1])) { const cv = cleanDing(v); if (cv && !enMain.includes(cv) && enMain.length < 6) enMain.push(cv); }
    if (!enMain.length) for (const w of ws) for (const sn of w.s.slice(0, 2)) { const g = sn.g.split(' — ').pop(); if (enMain.length < 4) enMain.push(g.length > 50 ? g.slice(0, 50) + '…' : g); }
    const learnItem = { ...item, m: enMain.slice(0, 3).join(', ') || e.g, ex: cex };
    if (!firstHead) { firstHead = learnItem; addHistory(item); }

    // headword, pronunciation, short gloss
    html += `<div class="hw"><h1>${g1 ? `<span class="art ${g1}">${ART[g1]}</span>` : ''}${esc(c.h)}</h1>
      ${!html && lemmaOf.length ? `<div class="also">auch Form von ${lemmaOf.map(l => `<a href="${link('de', fold(l))}">${esc(l)}</a>`).join(', ')}</div>` : ''}</div>
    <div class="pron"><button class="spk" data-speak="${esc((g1 ? ART[g1] + ' ' : '') + c.h)}" aria-label="Aussprechen">${SPK_BIG}<span class="ipa">${ipa ? esc(ipa) : 'Anhören'}</span></button>
      ${[...new Set(ws.map(w => w.p))].slice(0, 2).map(p => `<span class="posl">${esc(posName(p))}</span>`).join('')}</div>
    ${enMain.length ? `<div class="gloss">${enMain.map(esc).join('<span class="sep">·</span>')}</div>` : ''}`;

    // meanings (Wiktionary)
    if (ws.length) {
      html += sec('mean', 'Bedeutungen', ws.map(w => `<div class="sub"><div class="posh">${esc(posName(w.p))}</div>
        ${w.head && w.head !== c.h ? `<div class="headline">${esc(w.head)}</div>` : ''}
        <ol class="senses">${w.s.map(sn => `<li>${sn.t ? `<span class="tags">${esc(sn.t.join(' · '))}</span>` : ''}${esc(sn.g)}
          ${(sn.x || []).map(x => `<div class="ex"><div class="de">${tokens(x[0], hi)} ${sayBtn(x[0])}</div>${x[1] ? `<div class="en">${esc(x[1])}</div>` : ''}</div>`).join('')}
          ${sn.syn ? `<div class="syn-line"><span class="sc">ähnlich</span> ${sn.syn.map(y => `<a href="${link('de', fold(y))}">${esc(y)}</a>`).join(', ')}</div>` : ''}</li>`).join('')}</ol></div>`).join(''),
        learnSecBtn(learnItem));
    }
    if (!exSlot) { html += '\u0001'; exSlot = true; }   // example sentences go right after the first meanings
    // conjugation / declension
    for (const w of ws) {
      w._word = c.h;
      if (!w.f || !w.f.length) continue;
      let t = '';
      if (w.p === 'verb') t = verbTables(w, c.h);
      else if (w.p === 'noun' || w.p === 'name') t = nounTable(w, w.gen || g1);
      else if (['adj', 'adv', 'num', 'det', 'pron', 'article'].includes(w.p)) t = w.p === 'adj' ? adjTables(w) : nounTable(w, '');
      if (t) html += sec('conj', w.p === 'verb' ? 'Konjugation' : w.p === 'adj' ? 'Steigerung & Deklination' : 'Deklination', t);
    }
    // translations (Ding)
    if (mainLines.length) {
      html += sec('tr', 'Deutsch → English', listMore(mainLines.map(L => `<div class="de">${dingText(L[0][0])}</div><div class="en">${dingText(L[0][1])}</div>`), 6),
        ws.length ? '' : learnSecBtn(learnItem));
    }
    // synonyms & related
    const rel = [['Synonyme', 'syn'], ['Gegenteil', 'ant'], ['Verwandt', 'rel'], ['Ableitungen & Komposita', 'der']]
      .map(([t, k]) => [t, [...new Set(ws.flatMap(w => w[k] || []))]]).filter(x => x[1].length);
    if (rel.length) html += sec('syn', 'Wortfeld', rel.map(([t, l]) => `<div class="lbl">${t}</div><div class="words">${l.map(y => `<a href="${link('de', fold(y))}">${esc(y)}</a>`).join('')}</div>`).join(''));
    // origin
    const ety = ws.map(w => w.ety).filter(Boolean);
    if (ety.length) html += sec('ori', 'Herkunft', ety.map(t => `<p class="ety">${esc(t)}</p>`).join('<br>'));
  }
  if (!sorted.length && lemmaOf.length) html += `<div class="hw"><div class="also">Form von ${lemmaOf.map(l => `<a href="${link('de', fold(l))}">${esc(l)}</a>`).join(', ')}</div></div>`;
  if (firstHead) setTopLearn(firstHead);
  if (formsD.length && !sorted.some(c => (c.w || []).some(w => w.f?.length))) {
    html += sec('web', 'Formen & Zusammensetzungen', listMore(formsD.slice(0, 30).map(([d, en]) => `<div class="de">${dingText(d)}</div><div class="en">${dingText(en)}</div>`), 8));
  }
  // example sentences: Tatoeba first, then this word's own Ding sentences, then sentences found elsewhere (Wiktionary, Ding, subtitles)
  const xs = e.x || [], seenX = new Set(), realSents = [];
  const pushX = (d, en, src) => { d = String(d).replace(/\[[^\]]*\]|\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim(); const k = fold(d); if (d && !seenX.has(k)) { seenX.add(k); realSents.push([d, en || '', src || '']); } };
  xs.filter(x => !x[2]).forEach(x => pushX(x[0], x[1], 't'));
  sents.forEach(x => /[.!?…“"»]\s*$/.test(x[0].replace(/\[[^\]]*\]|\{[^}]*\}/g, '').trim()) ? pushX(x[0], x[1], 'd') : phrases.push(x));   // phrases without a full stop go to Wendungen
  xs.filter(x => x[2]).forEach(x => pushX(x[0], x[1], x[2]));
  // sentences that actually contain the word come first
  const hasHi = d => (d.match(/[A-Za-zÄÖÜäöüßẞ]+(?:-[A-Za-zÄÖÜäöüß]+)*/g) || []).some(w => hi.has(fold(w))) ? 1 : 0;
  realSents.sort((a, b) => hasHi(b[0]) - hasHi(a[0]));
  const h0 = sorted[0]?.h || key;
  const exHtml = realSents.length
    ? sec('ex', 'Beispielsätze', listMore(realSents.map(([d, en, src]) =>
        `<button class="icon-btn sp" data-speak="${esc(cleanDing(d) || d)}" aria-label="Anhören">${SPK}</button><div class="de">${tokens(d, hi)}</div>${en ? `<div class="en">${dingText(en)}${src === 's' ? '<span class="xsrc">Film</span>' : ''}</div>` : ''}`), 5, 'it')
        + `<div class="tiny" style="margin-top:12px">Tippe auf ein Wort, um es nachzuschlagen.</div>`)
    : sec('ex', 'Beispielsätze', `<div class="small muted">Für dieses Wort sind offline noch keine Beispielsätze gespeichert. Echte Sätze online:</div>
        <div class="links" style="margin-top:12px">
          <a href="https://www.linguee.de/deutsch-englisch/search?query=${encodeURIComponent(h0)}" target="_blank" rel="noopener">Linguee</a>
          <a href="https://tatoeba.org/de/sentences/search?from=deu&to=eng&query=${encodeURIComponent(h0)}" target="_blank" rel="noopener">Tatoeba</a>
          <a href="https://www.dwds.de/r/?corpus=kern&q=${encodeURIComponent(h0)}" target="_blank" rel="noopener">DWDS-Korpus</a></div>`);
  html = html.includes('\u0001') ? html.replace('\u0001', exHtml) : html + exHtml;
  if (phrases.length) {
    html += sec('ph', 'Wendungen', listMore(phrases.map(([d, en]) => `<div class="de">${dingText(d)}</div><div class="en">${dingText(en)}</div>`), 10));
  }
  html += sec('web', 'Online nachschlagen', `<div class="links">
    <a href="https://www.dwds.de/wb/${encodeURIComponent(h0)}" target="_blank" rel="noopener">DWDS</a>
    <a href="https://www.duden.de/suchen/dudenonline/${encodeURIComponent(h0)}" target="_blank" rel="noopener">Duden</a>
    <a href="https://en.wiktionary.org/wiki/${encodeURIComponent(h0)}#German" target="_blank" rel="noopener">Wiktionary</a>
    <a href="https://www.linguee.de/deutsch-englisch/search?query=${encodeURIComponent(h0)}" target="_blank" rel="noopener">Linguee</a></div>`);
  paint(html, 'entry');
  wireEntry();
}

async function showEn(key) {
  const s = await shard('en', key);
  const e = s.e[key];
  if (!e) {
    const c = deck().find(x => x.ns === 'en' && x.key === key);   // word-of-the-day words not in the dictionary
    if (c) {
      setTopLearn(c);
      paint(`<div class="hw"><h1>${esc(c.h)}</h1></div>
        <div class="pron"><button class="spk" data-speak="${esc(sayEn(c.h))}" data-lang="en-GB">${SPK_BIG}<span class="ipa">Listen</span></button></div>
        ${sec('mean', 'Meaning', `<ol class="senses"><li>${esc(c.m)}${c.ex && c.ex[0] ? `<div class="ex"><div class="de">${esc(c.ex[0])}</div></div>` : ''}</li></ol>`, learnSecBtn(c))}
        ${c.de ? sec('tr', 'English → Deutsch', `<div class="words">${c.de.split(/,\s*/).map(x => `<a href="#" data-open="${esc(x)}" data-k="${esc(x)}">${esc(x)}</a>`).join('')}</div>`) : ''}`, 'entry');
      return;
    }
    paint(`<div class="empty">Kein Eintrag für „${esc(key)}“.</div>`, 'entry'); return;
  }
  const item = { ns: 'en', key, h: e.h || key, g: e.g };
  addHistory(item);
  const learnItem = { ...item, m: e.g };
  setTopLearn(learnItem);
  let html = `<div class="hw"><h1>${esc(e.h || key)}</h1></div>
    <div class="pron"><button class="spk" data-speak="${esc(e.h || key)}" data-lang="en-GB" aria-label="Pronounce">${SPK_BIG}<span class="ipa">Listen</span></button><span class="posl">English</span></div>
    ${e.g ? `<div class="gloss">${e.g.split(', ').map(x => `<a href="${link('de', fold(x))}">${esc(x)}</a>`).join('<span class="sep">·</span>')}</div>` : ''}`;
  if (e.t?.length) {
    // group by POS + sense
    const groups = new Map();
    for (const [w, pos, sense, gen] of e.t) {
      const k = (pos || '') + '|' + (sense || '');
      if (!groups.has(k)) groups.set(k, { pos, sense, words: [] });
      groups.get(k).words.push([w, gen]);
    }
    html += sec('tr', 'English → Deutsch', [...groups.values()].map((g, i) =>
      `<div class="sub">${g.pos ? `<div class="posh">${esc(g.pos)}</div>` : ''}${g.sense ? `<div class="headline">${esc(g.sense)}</div>` : ''}
       <div class="words">${g.words.map(([w, gen]) => `<a href="${link('de', fold(w.replace(DE_OBJ, '')))}">${gen && ART[gen] ? `<span class="art ${gen}">${ART[gen]}</span>` : ''}${esc(w)}</a>`).join('')}</div></div>`).join(''),
      learnSecBtn(learnItem));
  }
  if (e.d?.length) {
    const refs = e.d.map(x => (typeof x === 'number' ? [x, 0] : x));
    const lines = await dingLines(refs.map(r => r[0]));
    html += sec('mean', 'Wörterbuch', listMore(refs.map(([lid, i], n) => {
      const L = lines[n]; const p = L[i] || L[0];
      const head = cleanDing(splitVariants(L[0][0])[0]).replace(DE_OBJ, '');
      return `<a href="${link('de', fold(head))}" class="de" style="color:inherit;display:block">${dingText(p[0])}</a><div class="en">${dingText(p[1])}</div>`;
    }), 10), e.t?.length ? '' : learnSecBtn(learnItem));
  }
  if (e.rg?.length) {
    html += sec('syn', 'In deutschen Definitionen', `<div class="words">${e.rg.map(([w, pos, gen]) =>
      `<a href="${link('de', fold(w))}">${gen && gen.length === 1 && ART[gen] ? `<span class="art ${gen}">${ART[gen]}</span>` : ''}${esc(w)}</a>`).join('')}</div>`);
  }
  paint(html, 'entry');
  wireEntry();
}

function wireEntry() {
  view.querySelectorAll('[data-more]').forEach(b => b.onclick = () => {
    b.previousElementSibling.querySelectorAll('li[hidden]').forEach(li => (li.hidden = false)); b.remove();
  });
  view.querySelectorAll('.tabs').forEach(t => t.addEventListener('click', ev => {
    const b = ev.target.closest('button[data-tab]'); if (!b) return;
    t.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    t.parentElement.querySelectorAll(':scope > div > [data-pane], :scope > .tgrid > [data-pane]').forEach(p => (p.hidden = p.dataset.pane !== b.dataset.tab));
  }));
}

/* ------------------------------------------------------------ settings */
$('#settingsBtn').onclick = async () => {
  const sh = $('#sheet');
  let est = '';
  try { const e = await navigator.storage.estimate(); est = mb(e.usage || 0); } catch {}
  const inst = LS.get('installedMeta', null);
  sh.innerHTML = `<div class="panel"><div class="grab"></div>
    <div class="sec-title" style="margin-top:0">Persönlich</div>
    <div class="card">
      <div class="row"><span>Vorname</span><input id="nm" type="text" placeholder="optional" value="${esc(LS.get('name', ''))}" autocomplete="given-name"></div>
      <div class="tiny" style="padding-top:8px">Nur für die Begrüßung. Bleibt auf diesem iPhone.</div>
    </div>
    <div class="sec-title">Darstellung</div>
    <div class="card">
      <div class="seg" id="themeSeg" style="margin-top:0">${[['auto', 'Automatisch'], ['light', 'Hell'], ['dark', 'Dunkel']].map(([k, l]) => `<button data-theme="${k}" class="${LS.get('theme', 'auto') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="tiny" style="padding-top:8px">„Automatisch“ folgt der iPhone-Einstellung.</div>
    </div>
    <div class="sec-title">Offline-Daten</div>
    <div class="card">
      <div class="row"><span>Status</span><span>${inst ? `<span class="ok">Offline bereit</span>` : 'Nur online'}</span></div>
      <div class="row"><span>Datenstand</span><span class="muted">${esc((inst || META)?.built || '–')}</span></div>
      <div class="row"><span>Speicher belegt</span><span class="muted">${est || '–'}</span></div>
      <div class="row"><span>Einträge</span><span class="muted">${(META.stats?.de_keys || 0).toLocaleString('de-DE')} DE · ${(META.stats?.en_keys || 0).toLocaleString('de-DE')} EN</span></div>
      <div class="row"><button class="btn secondary" id="redl">${inst ? 'Erneut herunterladen / aktualisieren' : 'Jetzt herunterladen'}</button></div>
    </div>
    <div class="sec-title">Aussprache</div>
    <div class="card"><div class="row"><span>Tempo</span><input id="rate" type="range" min="0.6" max="1.2" step="0.05" value="${LS.get('rate', 0.92)}"></div>
    <div class="tiny">Best voice: iPhone Settings → Accessibility → Spoken Content → Voices → German → download a „Premium“ voice (e.g. Anna).</div></div>
    <div class="sec-title">Quellen</div>
    <div class="card small muted">Wiktionary (CC BY-SA) via kaikki.org · Ding/BEOLINGUS, TU Chemnitz (GPL) · Tatoeba (CC BY 2.0 FR) · Filmuntertitel: OpenSubtitles 2018 via OPUS. Data is rebuilt monthly. Your words and progress are stored only on this device.</div>
    <button class="btn wide" style="margin-top:8px" id="closeSheet">Fertig</button></div>`;
  sh.hidden = false;
  const close = () => { sh.hidden = true; if (view.dataset.mode === 'home') showHome(); };
  sh.onclick = ev => { if (ev.target === sh) close(); };
  $('#closeSheet').onclick = close;
  $('#nm').oninput = ev => LS.set('name', ev.target.value.slice(0, 30));
  $('#rate').oninput = ev => LS.set('rate', +ev.target.value);
  $('#themeSeg').onclick = ev => {
    const b = ev.target.closest('button[data-theme]'); if (!b) return;
    LS.set('theme', b.dataset.theme); applyTheme(b.dataset.theme);
    $('#themeSeg').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  };
  $('#redl').onclick = () => { sh.hidden = true; LS.set('installedMeta', null); location.hash = ''; clearSearch(); loadMeta().then(showHome); };
};

/* ------------------------------------------------------------ Lernen tab */
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
function weekHtml() {
  const d0 = today(), a = acts(), days = [];
  for (let i = 6; i >= 0; i--) { const d = d0 - i, x = a[d] || {}; days.push({ d, v: (x.rev || 0) + (x.quiz || 0), look: x.look || 0 }); }
  const max = Math.max(goal(), ...days.map(x => x.v), 1);
  const sum = days.reduce((s, x) => s + x.v, 0), looks = days.reduce((s, x) => s + x.look, 0);
  return `<div class="week">${days.map((x, i) => `<div class="col ${i === 6 ? 'today' : ''}"><div class="bar" style="height:${Math.max(4, Math.round(x.v / max * 100))}%;animation-delay:${i * 40}ms" title="${x.v}"></div><span>${WD[new Date(x.d * 864e5).getUTCDay()]}</span></div>`).join('')}</div>
    <div class="tiny" style="margin-top:10px">${sum} Lernschritte und ${looks} Nachschläge in den letzten 7 Tagen</div>`;
}
function showLernen() {
  window.scrollTo(0, 0);
  const d = deck(), t = today();
  const due = d.filter(c => c.due <= t).length, learning = d.filter(c => c.box > 0 && c.box < 5).length, solid = d.filter(c => c.box >= 5).length;
  const cdir = LS.get('cdir', 'de'), g = goal();
  const sub = due ? `${due} ${due === 1 ? 'Karte ist' : 'Karten sind'} heute dran.` : d.length ? 'Alles wiederholt – morgen geht’s weiter.' : 'Tippe bei Wörtern auf „Lernen“, um Karten zu sammeln.';
  paint(`
    <div class="tiles">
      <div class="tile due"><b>${due}</b><span>fällig</span></div>
      <div class="tile"><b>${learning + d.filter(c => c.box === 0).length}</b><span>im Lernen</span></div>
      <div class="tile ok"><b>${solid}</b><span>gefestigt</span></div>
    </div>
    <div class="card">
      <div class="mode-card"><div class="ico cards">${CARDS_ICO.replace(/18/g, '26')}</div>
        <div class="txt"><b>Karteikarten</b><div class="tiny">${sub}</div></div></div>
      <div class="seg">${[['de', 'DE → EN'], ['en', 'EN → DE'], ['mix', 'Gemischt']].map(([k, l]) => `<button data-set="cdir:${k}" class="${cdir === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="cta">${due ? `<button class="btn" data-rv="start">Wiederholen</button>` : ''}${d.length ? `<button class="btn ${due ? 'secondary' : ''}" data-rv="practice">${due ? 'Freies Üben' : 'Trotzdem üben'}</button>` : ''}</div>
    </div>
    <div class="card"><div class="sec-title">Diese Woche</div>${weekHtml()}</div>
    <div class="card"><div class="sec-title">Tagesziel</div>
      <div class="goalpick">${[5, 10, 20, 30, 50].map(n => `<button data-set="goal:${n}" class="${g === n ? 'on' : ''}">${n}</button>`).join('')}</div>
      <div class="tiny" style="margin-top:8px">Wiederholte Karten pro Tag. Jeder Nachschlag hält deine Serie am Leben.</div></div>`, 'lernen');
}

/* ------------------------------------------------------------ flashcard review */
let RV = null;
function startReview(mode) {
  const d = deck(), t = today();
  const list = mode === 'practice' ? shuffle(d.slice()).slice(0, 15)
    : d.filter(c => c.due <= t).sort((a, b) => a.due - b.due || a.box - b.box).slice(0, 50);
  const cdir = LS.get('cdir', 'de');
  RV = { q: list.map(cid), i: 0, flipped: false, n: [0, 0, 0], requeued: new Set(), done: false, mode,
    rev: Object.fromEntries(list.map(c => [cid(c), c.ns === 'de' && (cdir === 'en' || (cdir === 'mix' && Math.random() < .5))])) };
}
function showReview() {
  if (!RV || RV.done) startReview('due');
  renderReview();
}
function cardFaces(c, reverse) {
  const art = c.gen && ART[c.gen] ? ART[c.gen] : '';
  const head = stripArt(c.h, c.gen);
  const speakTxt = c.ns === 'de' ? sayDe((art ? art + ' ' : '') + head) : sayEn(c.h);
  const lang = c.ns === 'de' ? 'de-DE' : 'en-GB';
  let front, back;
  if (c.ns === 'en') {
    front = `<div class="src">English</div><div class="q">${esc(c.h)}</div><div class="hint">Bedeutung? Tippen zum Umdrehen</div>`;
  } else if (reverse) {
    front = `<div class="src">Auf Deutsch?</div><div class="q mean">${esc(c.m || '—')}</div><div class="hint">${art ? 'Mit Artikel! ' : ''}Tippen zum Umdrehen</div>`;
  } else {
    front = `<div class="src">Deutsch</div><div class="q">${esc(head)}</div><div class="hint">${art ? 'Artikel und Bedeutung? ' : 'Bedeutung? '}Tippen zum Umdrehen</div>`;
  }
  const ex = c.ex && c.ex[0] ? `<div class="ex" style="margin-top:14px"><div class="de">${esc(c.ex[0])}</div>${c.ex[1] ? `<div class="en">${esc(c.ex[1])}</div>` : ''}</div>` : '';
  back = `<div style="display:flex;align-items:flex-start;gap:6px"><div class="a" style="flex:1">${art ? `<span class="art ${c.gen}">${art}</span> ` : ''}${esc(head)}</div>
      <button class="icon-btn" data-speak="${esc(speakTxt)}" data-lang="${lang}">${SPK}</button></div>
    <div class="m">${esc(c.m || '')}</div>${c.de ? `<div class="muted small" style="margin-top:6px">Deutsch: ${esc(c.de)}</div>` : ''}${ex}`;
  return { front, back };
}
function renderReview() {
  const r = RV, d = deck();
  if (!r.q.length) {
    paint(`<div class="card done-card"><div class="big">Alles erledigt</div><p class="muted">Heute ist keine Karte fällig.</p>
      <div class="cta">${d.length ? `<button class="btn" data-rv="practice">Trotzdem üben</button>` : ''}<a class="btn secondary" href="#lernen">Zurück</a></div></div>`, 'review');
    return;
  }
  if (r.i >= r.q.length) { r.done = true; return reviewDone(); }
  const id = r.q[r.i], c = d.find(x => cid(x) === id);
  if (!c) { r.i++; return renderReview(); }
  const f = cardFaces(c, r.rev[id]);
  r.flipped = false;
  paint(`<div class="rv-top"><div class="progress"><div style="width:${(r.i / r.q.length * 100).toFixed(1)}%"></div></div><span class="count">${r.i + 1}/${r.q.length}</span></div>
    <div class="flip" data-rv="flip"><div class="inner"><div class="face front">${f.front}</div><div class="face back">${f.back}</div></div></div>
    <div class="rv-actions one" id="rva"><button class="btn wide" data-rv="flip">Aufdecken</button></div>`, 'review');
}
function reviewAction(a) {
  const r = RV;
  if (a === 'start') { startReview('due'); location.hash = 'review'; if (location.hash === '#review') renderReview(); return; }
  if (a === 'practice') { startReview('practice'); if (location.hash !== '#review') location.hash = 'review'; else renderReview(); return; }
  if (!r) return;
  if (a === 'flip') {
    r.flipped = !r.flipped;
    $('.flip').classList.toggle('on', r.flipped);
    const c = deck().find(x => cid(x) === r.q[r.i]);
    if (r.flipped && c) $('#rva').outerHTML = `<div class="rv-actions" id="rva">
      <button class="grade again" data-rv="g0">Nochmal<small>${nextLabel(c, 0)}</small></button>
      <button class="grade hard" data-rv="g1">Schwer<small>${nextLabel(c, 1)}</small></button>
      <button class="grade good" data-rv="g2">Gewusst<small>${nextLabel(c, 2)}</small></button></div>`;
    return;
  }
  if (/^g[012]$/.test(a)) {
    const g = +a[1], id = r.q[r.i], d = deck(), c = d.find(x => cid(x) === id);
    if (c) { grade(c, g); saveDeck(d); logAct('rev'); }
    r.n[g]++;
    if (g === 0 && !r.requeued.has(id)) { r.q.push(id); r.requeued.add(id); }
    r.i++; renderReview();
  }
}
function reviewDone() {
  const [a, h, g] = RV.n, st = streak(), done = learnedOn(today()), goalN = goal();
  paint(`<div class="card done-card"><div class="big">${g >= a + h ? 'Stark gemacht!' : 'Geschafft!'}</div>
    <div class="nums"><div><b style="color:var(--good)">${g}</b><span>gewusst</span></div><div><b style="color:var(--warm)">${h}</b><span>schwer</span></div><div><b style="color:var(--bad)">${a}</b><span>nochmal</span></div></div>
    <div class="muted small">${FLAME.replace('class="flame"', 'class="flame" style="width:16px;height:16px;vertical-align:-3px"')} ${st} ${st === 1 ? 'Tag' : 'Tage'} in Folge · Tagesziel ${Math.min(done, goalN)}/${goalN}</div>
    <div class="cta"><a class="btn" href="#lernen">Fertig</a></div></div>`, 'review');
}

/* ------------------------------------------------------------ Wortschatz tab */
function wsCard(c) {
  const art = c.gen && ART[c.gen] ? `<span class="art ${c.gen}">${ART[c.gen]}</span>` : '';
  const pre = c.ns === 'en' ? '<span class="tag-en">EN</span>' : '';
  const inner = `<div class="w">${pre}${art}${esc(stripArt(c.h, c.gen))}${dots(c)}</div>${c.m ? `<div class="g">${esc(c.m)}</div>` : ''}`;
  const cls = `res ${c.gen ? 'g-' + c.gen : ''}`;
  return c.k ? `<a class="${cls}" href="#" data-open="${esc(c.k)}">${inner}</a>` : `<a class="${cls}" href="${link(c.ns, c.key)}">${inner}</a>`;
}
function showWortschatz() {
  window.scrollTo(0, 0);
  const seg = LS.get('wsSeg', 'deck'), filt = LS.get('wsFilter', 'all');
  const d = deck(), h = history_();
  let html = `<div class="seg" style="margin:4px 0 14px">${[['deck', `Lernkarten (${d.length})`], ['hist', `Verlauf (${h.length})`]].map(([k, l]) => `<button data-set="wsSeg:${k}" class="${seg === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  if (seg === 'deck') {
    const list = d.filter(c => filt === 'all' || c.ns === filt);
    html += `<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
      <div class="goalpick">${[['all', 'Alle'], ['de', 'Deutsch'], ['en', 'English']].map(([k, l]) => `<button data-set="wsFilter:${k}" class="${filt === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${d.length ? `<button class="pill" style="margin-left:auto" data-ws="share"><svg viewBox="0 0 24 24"><path d="M12 15V3.5M7.5 8L12 3.5 16.5 8M6 11.5v8h12v-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Teilen</button>` : ''}</div>`;
    html += list.length ? `<div class="card results">${list.map(wsCard).join('')}</div>
      <div class="tiny" style="text-align:center">Punkte zeigen, wie gut ein Wort sitzt. Ab fünf gilt es als gefestigt.</div>`
      : `<div class="empty">Noch keine Lernkarten.<br><span class="tiny">Tippe bei einem Wort oder beim Wort des Tages auf „Lernen“.</span></div>`;
  } else {
    html += h.length ? `<div class="card results">${h.map(resItem).join('')}</div><div style="text-align:center"><button class="btn ghost" data-ws="clearhist">Verlauf löschen</button></div>`
      : `<div class="empty">Noch nichts nachgeschlagen.</div>`;
  }
  paint(html, 'wortschatz');
}
async function wsAction(a) {
  if (a === 'clearhist') { LS.set('history', []); toast('Verlauf gelöscht'); showWortschatz(); return; }
  if (a === 'share') {
    const text = deck().map(c => `${c.ns === 'de' && c.gen && ART[c.gen] ? ART[c.gen] + ' ' : ''}${stripArt(c.h, c.gen)}\t${c.m || ''}`).join('\n');
    try {
      if (navigator.share) await navigator.share({ title: 'Mein Wortschatz', text });
      else { await navigator.clipboard.writeText(text); toast('Liste kopiert'); }
    } catch (err) { if (err && err.name !== 'AbortError') { try { await navigator.clipboard.writeText(text); toast('Liste kopiert'); } catch {} } }
  }
}

/* ------------------------------------------------------------ swipe from the left edge to go back */
(function edgeSwipe() {
  let sx = 0, sy = 0, dx = 0, active = false;
  document.addEventListener('touchstart', e => {
    const t = e.touches[0];
    if (t.clientX < 26 && !$('#back').hidden) { sx = t.clientX; sy = t.clientY; dx = 0; active = true; view.classList.add('dragging'); }
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (!active) return;
    const t = e.touches[0]; dx = t.clientX - sx;
    if (Math.abs(t.clientY - sy) > 50 && dx < 40) { active = false; view.classList.remove('dragging'); view.style.transform = view.style.opacity = ''; return; }
    if (dx > 0) { view.style.transform = `translateX(${dx}px)`; view.style.opacity = String(1 - Math.min(dx / 700, .35)); }
  }, { passive: true });
  document.addEventListener('touchend', () => {
    if (!active) return;
    active = false; view.classList.remove('dragging'); view.classList.add('back-anim');
    if (dx > 90) {
      view.style.transform = 'translateX(60%)'; view.style.opacity = '0';
      setTimeout(() => { view.classList.remove('back-anim'); view.style.transform = view.style.opacity = ''; $('#back').click(); }, 180);
    } else { view.style.transform = view.style.opacity = ''; setTimeout(() => view.classList.remove('back-anim'), 240); }
  });
})();

/* ------------------------------------------------------------ start */
(async function start() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  try { await loadMeta(); }
  catch { view.innerHTML = '<div class="empty">No connection and no offline data yet.<br>Open the app once with internet.</div>'; return; }
  route();
})();
