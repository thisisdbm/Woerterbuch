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
function padN(k, n) { return Array.from((k + '____').slice(0, n)).map(c => (c >= 'a' && c <= 'z') ? c : '_').join(''); }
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
  for (const n of [4, 3, 2]) { const p = padN(key, n); if (shardSets[ns].has(p)) return p; }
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
}

/* ---- view helper: render with a gentle entrance */
function paint(html, mode = '') {
  view.innerHTML = html;
  view.dataset.mode = mode;
  view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter');
}

/* ---- routing: home, #de/<key>, #en/<key> */
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  const m = h.match(/^(de|en)\/(.+)$/);
  document.body.classList.toggle('entry', !!m);
  $('#back').hidden = !m;
  $('#apptitle').textContent = m ? '' : 'Wörterbuch';
  if (m) { showEntry(m[1], m[2]); return; }
  const q = qInput.value.trim();
  if (q) { $('#apptitle').textContent = 'Suchen'; doSearch(q); return; }
  showHome();
}
window.addEventListener('hashchange', route);

$('#back').onclick = () => {
  if (history.length > 1) history.back(); else location.hash = '';
};
function clearSearch() { qInput.value = ''; $('#clear').hidden = true; document.body.classList.remove('searching'); }
$('#cancel').onclick = () => {
  clearTimeout(tmr); clearSearch(); qInput.blur();
  if (/^#(de|en)\//.test(location.hash)) route(); else if (location.hash) location.hash = ''; else route();
};
$('#clear').onmousedown = ev => ev.preventDefault();
$('#clear').onclick = () => { qInput.value = ''; $('#clear').hidden = true; if (location.hash) location.hash = ''; showRecent(); qInput.focus(); };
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
    document.body.classList.remove('entry'); $('#back').hidden = true; $('#apptitle').textContent = q ? 'Suchen' : 'Wörterbuch';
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
  const wn = t.closest('[data-wnav]');
  if (wn) { wdOff[wn.dataset.wnav] += +wn.dataset.d; const w = $('#wotd'); if (w) w.innerHTML = wotdHtml(); return; }
  const oe = t.closest('[data-open-en]');
  if (oe) { e.preventDefault(); go('en', oe.dataset.openEn); return; }
  const op = t.closest('[data-open]');
  if (op) { e.preventDefault(); openWord(op.dataset.k); return; }
  if (t.closest('[data-clearhist]')) { LS.set('history', []); toast('Verlauf gelöscht'); showHome(); }
});
function go(ns, key) { location.hash = `${ns}/${encodeURIComponent(key)}`; }

/* ------------------------------------------------------------ home */
function showHome() {
  window.scrollTo(0, 0);
  const inst = isInstalled(), net = window.NET_META, upd = inst && net && net.version !== META.version;
  let html = '';
  if (!inst) {
    html += `<div class="card"><div class="banner"><div class="txt"><b>Offline bereit machen</b><span class="tiny">Einmal laden (${mb(META.bytes)}, am besten im WLAN) – danach geht alles ohne Internet.</span></div><button class="btn" id="dl">Laden</button></div>
      <div id="dlp" hidden><div class="progress"><div></div></div><div class="tiny" id="dlt"></div></div></div>`;
  } else if (upd) {
    html += `<div class="card"><div class="banner"><div class="txt"><b>Update verfügbar</b><span class="tiny">Neue Wörterbuchdaten vom ${esc(net.built)}${net.bytes ? ` · ${mb(net.bytes)}` : ''}</span></div><button class="btn secondary" id="dl">Laden</button></div>
      <div id="dlp" hidden><div class="progress"><div></div></div><div class="tiny" id="dlt"></div></div></div>`;
  }
  if (window.WOTD) html += `<div id="wotd">${wotdHtml()}</div>`;
  const h = history_();
  html += h.length
    ? `<div class="h2t">Zuletzt nachgeschlagen</div><div class="card results">${h.slice(0, 15).map(resItem).join('')}</div>
       <div style="text-align:center"><button class="btn ghost" data-clearhist>Verlauf löschen</button></div>`
    : `<div class="empty">Unten Deutsch oder English eingeben.</div>`;
  paint(html, 'home');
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
    for (const w of [...(c.w || []), ...(c.v || [])]) if (w.gen) return w.gen.length === 1 ? w.gen : '';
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
  else {
    for (const l of s.f?.[k] || []) { const lk = enKey(l), ls = await shard('en', lk); if (ls.e[lk]) out.push({ ns: 'en', key: lk, h: q, via: ls.e[lk].h || l, g: ls.e[lk].g }); }
    if (!out.length) { const hit = await enLemmaHit(k); if (hit) out.push({ ns: 'en', key: hit.key, h: q, via: hit.e.h || hit.key, g: hit.e.g }); }
  }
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
    let sug = [];
    if (dir !== 'en' && !de.length) {
      const parts = await splitCompound(fold(q));
      if (parts) {
        const g = genderOfEntry(parts[parts.length - 1].e);
        de = [{ ns: 'de', key: fold(q), h: compoundSpelling(fold(q), parts) || q, gen: g, g: 'zusammengesetzt: ' + parts.map(p => headsOf(p.e)[0] || p.key).join(' + ') }];
      }
    }
    if (!de.length && !en.length) {
      if (dir !== 'en') sug = sug.concat(await suggest('de', fold(q), 5));
      if (dir !== 'de') sug = sug.concat(await suggest('en', enKey(q), 4));
    }
    if (my !== searchSeq) return;
    // put exact English match first if the German side has no exact match
    const exactDe = de.length && (de[0].key === fold(q) || de[0].via);
    const exactEn = en.length && en[0].key === enKey(q);
    let html = '';
    const deHtml = de.length ? `<div class="h2t">Deutsch → English</div><div class="card results">${de.map(resItem).join('')}</div>` : '';
    const enHtml = en.length ? `<div class="h2t">English → Deutsch</div><div class="card results">${en.map(resItem).join('')}</div>` : '';
    html = (!exactDe && exactEn) ? enHtml + deHtml : deHtml + enHtml;
    if (!html && sug.length) html = `<div class="empty" style="padding-bottom:8px">Nichts gefunden für „${esc(q)}“.</div><div class="h2t">Meintest du …</div><div class="card results">${sug.map(resItem).join('')}</div>`;
    if (!html) html = `<div class="empty">Nichts gefunden für „${esc(q)}“.<br><span class="tiny">${isInstalled() ? '' : 'Offline? Download the dictionary on the home screen first.'}</span></div>
      <div class="card"><div class="sec-title" style="margin-top:0">Online suchen</div>${onlineDe(q)}</div>`;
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
      <div class="acts"><button class="gbtn" data-open="de" data-k="${esc(e.k)}">Im Wörterbuch →</button></div>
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
      <div class="acts"><button class="gbtn" data-open-en="${esc(enKey(e.w))}">In the dictionary →</button>${e.de.split(/,\s*|;\s*/).map(w => `<button class="chip" data-open="de" data-k="${esc(w)}">${esc(w)}</button>`).join('')}</div>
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
  suffix: 'Suffix', prefix: 'Präfix', abbrev: 'Abkürzung', proverb: 'Sprichwort', contraction: 'Kontraktion', character: 'Zeichen', symbol: 'Symbol',
  adjective: 'Adjektiv', adverb: 'Adverb', postp: 'Postposition', affix: 'Affix', interfix: 'Fugenelement', idiom: 'Redewendung' };
const POSEN = { verb: 'Verb', noun: 'Noun', adj: 'Adjective', adjective: 'Adjective', adv: 'Adverb', adverb: 'Adverb', name: 'Proper noun', pron: 'Pronoun',
  prep: 'Preposition', conj: 'Conjunction', intj: 'Interjection', num: 'Numeral', det: 'Determiner', article: 'Article', particle: 'Particle',
  phrase: 'Phrase', prep_phrase: 'Prepositional phrase', suffix: 'Suffix', prefix: 'Prefix', abbrev: 'Abbreviation', proverb: 'Proverb', contraction: 'Contraction' };
const posName = p => POSDE[p] || p;
const posEn = p => POSEN[p] || (p ? p[0].toUpperCase() + p.slice(1) : '');
const SPK_BIG = '<svg viewBox="0 0 24 24"><path d="M3.5 9.5h3.5L11.5 5.5v13l-4.5-4H3.5z" fill="currentColor"/><path d="M15 9a4.2 4.2 0 010 6M17.6 6.6a7.8 7.8 0 010 10.8M20.2 4.4a11 11 0 010 15.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const sec = (k, title, body, btn = '') => `<section class="sec k-${k}"><div class="sec-h"><h3>${title}</h3>${btn}</div><div class="sec-b">${body}</div></section>`;
const listMore = (items, n, cls = '') => `<ul class="pairs ${cls}" data-list>${items.map((x, i) => `<li ${i >= n ? 'hidden' : ''}>${x}</li>`).join('')}</ul>${items.length > n ? `<button class="more" data-more>Alle ${items.length} zeigen</button>` : ''}`;
const deLink = w => `<a href="${link('de', fold(String(w).replace(DE_OBJ, '')))}">${esc(w)}</a>`;
const enLink = w => `<a href="${link('en', enKey(w))}">${esc(w)}</a>`;

/* numbered senses in the classic dictionary style:
   1. gloss • example • example
      = synonyms   ≠ opposites   EN english equivalents */
function senseList(senses, o = {}) {
  const lk = o.ns === 'en' ? enLink : deLink;
  const eq = (sym, list, fn, cls = '') => list && list.length
    ? `<div class="eq ${cls}"><span class="sym">${sym}</span><span>${list.map(fn).join(', ')}</span></div>` : '';
  return `<ol class="senses">${senses.map(sn => {
    const tags = sn.t && sn.t.length ? `<span class="tags">${esc(sn.t.join(' · '))}</span> ` : '';
    let g = String(sn.g);
    for (const t of sn.t || []) if (g.toLowerCase().startsWith(String(t).toLowerCase() + ':')) g = g.slice(String(t).length + 1).trim();
    const exs = (sn.x || []).map(x => {
      const txt = Array.isArray(x) ? x[0] : x, tr = Array.isArray(x) ? x[1] : '';
      return ` <span class="bul">•</span> <span class="sx">${o.deEx ? tokens(txt, o.hi) : esc(txt)}</span>${tr ? ` <span class="sxe">${esc(tr)}</span>` : ''}`;
    }).join('');
    return `<li>${tags}<span class="gl">${esc(g)}</span>${exs}${eq('=', sn.syn, lk)}${eq('≠', sn.ant, lk)}${eq('EN', sn.en, enLink, 'en')}</li>`;
  }).join('')}</ol>`;
}
const posHead = (label, word) => `<div class="posh">${esc(label)}: <span class="pw">${esc(word)}</span></div>`;
function derivedBlock(title, rows) {
  rows = rows.filter(r => r[1] && r[1].length);
  if (!rows.length) return '';
  return `<div class="derv"><div class="dh">${title}</div>${rows.map(([lab, ws, fn]) =>
    `<div class="drow">${lab ? `<b>${esc(lab)}:</b> ` : ''}${ws.map(fn).join(', ')}</div>`).join('')}</div>`;
}
function onlineDe(h0) {
  return `<div class="links">
    <a href="https://www.dwds.de/wb/${encodeURIComponent(h0)}" target="_blank" rel="noopener">DWDS</a>
    <a href="https://www.duden.de/suchen/dudenonline/${encodeURIComponent(h0)}" target="_blank" rel="noopener">Duden</a>
    <a href="https://de.wiktionary.org/wiki/${encodeURIComponent(h0)}" target="_blank" rel="noopener">Wiktionary</a>
    <a href="https://www.linguee.de/deutsch-englisch/search?query=${encodeURIComponent(h0)}" target="_blank" rel="noopener">Linguee</a></div>`;
}
function onlineEn(h0) {
  return `<div class="links">
    <a href="https://dictionary.cambridge.org/dictionary/english/${encodeURIComponent(h0)}" target="_blank" rel="noopener">Cambridge</a>
    <a href="https://www.merriam-webster.com/dictionary/${encodeURIComponent(h0)}" target="_blank" rel="noopener">Merriam-Webster</a>
    <a href="https://en.wiktionary.org/wiki/${encodeURIComponent(h0)}" target="_blank" rel="noopener">Wiktionary</a>
    <a href="https://www.linguee.de/englisch-deutsch/search?query=${encodeURIComponent(h0)}" target="_blank" rel="noopener">Linguee</a></div>`;
}

/* ---- words that are not in the dictionary: compounds, English inflections, typos */
const FUGEN = ['', 's', 'es', 'n', 'en', 'e', 'er', 'ens'];
async function hasDe(key) {
  if (!key || key.length < 3) return null;
  try {
    const s = await shard('de', key);
    if (s.e[key]) return { key, e: s.e[key] };
    const l = s.f?.[key];
    if (l && l.length) { const lk = fold(l[0]); const ls = await shard('de', lk); if (ls.e[lk]) return { key: lk, e: ls.e[lk] }; }
  } catch {}
  return null;
}
// Haustürschlüssel -> Haustür + Schlüssel (the last part is the head; Fugen-s/-n/-en… are allowed)
async function splitCompound(k, depth = 0) {
  if (k.length < (depth ? 6 : 7)) return null;
  for (let i = 3; i <= k.length - 3; i++) {
    const head = await hasDe(k.slice(i));
    if (!head) continue;
    const mod = k.slice(0, i);
    for (const fg of FUGEN) {
      if (fg && !mod.endsWith(fg)) continue;
      const m = fg ? mod.slice(0, -fg.length) : mod;
      if (m.length < 3) continue;
      const me = await hasDe(m);
      if (me) return [me, head];
      if (depth < 1) { const sub = await splitCompound(m, depth + 1); if (sub) return [...sub, head]; }
    }
  }
  return null;
}
function enLemmas(k) {
  const c = new Set(), add = x => { if (x && x.length > 1 && x !== k) c.add(x); };
  const cut = n => k.slice(0, -n);
  if (k.endsWith('ies')) add(cut(3) + 'y');
  if (k.endsWith('ves')) { add(cut(3) + 'f'); add(cut(3) + 'fe'); }
  if (k.endsWith('es')) add(cut(2));
  if (k.endsWith('s') && !k.endsWith('ss')) add(cut(1));
  if (k.endsWith('ied')) add(cut(3) + 'y');
  if (k.endsWith('ed')) { add(cut(1)); add(cut(2)); if (/(.)\1ed$/.test(k)) add(cut(3)); }
  if (k.endsWith('ing')) { add(cut(3)); add(cut(3) + 'e'); if (/(.)\1ing$/.test(k)) add(cut(4)); }
  if (k.endsWith('ier')) add(cut(3) + 'y');
  if (k.endsWith('iest')) add(cut(4) + 'y');
  if (k.endsWith('er')) { add(cut(2)); add(cut(1)); }
  if (k.endsWith('est')) { add(cut(3)); add(cut(2)); }
  if (k.endsWith('ly')) { add(cut(2)); if (k.endsWith('ily')) add(cut(3) + 'y'); }
  return [...c];
}
async function enLemmaHit(k) {
  for (const c of enLemmas(k)) {
    try { const s = await shard('en', c); if (s.e[c]) return { key: c, e: s.e[c] }; } catch {}
  }
  return null;
}
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
async function suggest(ns, k, n = 6) {
  const max = k.length > 6 ? 2 : 1, seen = new Set(), out = [];
  for (const p of [k, k.slice(0, 2)]) {
    let s; try { s = await shard(ns, p); } catch { continue; }
    for (const key in s.e) {
      if (seen.has(key)) continue; seen.add(key);
      const d = lev(k, key, max);
      if (d <= max) out.push({ key, d, e: s.e[key] });
    }
  }
  out.sort((a, b) => a.d - b.d || (b.e.r || 0) - (a.e.r || 0));
  return out.slice(0, n).map(x => ns === 'de'
    ? { ns, key: x.key, h: headsOf(x.e)[0] || x.key, g: x.e.g, gen: genderOfEntry(x.e) }
    : { ns, key: x.key, h: x.e.h || x.key, g: x.e.g });
}

async function showDe(key) {
  const s = await shard('de', key);
  let e = s.e[key];
  if (!e) {
    const lem = s.f?.[key];
    if (lem && lem.length) { location.replace(link('de', fold(lem[0]))); return; }
    return showMissingDe(key);
  }
  const lemmaOf = s.f?.[key] || [];
  const cards = e.c || [];
  const lineMap = new Map();
  const ids = [...new Set(cards.flatMap(c => c.d || []))];
  (await dingLines(ids)).forEach((l, i) => lineMap.set(ids[i], l));

  let html = '';
  const sorted = [...cards].sort((a, b) => ((b.w || b.v) ? 1 : 0) - ((a.w || a.v) ? 1 : 0) || (b.d?.length || 0) - (a.d?.length || 0));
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
  for (const c of sorted) { addHi(c.h); for (const w of [...(c.w || []), ...(c.v || [])]) for (const f of w.f || []) addHi(f[0]); }
  let first = true, exSlot = false;
  for (const c of sorted) {
    const ws = c.w || [], vs = c.v || [];
    let gen = '';
    for (const w of [...ws, ...vs]) if (w.gen) { gen = w.gen; break; }
    const mainLines = (c.d || []).map(id => lineMap.get(id)).filter(Boolean);
    if (!gen) for (const L of mainLines) {
      for (const v of splitVariants(L[0][0])) if (cleanDing(v).replace(DE_OBJ, '') === c.h || cleanDing(v) === c.h) { gen = dingGender(v); if (gen) break; }
      if (gen) break;
    }
    const g1 = gen.length === 1 || gen === 'pl' ? gen : '';
    const ipa = [...vs, ...ws].find(w => w.ipa)?.ipa;
    const item = { ns: 'de', key, h: c.h, g: e.g, gen: g1 };
    if (first) addHistory(item);
    const enMain = [];
    for (const L of mainLines.slice(0, 2)) for (const v of splitVariants(L[0][1])) { const cv = cleanDing(v); if (cv && !enMain.includes(cv) && enMain.length < 6) enMain.push(cv); }
    if (!enMain.length) for (const v of vs) for (const sn of v.s.slice(0, 3)) for (const w of sn.en || []) if (enMain.length < 5 && !enMain.includes(w)) enMain.push(w);
    if (!enMain.length) for (const w of ws) for (const sn of w.s.slice(0, 2)) { const g = sn.g.split(' — ').pop(); if (enMain.length < 4) enMain.push(g.length > 50 ? g.slice(0, 50) + '…' : g); }
    const poss = [...new Set([...vs, ...ws].map(w => w.p))].slice(0, 2);

    html += `<div class="hw"><h1>${g1 ? `<span class="art ${g1}">${ART[g1]}</span>` : ''}${esc(c.h)}</h1>
      ${first && lemmaOf.length ? `<div class="also">auch Form von ${lemmaOf.map(l => `<a href="${link('de', fold(l))}">${esc(l)}</a>`).join(', ')}</div>` : ''}</div>
    <div class="pron"><button class="spk" data-speak="${esc((g1 ? ART[g1] + ' ' : '') + c.h)}" aria-label="Aussprechen">${SPK_BIG}<span class="ipa">${ipa ? esc(ipa) : 'Anhören'}</span></button>
      ${poss.map(p => `<span class="posl">${esc(posName(p))}</span>`).join('')}</div>
    ${enMain.length ? `<div class="gloss">${enMain.map(esc).join('<span class="sep">·</span>')}</div>` : ''}`;
    first = false;

    // meanings in German (de.wiktionary)
    if (vs.length) {
      html += sec('mean', 'Bedeutung', vs.map(v => `<div class="sub">${posHead(posName(v.p), (g1 && v.p === 'noun' ? ART[g1] + ' ' : '') + c.h)}
        ${senseList(v.s, { deEx: true, hi })}
        ${derivedBlock('Wortbildungen', [['', v.der, deLink]])}
        ${derivedBlock('Redewendungen', [['', v.rw, x => `<span class="rw">${esc(x)}</span>`]])}</div>`).join(''));
    }
    // meanings in English (en.wiktionary)
    if (ws.length) {
      html += sec('eng', vs.length ? 'In English' : 'Bedeutungen', ws.map(w => `<div class="sub">${posHead(posEn(w.p), c.h)}
        ${w.head && w.head !== c.h ? `<div class="headline">${esc(w.head)}</div>` : ''}
        ${senseList(w.s, { deEx: true, hi })}</div>`).join(''));
    }
    if (!exSlot) { html += '\u0001'; exSlot = true; }   // example sentences go right after the first meanings
    // conjugation / declension (English Wiktionary tables, else German Wiktionary forms)
    const fromDe = !ws.some(x => x.f?.length);
    for (const w of fromDe ? vs : ws) {
      w._word = c.h;
      if (!w.f || !w.f.length) continue;
      if (fromDe && w.p === 'verb') continue;   // German Wiktionary lists only a few verb forms: not enough for a table
      let t = '';
      if (w.p === 'verb') t = verbTables(w, c.h);
      else if (w.p === 'noun' || w.p === 'name') t = nounTable(w, w.gen || g1);
      else if (['adj', 'adv', 'num', 'det', 'pron', 'article'].includes(w.p)) t = w.p === 'adj' ? adjTables(w) : nounTable(w, '');
      if (t) html += sec('conj', w.p === 'verb' ? 'Konjugation' : w.p === 'adj' ? 'Steigerung & Deklination' : 'Deklination', t);
    }
    if (mainLines.length) {
      html += sec('tr', 'Deutsch → English', listMore(mainLines.map(L => `<div class="de">${dingText(L[0][0])}</div><div class="en">${dingText(L[0][1])}</div>`), 6));
    }
    const rel = [['Synonyme', 'syn'], ['Gegenteil', 'ant'], ['Verwandt', 'rel'], ['Ableitungen & Komposita', 'der']]
      .map(([t, k]) => [t, [...new Set(ws.flatMap(w => w[k] || []))]]).filter(x => x[1].length);
    if (rel.length) html += sec('syn', 'Wortfeld', rel.map(([t, l]) => `<div class="lbl">${t}</div><div class="words">${l.map(y => `<a href="${link('de', fold(y))}">${esc(y)}</a>`).join('')}</div>`).join(''));
    const ety = ws.map(w => w.ety).filter(Boolean);
    if (!ety.length) vs.forEach(v => v.ety && ety.push(v.ety));
    if (ety.length) html += sec('ori', 'Herkunft', ety.map(t => `<p class="ety">${esc(t)}</p>`).join('<br>'));
  }
  if (!sorted.length && lemmaOf.length) html += `<div class="hw"><div class="also">Form von ${lemmaOf.map(l => `<a href="${link('de', fold(l))}">${esc(l)}</a>`).join(', ')}</div></div>`;
  if (formsD.length && !sorted.some(c => [...(c.w || []), ...(c.v || [])].some(w => w.f?.length))) {
    html += sec('web', 'Formen & Zusammensetzungen', listMore(formsD.slice(0, 30).map(([d, en]) => `<div class="de">${dingText(d)}</div><div class="en">${dingText(en)}</div>`), 8));
  }
  // example sentences: Tatoeba first, then this word's own Ding sentences, then sentences found elsewhere (Wiktionary, Ding, subtitles)
  const xs = e.x || [], seenX = new Set(), realSents = [];
  const pushX = (d, en, src) => { d = String(d).replace(/\[[^\]]*\]|\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim(); const k = fold(d); if (d && !seenX.has(k)) { seenX.add(k); realSents.push([d, en || '', src || '']); } };
  xs.filter(x => !x[2]).forEach(x => pushX(x[0], x[1], 't'));
  sents.forEach(x => /[.!?…“"»]\s*$/.test(x[0].replace(/\[[^\]]*\]|\{[^}]*\}/g, '').trim()) ? pushX(x[0], x[1], 'd') : phrases.push(x));
  xs.filter(x => x[2]).forEach(x => pushX(x[0], x[1], x[2]));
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
  html += sec('web', 'Online nachschlagen', onlineDe(h0));
  paint(html, 'entry');
  wireEntry();
}

// rebuild the spelling (umlauts, ß, capital letter) from the parts: haustorschlussel -> Haustorschlüssel
function compoundSpelling(key, parts) {
  let pos = 0, out = '';
  for (let i = 0; i < parts.length; i++) {
    const h = headsOf(parts[i].e)[0] || parts[i].key, hk = fold(h);
    const at = key.indexOf(hk, pos);
    if (at < 0 || at - pos > 3) return '';
    out += key.slice(pos, at) + (i ? h.toLowerCase() : h);
    pos = at + hk.length;
  }
  return pos === key.length ? out : '';
}
// not in the dictionary: try to read it as a compound, otherwise suggest similar words
async function showMissingDe(key) {
  const parts = await splitCompound(key);
  const word = qInput.value.trim() && fold(qInput.value.trim()) === key ? qInput.value.trim() : key;
  if (parts) {
    const head = parts[parts.length - 1], gen = genderOfEntry(head.e);
    const shown = compoundSpelling(key, parts) || (gen ? word[0].toUpperCase() + word.slice(1) : word);
    addHistory({ ns: 'de', key, h: shown, gen, g: parts.map(p => headsOf(p.e)[0] || p.key).join(' + ') });
    paint(`<div class="hw"><h1>${gen && ART[gen] ? `<span class="art ${gen}">${ART[gen]}</span>` : ''}${esc(shown)}</h1>
        <div class="also">Zusammengesetztes Wort – nicht als eigener Eintrag gespeichert</div></div>
      <div class="pron"><button class="spk" data-speak="${esc((gen && ART[gen] ? ART[gen] + ' ' : '') + shown)}">${SPK_BIG}<span class="ipa">Anhören</span></button></div>
      <div class="gloss">${parts.map(p => esc(headsOf(p.e)[0] || p.key)).join('<span class="sep">+</span>')}</div>
      ${sec('mean', 'Wortbestandteile', `<ol class="senses">${parts.map(p => {
        const g = genderOfEntry(p.e);
        return `<li><a href="${link('de', p.key)}">${g && ART[g] ? `<span class="art ${g}">${ART[g]}</span>` : ''}${esc(headsOf(p.e)[0] || p.key)}</a>${p.e.g ? ` <span class="bul">•</span> <span class="sx">${esc(p.e.g)}</span>` : ''}</li>`;
      }).join('')}</ol><div class="gen-note">Im Deutschen bestimmt der letzte Teil Bedeutung und Artikel: ein ${esc(headsOf(head.e)[0] || head.key)} – genauer bestimmt durch den ersten Teil.</div>`)}
      ${sec('web', 'Online nachschlagen', onlineDe(shown))}`, 'entry');
    wireEntry();
    return;
  }
  const sug = await suggest('de', key);
  paint(`<div class="hw"><h1>${esc(word)}</h1><div class="also">Nicht im Offline-Wörterbuch</div></div>
    ${sug.length ? `<div class="h2t">Meintest du …</div><div class="card results">${sug.map(resItem).join('')}</div>` : ''}
    ${sec('web', 'Online nachschlagen', onlineDe(word))}`, 'entry');
}

async function showEn(key) {
  const s = await shard('en', key);
  const e = s.e[key];
  if (!e) {
    const lem = s.f?.[key];
    if (lem && lem.length) { location.replace(link('en', enKey(lem[0]))); return; }
    const hit = await enLemmaHit(key);
    if (hit) { location.replace(link('en', hit.key)); return; }
    const sug = await suggest('en', key);
    paint(`<div class="hw"><h1>${esc(key)}</h1><div class="also">Not in the offline dictionary</div></div>
      ${sug.length ? `<div class="h2t">Did you mean …</div><div class="card results">${sug.map(resItem).join('')}</div>` : ''}
      ${sec('web', 'Online nachschlagen', onlineEn(key))}`, 'entry');
    return;
  }
  const h0 = e.h || key;
  addHistory({ ns: 'en', key, h: h0, g: e.g });
  const wn = e.wn || [], wk = e.wk || [];
  const ipa = wn.find(g => g.ipa)?.ipa;
  const poss = [...new Set([...wn, ...wk].map(g => posEn(g.p)))].slice(0, 3);
  // German equivalents for the summary line: Wiktionary translations first, then Ding, then German definitions
  const deWords = [];
  for (const [w] of e.t || []) if (deWords.length < 6 && !deWords.includes(w)) deWords.push(w);
  for (const [w] of e.rg || []) if (deWords.length < 6 && !deWords.includes(w)) deWords.push(w);
  let html = `<div class="hw"><h1>${esc(h0)}</h1></div>
    <div class="pron"><button class="spk" data-speak="${esc(h0)}" data-lang="en-GB" aria-label="Pronounce">${SPK_BIG}<span class="ipa">${ipa ? '/' + esc(ipa) + '/' : 'Listen'}</span></button>
      ${poss.length ? poss.map(p => `<span class="posl">${esc(p)}</span>`).join('') : '<span class="posl">English</span>'}</div>
    ${deWords.length ? `<div class="gloss">${deWords.map(deLink).join('<span class="sep">·</span>')}</div>` : (e.g && !wn.length && !wk.length ? `<div class="gloss">${esc(e.g)}</div>` : '')}`;
  if (wn.length) {
    html += sec('eng', 'Meaning', wn.map(g => `<div class="sub">${posHead(posEn(g.p), h0)}
      ${senseList(g.s, { ns: 'en' })}
      ${derivedBlock('Derived', (g.der || []).map(([p, ws]) => [posEn(p), ws, enLink]))}</div>`).join(''));
  } else if (wk.length) {
    html += sec('eng', 'Meaning', wk.map(g => `<div class="sub">${posHead(posEn(g.p), h0)}${senseList(g.s, { ns: 'en' })}</div>`).join(''));
  }
  if (e.t?.length) {
    const groups = new Map();
    for (const [w, pos, sense, gen] of e.t) {
      const k = (pos || '') + '|' + (sense || '');
      if (!groups.has(k)) groups.set(k, { pos, sense, words: [] });
      groups.get(k).words.push([w, gen]);
    }
    html += sec('tr', 'English → Deutsch', [...groups.values()].map(g =>
      `<div class="sub">${g.pos ? `<div class="posh">${esc(posEn(g.pos))}</div>` : ''}${g.sense ? `<div class="headline">${esc(g.sense)}</div>` : ''}
       <div class="words">${g.words.map(([w, gen]) => `<a href="${link('de', fold(w.replace(DE_OBJ, '')))}">${gen && ART[gen] ? `<span class="art ${gen}">${ART[gen]}</span>` : ''}${esc(w)}</a>`).join('')}</div></div>`).join(''));
  }
  if (e.d?.length) {
    const refs = e.d.map(x => (typeof x === 'number' ? [x, 0] : x));
    const lines = await dingLines(refs.map(r => r[0]));
    html += sec(e.t?.length ? 'mean' : 'tr', e.t?.length ? 'Wörterbuch' : 'English → Deutsch', listMore(refs.map(([lid, i], n) => {
      const L = lines[n]; const p = L[i] || L[0];
      const head = cleanDing(splitVariants(L[0][0])[0]).replace(DE_OBJ, '');
      return `<a href="${link('de', fold(head))}" class="de" style="color:inherit;display:block">${dingText(p[0])}</a><div class="en">${dingText(p[1])}</div>`;
    }), 10));
  }
  if (e.rg?.length) {
    html += sec('syn', 'Weitere deutsche Wörter', `<div class="words">${e.rg.map(([w, pos, gen]) =>
      `<a href="${link('de', fold(w))}">${gen && gen.length === 1 && ART[gen] ? `<span class="art ${gen}">${ART[gen]}</span>` : ''}${esc(w)}</a>`).join('')}</div>`);
  }
  html += sec('web', 'Online nachschlagen', onlineEn(h0));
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
    <div class="sec-title" style="margin-top:0">Darstellung</div>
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
    <div class="card small muted">Wiktionary (CC BY-SA) via kaikki.org · Ding/BEOLINGUS, TU Chemnitz (GPL) · Wiktionary Deutsch (CC BY-SA) via kaikki.org · Open English WordNet (CC BY 4.0) · Tatoeba (CC BY 2.0 FR) · Filmuntertitel: OpenSubtitles 2018 via OPUS. Die Daten werden monatlich neu gebaut. Dein Verlauf bleibt auf diesem Gerät.</div>
    <button class="btn wide" style="margin-top:8px" id="closeSheet">Fertig</button></div>`;
  sh.hidden = false;
  const close = () => { sh.hidden = true; if (view.dataset.mode === 'home') showHome(); };
  sh.onclick = ev => { if (ev.target === sh) close(); };
  $('#closeSheet').onclick = close;
  $('#rate').oninput = ev => LS.set('rate', +ev.target.value);
  $('#themeSeg').onclick = ev => {
    const b = ev.target.closest('button[data-theme]'); if (!b) return;
    LS.set('theme', b.dataset.theme); applyTheme(b.dataset.theme);
    $('#themeSeg').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  };
  $('#redl').onclick = () => { sh.hidden = true; LS.set('installedMeta', null); location.hash = ''; clearSearch(); loadMeta().then(showHome); };
};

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
