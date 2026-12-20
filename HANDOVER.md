# Handover: Wörterbuch (offline German ⇄ English dictionary PWA)

For the assistant or developer taking over. Everything in this folder is the complete repository content.

## Goal

Dushyant (GitHub user **thisisdbm**) wants his own offline German–English dictionary on his iPhone home screen. It must work both ways (DE→EN and EN→DE) and show, for each word: meanings, conjugation/declension tables, varied examples, real-life sentences and the closest English equivalent. It must be free, set up from his phone, and easy to update later.

## Deploy target

- Repository: `thisisdbm/Woerterbuch` (public, branch `main`, already exists with only a README.md; replace that README).
- Hosting: GitHub Pages, **Source = GitHub Actions** (Settings → Pages). The workflow is `.github/workflows/build.yml`.
- Live URL after the first successful run: `https://thisisdbm.github.io/Woerterbuch/`

## Task

1. Push every file in this folder to `main`, keeping the paths exactly (including `.github/workflows/build.yml`).
2. Make sure Settings → Pages → Source is **GitHub Actions**.
3. The push starts the workflow "Build dictionary and publish". The first run takes about 20–40 minutes, because it downloads about 3 GB of source data.
4. When it's green, open the live URL and check that `data/meta.json` loads and that a search for „gehen“ shows conjugation tables.
5. If the run fails, read the log and fix it (see "Known risks").

## How it works

```
GitHub Actions (monthly + on push)
  fetch_sources.sh  → src/  (Ding, Tatoeba, Wiktionary via kaikki.org)
  build_data.py     → data-out/ (≈100–150 MB of sharded JSON)
  assemble _site/   → app files + data/ → GitHub Pages
iPhone (PWA)
  index.html + app.js + styles.css + sw.js + manifest + icons
  first run: "Herunterladen" stores all data/ files in Cache Storage → fully offline
```

| File | Purpose |
|---|---|
| `index.html`, `app.js`, `styles.css` | The app (vanilla JS, no build step). Hash routes `#de/<key>` and `#en/<key>`. The search bar is a fixed bottom dock that follows the iOS keyboard (visualViewport). |
| `wotd.js` | Curated word-of-the-day lists (`window.WOTD.de`: B2–C2 German, `window.WOTD.en`: advanced English). Rendered on the home screen by `wotdHtml()` in app.js; the daily pick is a fixed stride through the list, so nothing repeats until the list is exhausted. To add words, append entries in the same format. |
| `sw.js` | Service worker: caches the app shell (stale-while-revalidate); data comes from page-managed caches `wb-data-<version>`. |
| `manifest.webmanifest`, `icon-*.png`, `apple-touch-icon.png` | Home-screen install. Icons sit at the root on purpose (the phone upload flow couldn't make folders). |
| `fetch_sources.sh` | Downloads sources. Each one is optional; failures are logged and skipped. |
| `build_data.py` | Python 3 stdlib only. Builds shards. `python3 build_data.py --out data-out --kaikki … --ding … --tatoeba …` |
| `.github/workflows/build.yml` | Build + deploy. Caches the built data per month (only if Wiktionary succeeded), so app-only pushes deploy in about 2 minutes. |

### Data sources

- **Wiktionary** (English edition) via kaikki.org: `https://kaikki.org/dictionary/raw-wiktextract-data.jsonl.gz` (≈2.9 GB gz), streamed through `grep -E '"(lang_)?code": ?"de"'`. This keeps German entries (`lang_code == "de"`: senses, examples, forms/inflection tables, IPA, etymology) and English entries with German translations (`translations[].code|lang_code == "de"`).
- **Ding/BEOLINGUS** de-en: cloned from `github.com/SavSanta/ding-de` (newest `de-en.txt.*.xz`), with a fallback to TU Chemnitz.
- **Tatoeba** per-language exports: `deu_sentences.tsv.bz2`, `eng_sentences.tsv.bz2`, `deu-eng_links.tsv.bz2`.

### Output format (`data/`)

- `meta.json`: `version`, `built`, `shards{de,en}`, `files[[path,bytes]]`, `bytes`, `stats`, `dingChunk`, `tagsets[]`.
- `de/<shard>.json`: `{"e": {key: {c:[cards], g: summary, r: rank, x: [[de,en] Tatoeba]}}, "f": {formKey: [lemma…]}}`.
  - A card is `{h: headword, w: [Wiktionary entries], d: [Ding line ids]}`.
  - A Wiktionary entry is `{p, gen, ipa, head, s:[{g,t,x,syn}], f:[[form, tagsetIdx]], ety, syn, ant, der, rel}`.
- `en/<shard>.json`: `{"e": {key: {h, g, r, t:[[de,pos,sense,gender]], d:[lineId | [lineId, subIdx]], rg:[[de,pos,gender]]}}}`.
- `dl/<n>.json`: Ding lines, `dingChunk` (1500) per file. Each line is a list of `[de, en(, type)]` sub-entries; type `f` = form/compound, `s` = sentence, default = phrase; index 0 is the main entry.
- Keys: `fold()` = lowercase, ß→ss, accents and umlauts stripped. English keys also drop a leading to/a/an/the. Shard = first 3 chars padded with `_` (non a–z → `_`), or 2 chars when that group is under 900 KB. **`fold`, `enKey` and `pad` must stay identical in `build_data.py` and `app.js`.**

## Testing so far

- Full pipeline run with the **real Ding** file (205k lines) plus small hand-made Wiktionary/Tatoeba samples in the real formats. Output was 79 MB from Ding alone.
- The app was tested in headless Chrome at iPhone size: search, inflected-form redirect (ging → gehen), umlaut-free search, EN→DE, conjugation tabs, declension, full offline download, then a reload and lookups with the network off.
- **Not yet tested:** a run with the full real Wiktionary and Tatoeba data (they couldn't be downloaded from the build sandbox). The first Actions run is the first real test.

## Known risks (where to look if the first run fails)

1. **Wiktionary download or grep step:** kaikki may rename the file. Check https://kaikki.org/dictionary/rawdata.html and update the URL in `fetch_sources.sh`.
2. **Memory or time on the runner:** the filtered JSONL may be several GB. `build_data.py` streams the input but holds the compact result in memory. If it runs out of memory, skip `pos == "name"` entries or cap `forms`.
3. **Tag names in inflection tables:** `app.js` → `analyseForms()` groups forms by person/number/case tags, and `LABEL` maps tense/mood tags to German labels. Unknown tags still render, just with raw tag names. Adjust `LABEL` and `DROP_T` after looking at real entries (e.g. gehen, Haus, schön).
4. **Pages artifact size:** keep `_site` under about 1 GB (expected 100–200 MB). If it's too big, raise `max_shard` or cap Ding lines per card.
5. **Cache key:** data is rebuilt only when `build_data.py` or `fetch_sources.sh` changes, or a new month starts. To force a rebuild, change either file (a comment is enough) or delete the cache under Actions → Caches.

## After deploy (the user's steps on iPhone)

Open the URL in Safari → Share → Add to Home Screen → open from the home screen on Wi-Fi → tap **Herunterladen**. Always use the home-screen icon (iOS keeps home-screen app storage).

## App features (Dec 2026 redesign)

- Pure dictionary since Dec 20 2026: the flashcard/learning system (Lernen, Wortschatz, streaks, daily goal) was removed at the user's request; he may want learning back later. Old `wb.deck`/`wb.act` keys may still sit in localStorage, unused. Home = offline banner, words of the day, recent lookups.
- The der/die/das trainer was removed (Dec 2026); `window.ARTIKEL` at the end of wotd.js is no longer used and can be deleted.
- Theme: Settings → Darstellung (Automatisch / Hell / Dunkel), stored in `wb.theme`; applied before first paint by an inline script in index.html (`html[data-theme]`).
- UI: bottom dock with search + tab bar (follows the iOS keyboard), view entrance animations, swipe from the left edge to go back, light/dark themes.
- Design v2 (modelled on an Oxford-based iOS dictionary the user likes): body text in **Crimson Text** (SIL OFL), loaded from jsDelivr `@fontsource/crimson-text@5` (latin subset, 400/600, normal/italic) and cached by sw.js in `wb-fonts-v1`; controls in SF. Italic serif headwords and page titles, grey pronunciation box, section cards with coloured header bands built by `sec(kind, title, body, button)` in app.js (kinds: mean, conj, tr, ex, ph, syn, ori, web; colours are CSS variables per kind, with dark variants). Floating frosted-glass header buttons (back / add-to-flashcards / settings) and a glass dock (tab pill + search pill; while searching the tabs turn into a cancel button). Word-of-the-day cards are full-colour gradients (hue changes daily).

## Meanings and coverage (Dec 20 2026)

- **German Wiktionary** (`https://kaikki.org/dewiktionary/raw-wiktextract-data.jsonl.gz`, ~300 MB, filtered to `"lang_code": "de"` → `src/dewikt-de.jsonl`). `load_dewikt()` stores per card `v: [{p, s:[{g (German definition), t, x:[examples], syn, ant, en:[English per sense]}], gen, ipa, der, rw (Redewendungen), ety, f}]`, adds new headwords and inflected forms to the search index, and EN→DE links (`rg`). Form pages (pos_title "… Form") only feed the forms index. Proper names (`pos == "name"`) are skipped. Verb forms from de.wiktionary are too sparse for tables, so the app shows tables from them only for nouns/adjectives.
- **Open English WordNet 2025** (`https://en-word.net/static/english-wordnet-2025.xml.gz`, GitHub release fallback) → `load_wordnet()` stores `wn: [{p, ipa, s:[{g, x, syn}], der:[[pos,[words]]]}]` on English keys, plus irregular forms in the en shard's `f`. English entries without WordNet keep up to 4 English-Wiktionary sense groups (`wk`).
- App layout per the user's reference screenshot: "Verb: invoke" heading, numbered senses with inline italic examples after "•", "= synonyms", "≠ opposites", "EN …", then Derived / Wortbildungen. German entries show "Bedeutung" (German) and "In English"; English entries show "Meaning" (WordNet).
- Words not in the data: German compounds are split client-side (`splitCompound`, Fugen -s/-es/-n/-en/-e/-er/-ens, head = last part), English inflections are reduced by `enLemmas`, and otherwise "Meintest du …" suggestions (edit distance ≤ 2 within the shard) plus online links.
- Shards are now 2, 3 or 4 letters (`pad(key, 4)` in build_data.py, `padN()` in app.js; the app tries 4 → 3 → 2).

## Example sentences (Dec 2026)

Every word should show practical sentences. `build_data.py` → `more_examples()` runs after Tatoeba and fills `e.x` up to 6 sentences per word, best sources first: examples from other Wiktionary entries that contain the word (`w`), Ding example sentences from other lines (`d`), movie/TV subtitles from **OpenSubtitles 2018 via OPUS** (`s`, only for words with fewer than 4, strict filters: 4–15 words, full sentence, sane length ratio, no profanity), and German-only Tatoeba sentences (`g`, last fallback). Matching uses headwords and all inflected forms. Entries are `[de, en, src]`; Tatoeba's own pairs stay `[de, en]`. `fetch_sources.sh` downloads `https://object.pouta.csc.fi/OPUS-OpenSubtitles/v2018/moses/de-en.txt.zip` (about 1 GB) into `src/subs/`; if it fails, the build continues without subtitles. The app shows the section „Beispielsätze“ right after the meanings, puts sentences containing the word first, highlights the word, tags subtitle sentences „Film“, and links to Linguee/Tatoeba/DWDS when nothing is stored offline.

## Licences

Wiktionary CC BY-SA 4.0 (kaikki.org/wiktextract, English and German editions) · Open English WordNet CC BY 4.0 · Ding GPL-2.0+ (TU Chemnitz) · Tatoeba CC BY 2.0 FR. The credits are shown in the app's settings sheet.
