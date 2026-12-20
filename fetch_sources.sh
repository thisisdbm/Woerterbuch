#!/usr/bin/env bash
# Downloads the free dictionary sources. Runs on GitHub's servers (GitHub Actions), not on your phone.
# Every source is optional: if one fails, the build continues with the others.
set -uo pipefail
mkdir -p src/tatoeba
cd src

echo "== Ding / BEOLINGUS (German-English dictionary)"
if git clone --depth 1 -q https://github.com/SavSanta/ding-de ding-de; then
  f=$(ls ding-de/de-en.txt*.xz 2>/dev/null | sort | tail -1)
  [ -n "$f" ] && xz -dc "$f" > de-en.txt
fi
if [ ! -s de-en.txt ]; then
  curl -fsSL --retry 3 https://ftp.tu-chemnitz.de/pub/Local/urz/ding/de-en/de-en.txt.gz | gunzip > de-en.txt || rm -f de-en.txt
fi
ls -la de-en.txt 2>/dev/null || echo "Ding not available"

echo "== Tatoeba (real sentences)"
for f in deu/deu_sentences.tsv.bz2 eng/eng_sentences.tsv.bz2 deu/deu-eng_links.tsv.bz2; do
  curl -fsSL --retry 3 -o "tatoeba/$(basename "$f")" "https://downloads.tatoeba.org/exports/per_language/$f" \
    || echo "Tatoeba $f failed"
done
ls -la tatoeba

echo "== Wiktionary via kaikki.org (2.9 GB compressed; keeps only German entries and English entries with German translations)"
if curl -fL --retry 5 --retry-delay 10 -C - -o raw.jsonl.gz https://kaikki.org/dictionary/raw-wiktextract-data.jsonl.gz; then
  DEC="gzip -dc"; command -v pigz >/dev/null && DEC="pigz -dc"
  $DEC raw.jsonl.gz | LC_ALL=C grep -E '"(lang_)?code": ?"de"' > kaikki-de.jsonl
  rm -f raw.jsonl.gz
  ls -la kaikki-de.jsonl
else
  echo "Wiktionary download failed"
fi

echo "== German Wiktionary via kaikki.org (German definitions in German; ~300 MB compressed, keeps German entries only)"
if curl -fL --retry 5 --retry-delay 10 -C - -o dewikt.jsonl.gz https://kaikki.org/dewiktionary/raw-wiktextract-data.jsonl.gz; then
  DEC="gzip -dc"; command -v pigz >/dev/null && DEC="pigz -dc"
  $DEC dewikt.jsonl.gz | LC_ALL=C grep -E '"lang_code": ?"de"' > dewikt-de.jsonl
  rm -f dewikt.jsonl.gz
  ls -la dewikt-de.jsonl
else
  echo "German Wiktionary download failed"; rm -f dewikt.jsonl.gz
fi

echo "== Open English WordNet 2025 (English definitions, synonyms, derived words)"
curl -fL --retry 3 --retry-delay 10 -o wordnet.xml.gz https://en-word.net/static/english-wordnet-2025.xml.gz \
  || curl -fL --retry 3 --retry-delay 10 -o wordnet.xml.gz https://github.com/globalwordnet/english-wordnet/releases/download/2025-edition/english-wordnet-2025.xml.gz \
  || { echo "WordNet download failed"; rm -f wordnet.xml.gz; }
ls -la wordnet.xml.gz 2>/dev/null

echo "== OpenSubtitles 2018 DE-EN via OPUS (everyday example sentences; about 1 GB, unpacked to src/subs)"
mkdir -p subs
if curl -fL --retry 3 --retry-delay 10 --max-time 2400 -o subs.zip https://object.pouta.csc.fi/OPUS-OpenSubtitles/v2018/moses/de-en.txt.zip; then
  unzip -o -q subs.zip OpenSubtitles.de-en.de OpenSubtitles.de-en.en -d subs || unzip -o -q subs.zip -d subs || echo "unzip failed"
  rm -f subs.zip
  # if the archive used other paths, move the two text files into place
  for l in de en; do
    [ -s "subs/OpenSubtitles.de-en.$l" ] || { f=$(find subs -name "*.de-en.$l" | head -1); [ -n "$f" ] && mv "$f" "subs/OpenSubtitles.de-en.$l"; }
  done
  ls -la subs
else
  echo "OpenSubtitles download failed (examples will come from the other sources only)"
  rm -f subs.zip
fi
df -h . | tail -1
