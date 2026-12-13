# Wörterbuch — offline German ⇄ English dictionary

A free dictionary that lives on your iPhone home screen and works without internet.

**For every German word**
- der/die/das in colour, pronunciation (IPA and spoken audio), the closest English words at the top
- Meanings with examples (Wiktionary)
- **Conjugation**: overview (Präsens · Präteritum · Perfekt) plus every tense in tabs: Präsens, Präteritum, Perfekt, Plusquamperfekt, Futur I/II, Konjunktiv I/II, würde-Form, Imperativ, with the right auxiliary (sein/haben)
- **Declension**: noun case table with articles; adjective strong/weak/mixed tables and comparative/superlative
- **Real sentences** from Ding and Tatoeba, with translations (tap any word in a sentence to look it up)
- Phrases and idioms, compounds, synonyms and opposites, etymology
- Inflected forms work as search terms ("ging" → gehen, "Häuser" → Haus), and umlauts are optional ("uber" → über)

**English → German**: Wiktionary translations grouped by meaning, plus the Ding dictionary.

Also: saved words (★), history, and links to DWDS, Duden, Wiktionary and Linguee for when you're online.

## How it works

GitHub's servers download the free dictionary data once a month (about 20–40 minutes per run), shrink it, and publish it with the app on GitHub Pages. Your phone then downloads the finished data once and keeps it. Nothing runs on your Mac.

## Setup

1. Settings → Pages → Source: **GitHub Actions**.
2. Any push to `main` builds and publishes. The first run takes about 20–40 min (it downloads the dictionary data); see the Actions tab.
3. On iPhone: open **thisisdbm.github.io/Woerterbuch/** in Safari → Share → **Add to Home Screen** → open it from the home screen on Wi-Fi → tap **Herunterladen**.

See `HANDOVER.md` for the architecture, data format and troubleshooting.

## Updates

The data rebuilds by itself on the 2nd of each month. The app shows **Update verfügbar** when new data is ready. To change the app, upload changed files to the repository; the site republishes automatically.

## Sources and licences

- Wiktionary (CC BY-SA 4.0), extracted by kaikki.org / wiktextract
- Ding / BEOLINGUS dictionary, TU Chemnitz (GPL 2+)
- Tatoeba sentences (CC BY 2.0 FR)
