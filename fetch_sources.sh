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
df -h . | tail -1
