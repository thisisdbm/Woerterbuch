#!/usr/bin/env python3
"""
Builds the offline data for the Wörterbuch app.

Sources (all free):
  - Wiktionary (English edition, via kaikki.org / wiktextract): meanings, examples,
    conjugation and declension tables, IPA, etymology, synonyms, EN->DE translations
  - Ding / BEOLINGUS (TU Chemnitz): ~400k German-English translations, phrases, example sentences
  - Tatoeba: real-life German sentences with English translations

Output: site/data/{de,en}/<shard>.json + site/data/meta.json
Every input is optional; whatever is present gets built.

Usage:
  python build_data.py --out site/data [--kaikki de.jsonl(.gz)] [--ding de-en.txt]
                       [--tatoeba DIR containing deu_sentences.tsv, eng_sentences.tsv, deu-eng_links.tsv]
"""
import argparse, bz2, gzip, heapq, json, lzma, os, re, sys, time, unicodedata
from collections import defaultdict

# ---------------------------------------------------------------- helpers

def openf(path):
    if path.endswith(".gz"):
        return gzip.open(path, "rt", encoding="utf-8", errors="replace")
    if path.endswith(".bz2"):
        return bz2.open(path, "rt", encoding="utf-8", errors="replace")
    if path.endswith(".xz"):
        return lzma.open(path, "rt", encoding="utf-8", errors="replace")
    return open(path, "r", encoding="utf-8", errors="replace")


def fold(s):
    """Search key: lowercase, umlauts folded (ä->a, ß->ss), accents removed, spaces collapsed.
    MUST match fold() in app.js."""
    s = s.strip().lower().replace("ß", "ss").replace("ẞ", "ss")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.replace("’", "'")
    s = re.sub(r"\s+", " ", s)
    return s


EN_LEAD = re.compile(r"^(to|a|an|the)\s+", re.I)


def en_key(s):
    """English key: like fold() but drops a leading 'to ', 'a ', 'an ', 'the '. MUST match app.js."""
    k = fold(s)
    k = EN_LEAD.sub("", k)
    return k


def split_variants(s):
    """Split 'a; b {x; y}; c' on '; ' but not inside brackets."""
    out, depth, cur = [], 0, []
    i = 0
    while i < len(s):
        ch = s[i]
        if ch in "{[(<":
            depth += 1
        elif ch in "}])>":
            depth = max(0, depth - 1)
        if depth == 0 and s.startswith("; ", i):
            out.append("".join(cur).strip()); cur = []; i += 2; continue
        cur.append(ch); i += 1
    if cur:
        out.append("".join(cur).strip())
    return [x for x in out if x]


def shard_char(c):
    return c if "a" <= c <= "z" else "_"


def pad(key):
    return "".join(shard_char(c) for c in (key + "___")[:3])


ANNOT = re.compile(r"\{[^}]*\}|\[[^\]]*\]|<[^>]*>|/[A-Z][^/]*/")
PARENS = re.compile(r"\([^)]*\)")


def clean(s):
    """Strip Ding annotations: {n} [coll.] <alt> /Abk./ (comments)."""
    s = ANNOT.sub("", s)
    s = PARENS.sub("", s)
    s = re.sub(r"[⇆⇔↔→←†©®™●◊]", "", s)
    s = re.sub(r"\s+", " ", s)
    s = re.sub(r"\s+([;,.!?])", r"\1", s).strip(" ,;:")
    return s


DE_OBJ = re.compile(r"^((sich|etw\.|jdn\.|jdm\.|jds\.|jdm\./jdn\.|jdn\./etw\.|jdm\./etw\.|etw\./jdn\.)\s+)+")
EN_OBJ = re.compile(r"\b(sb\.|sth\.|sb\./sth\.|sth\./sb\.|oneself|sb\.'s|one's)\s*")


def de_headkeys(variant):
    c = clean(variant)
    if not c:
        return None, []
    keys = []
    base = DE_OBJ.sub("", c).strip()
    if base and len(base.split()) <= 4:
        keys.append(fold(base))
    return (base or c), list(dict.fromkeys(keys))


PRONOUN_FORM = re.compile(r"^(ich|du|er|sie|es|wir|ihr|man)(/(ich|du|er|sie|es|wir|ihr))*\s+\S+(\s+\S+)?$")


def sub_type(de, en):
    d = de.strip()
    first = clean(split_variants(d)[0]) if d else ""
    if re.search(r"[.!?…“\"]$", d) or len(first.split()) >= 6:
        return "s"
    cd = clean(d)
    if " " not in cd or PRONOUN_FORM.match(cd):
        return "f"
    return "p"


class Store:
    """Collects data per namespace and key, then writes size-balanced shards."""

    def __init__(self):
        self.ns = {"de": {}, "en": {}}
        self.ding_lines = []
        self.tagsets = {}

    def tagset(self, tags):
        if tags not in self.tagsets:
            self.tagsets[tags] = len(self.tagsets)
        return self.tagsets[tags]

    def de(self, key):
        d = self.ns["de"]
        if key not in d:
            d[key] = {"c": {}, "r": 0}
        return d[key]

    def de_card(self, key, head):
        e = self.de(key)
        c = e["c"]
        if head not in c:
            c[head] = {"h": head}
        return c[head]

    def en(self, key):
        d = self.ns["en"]
        if key not in d:
            d[key] = {"r": 0}
        return d[key]


# ---------------------------------------------------------------- Wiktionary

JUNK_TAGS = {"table-tags", "inflection-template", "class", "romanization", "error-unknown-tag",
             "multiword-construction", "error-unrecognized-form"}
GENDER = {"masculine": "m", "feminine": "f", "neuter": "n"}


def compact_example(ex):
    t = (ex.get("text") or "").strip()
    if not t or len(t) > 300:
        return None
    tr = (ex.get("translation") or ex.get("english") or "").strip()
    return [t, tr] if tr else [t]


def gender_of(obj):
    g = set()
    for ht in obj.get("head_templates") or []:
        exp = ht.get("expansion") or ""
        w = obj.get("word", "")
        rest = exp[len(w):] if exp.startswith(w) else exp
        m = re.match(r"\s*((?:[mfn](?:\s+or\s+|\s*,\s*|\s*/\s*)?)+)(?:\s|\(|$|,)", rest)
        if m:
            for ch in re.findall(r"\b([mfn])\b", m.group(1)):
                g.add(ch)
    for t in obj.get("tags") or []:
        if t in GENDER:
            g.add(GENDER[t])
    order = "mfn"
    return "".join(sorted(g, key=order.index))


def words_of(lst, cap):
    out = []
    for x in lst or []:
        w = x.get("word") if isinstance(x, dict) else None
        if w and w not in out and len(w) < 60:
            out.append(w)
        if len(out) >= cap:
            break
    return out


def load_kaikki(path, st, forms_index):
    n_de = n_en = n_tr = 0
    t0 = time.time()
    with openf(path) as f:
        for line in f:
            try:
                obj = json.loads(line)
            except Exception:
                continue
            lc = obj.get("lang_code")
            if lc == "de":
                n_de += 1
                add_de_entry(obj, st, forms_index)
            elif lc == "en":
                n_en += 1
                n_tr += add_en_translations(obj, st)
    print(f"  kaikki: {n_de} German entries, {n_en} English entries -> {n_tr} EN->DE translations "
          f"({time.time()-t0:.0f}s)", flush=True)


def add_de_entry(obj, st, forms_index):
    word = (obj.get("word") or "").strip()
    pos = obj.get("pos") or ""
    if not word or len(word) > 60:
        return
    lemma_senses = []
    for s in obj.get("senses") or []:
        fo = s.get("form_of") or s.get("alt_of")
        tags = [t for t in (s.get("tags") or []) if t not in JUNK_TAGS]
        if fo and ("form-of" in tags or s.get("form_of")):
            for x in fo:
                lw = x.get("word")
                if lw and lw != word:
                    forms_index[fold(word)].add(lw)
            continue
        gl = s.get("glosses") or s.get("raw_glosses") or []
        if not gl:
            continue
        g = gl[-1]
        if len(gl) > 1 and len(gl[0]) < 80:
            g = gl[0] + " — " + gl[-1] if gl[0] != gl[-1] else g
        sense = {"g": g[:400]}
        tags = [t for t in tags if t not in ("form-of", "alt-of")]
        if tags:
            sense["t"] = tags[:6]
        exs = [compact_example(e) for e in (s.get("examples") or [])]
        exs = [e for e in exs if e][:4]
        if exs:
            sense["x"] = exs
        syn = words_of(s.get("synonyms"), 6)
        if syn:
            sense["syn"] = syn
        lemma_senses.append(sense)
    if not lemma_senses:
        return
    ent = {"p": pos, "s": lemma_senses[:20]}
    gen = gender_of(obj) if pos in ("noun", "name") else ""
    if gen:
        ent["gen"] = gen
    for snd in obj.get("sounds") or []:
        if snd.get("ipa"):
            ent["ipa"] = snd["ipa"]
            break
    hts = obj.get("head_templates") or []
    if hts and hts[0].get("expansion"):
        ent["head"] = hts[0]["expansion"][:250]
    forms = []
    seen = set()
    for fm in obj.get("forms") or []:
        form = (fm.get("form") or "").strip()
        tags = [t for t in (fm.get("tags") or []) if t not in JUNK_TAGS]
        if not form or form == "-" or form == "—" or len(form) > 60:
            continue
        if set(fm.get("tags") or []) & {"table-tags", "inflection-template", "class"}:
            continue
        k = (form, " ".join(sorted(tags)))
        if k in seen:
            continue
        seen.add(k)
        forms.append([form, st.tagset(" ".join(sorted(tags)))])
        if fold(form) in ARTICLES or "article" in tags:
            continue  # articles in declension tables are not forms of the noun (kept out of the search index)
        if form != word and "auxiliary" not in tags:
            fk = fold(form)
            if fk != fold(word):
                forms_index[fk].add(word)
            # separable/compound forms like "fange an": also index the first token
            toks = form.split(" ")
            if len(toks) == 2 and toks[1] in SEP_PARTICLES:
                forms_index[fold(toks[0])].add(word)
    if forms:
        ent["f"] = forms[:400]
    ety = obj.get("etymology_text")
    if ety:
        ent["ety"] = ety[:500]
    syn = words_of(obj.get("synonyms"), 12)
    if syn:
        ent["syn"] = syn
    ant = words_of(obj.get("antonyms"), 8)
    if ant:
        ent["ant"] = ant
    der = words_of(obj.get("derived"), 40)
    if der:
        ent["der"] = der
    rel = words_of(obj.get("related"), 20)
    if rel:
        ent["rel"] = rel
    card = st.de_card(fold(word), word)
    card.setdefault("w", []).append(ent)


ARTICLES = {"der", "die", "das", "des", "dem", "den", "ein", "eine", "einen", "einem", "einer", "eines",
            "kein", "keine", "keinen", "keinem", "keiner", "keines"}
SEP_PARTICLES = {"ab", "an", "auf", "aus", "bei", "ein", "fest", "fort", "her", "hin", "los", "mit",
                 "nach", "vor", "weg", "zu", "zurück", "zusammen", "dar", "durch", "über", "um", "unter",
                 "wieder", "heraus", "herein", "hinaus", "vorbei", "weiter", "kennen", "statt", "teil"}


def add_en_translations(obj, st):
    word = (obj.get("word") or "").strip()
    if not word or len(word) > 50:
        return 0
    n = 0
    k = en_key(word)
    if not k:
        return 0
    for tr in obj.get("translations") or []:
        code = tr.get("lang_code") or tr.get("code")
        if code != "de":
            continue
        w = (tr.get("word") or "").strip()
        if not w or len(w) > 60:
            continue
        e = st.en(k)
        lst = e.setdefault("t", [])
        if len(lst) >= 40 or any(x[0] == w and x[2] == (tr.get("sense") or "")[:90] for x in lst):
            continue
        tags = [GENDER.get(t, t) for t in (tr.get("tags") or []) if t in GENDER]
        lst.append([w, obj.get("pos") or "", (tr.get("sense") or "")[:90], "".join(tags)])
        e.setdefault("h", word)
        n += 1
    return n


GLOSS_SPLIT = re.compile(r"[;,]")


def reverse_glosses(st):
    """Index German lemmas under the English words of their short glosses (en -> de)."""
    n = 0
    for key, e in st.ns["de"].items():
        for head, card in e["c"].items():
            for ent in card.get("w", []):
                for s in ent["s"][:6]:
                    g = s["g"].split(" — ")[-1]
                    g = PARENS.sub("", g)
                    for part in GLOSS_SPLIT.split(g):
                        part = part.strip().strip(".")
                        if not part or len(part) > 30 or len(part.split()) > 3:
                            continue
                        k = en_key(part)
                        if not k or len(k) < 2:
                            continue
                        en = st.en(k)
                        lst = en.setdefault("rg", [])
                        if len(lst) < 30 and not any(x[0] == head for x in lst):
                            lst.append([head, ent["p"], ent.get("gen", "")])
                            en.setdefault("h", part)
                            n += 1
    print(f"  reverse glosses: {n} EN->DE links", flush=True)


# ---------------------------------------------------------------- Ding

DING_CHUNK = 1500


def load_ding(path, st):
    """Each Ding line is stored once in dl/<n>.json; German and English keys point to it by id."""
    n = 0
    nen = 0
    st.ding_lines = []
    with openf(path) as f:
        for line in f:
            if line.startswith("#") or " :: " not in line:
                continue
            de_side, en_side = line.rstrip("\n").split(" :: ", 1)
            des = [x.strip() for x in de_side.split(" | ")]
            ens = [x.strip() for x in en_side.split(" | ")]
            if len(des) != len(ens):
                m = min(len(des), len(ens))
                des, ens = des[:m], ens[:m]
            if not des or not des[0]:
                continue
            pairs = []
            for i, (d, e) in enumerate(zip(des, ens)):
                if d and e:
                    t = "m" if i == 0 else sub_type(d, e)
                    pairs.append([d, e] if t in ("m", "p") else [d, e, t])
            pairs = pairs[:40]
            if not pairs:
                continue
            lid = len(st.ding_lines)
            st.ding_lines.append(pairs)
            n += 1
            for vpos, variant in enumerate(split_variants(des[0])):
                head, keys = de_headkeys(variant)
                for k in keys[:1]:
                    if not k or len(k) > 60:
                        continue
                    card = st.de_card(k, head)
                    card.setdefault("_d", []).append((min(vpos, 2), lid))
            for i, p in enumerate(pairs):
                d, e = p[0], p[1]
                if i > 0 and (len(p) < 3 or p[2] != "f" or len(clean(e).split()) > 3):
                    continue
                dmain = DE_OBJ.sub("", clean(split_variants(d)[0]))
                for vpos, ev in enumerate(split_variants(e)):
                    c = clean(EN_OBJ.sub("", ev))
                    if not c or len(c.split()) > 4:
                        continue
                    k = en_key(c)
                    if not k or len(k) > 50:
                        continue
                    en = st.en(k)
                    en.setdefault("_d", []).append((lid, i, vpos, fold(dmain)))
                    en.setdefault("h", c)
                    nen += 1
    print(f"  ding: {n} lines, {nen} EN->DE links", flush=True)


# ---------------------------------------------------------------- Tatoeba

WORD = re.compile(r"[A-Za-zÄÖÜäöüßẞ]+(?:-[A-Za-zÄÖÜäöüß]+)*")


def load_tatoeba(d, st, forms_index):
    de_path = find(d, "deu_sentences.tsv")
    en_path = find(d, "eng_sentences.tsv")
    ln_path = find(d, "deu-eng_links.tsv")
    if not (de_path and en_path and ln_path):
        print("  tatoeba: files missing, skipped", flush=True)
        return
    links = {}
    with openf(ln_path) as f:
        for line in f:
            p = line.rstrip("\n").split("\t")
            if len(p) >= 2 and p[0] not in links:
                links[p[0]] = p[1]
    need_en = set(links.values())
    en = {}
    with openf(en_path) as f:
        for line in f:
            p = line.rstrip("\n").split("\t")
            if len(p) >= 3 and p[0] in need_en:
                en[p[0]] = p[2]
    de_keys = st.ns["de"]
    st.de_only = []          # German sentences without an English translation (last fallback)
    best = defaultdict(list)  # key -> heap of (-score, idx, de, en)
    counts = defaultdict(int)
    n = 0
    with openf(de_path) as f:
        for line in f:
            p = line.rstrip("\n").split("\t")
            if len(p) < 3:
                continue
            eid = links.get(p[0])
            if not eid or eid not in en:
                t = p[2].strip()
                if 12 <= len(t) <= 120 and len(st.de_only) < 1_500_000:
                    st.de_only.append(t)
                continue
            text = p[2].strip()
            toks = WORD.findall(text)
            nw = len(toks)
            if nw == 0 or len(text) > 160:
                continue
            n += 1
            score = abs(nw - 7) + (2 if nw < 3 else 0)
            lemmas = set()
            for t in toks:
                k = fold(t)
                cands = set()
                if k in de_keys:
                    cands.add(k)
                for lw in forms_index.get(k, ()):
                    cands.add(fold(lw))
                if len(cands) <= 3:
                    lemmas |= cands
            for k in lemmas:
                counts[k] += 1
                h = best[k]
                item = (-score, -n, text, en[eid])
                if len(h) < 8:
                    heapq.heappush(h, item)
                elif item > h[0]:
                    heapq.heapreplace(h, item)
    for k, h in best.items():
        if k in de_keys:
            de_keys[k]["x"] = [[a, b] for (_, _, a, b) in sorted(h, reverse=True)]
    for k, c in counts.items():
        if k in de_keys:
            de_keys[k]["r"] = c
    print(f"  tatoeba: {n} DE-EN sentence pairs, {len(best)} words with sentences", flush=True)


# ---------------------------------------------------------------- more example sentences
# Every word should show practical sentences. After Tatoeba, fill up (in this order, best first):
#   w  examples from other Wiktionary entries that contain the word (with translation)
#   d  Ding example sentences from other dictionary lines that contain the word (with translation)
#   s  movie/TV subtitles, OpenSubtitles 2018 via OPUS (everyday spoken German with English)
#   g  German-only Tatoeba sentences (no translation available)
# Stored in e["x"] as [de, en, src]; Tatoeba's own pairs stay [de, en].

X_TARGET = 6          # sentences per word
SUBS_FILL = 4         # subtitles only for words with fewer than this many sentences
SUBS_SECONDS = 45 * 60
SWEAR = re.compile(r"\b(fick\w*|gefickt\w*|fotze\w*|wichs\w*|hure\w*|huren\w*|nutte\w*|schlampe\w*|arschl\w*|schwuchtel\w*|neger\w*|"
                   r"fuck\w*|shit\w*|bitch\w*|cunt\w*|whore\w*|slut\w*|faggot\w*|nigg\w*|pussy\w*|motherf\w*)\b", re.I)
ANNOT_ONLY = re.compile(r"\{[^}]*\}|\[[^\]]*\]|<[^>]*>")


class Matcher:
    """Which dictionary keys does a sentence contain? Uses headwords and inflected forms."""

    def __init__(self, de_keys, forms_index):
        self.de_keys, self.fi, self.cache = de_keys, forms_index, {}

    def keys(self, text):
        out = set()
        for t in WORD.findall(text):
            r = self.cache.get(t)
            if r is None:
                k = fold(t)
                c = set()
                if k in self.de_keys:
                    c.add(k)
                for lw in self.fi.get(k, ()):
                    lk = fold(lw)
                    if lk in self.de_keys:
                        c.add(lk)
                r = frozenset(c) if len(c) <= 3 else frozenset()
                if len(self.cache) < 3_000_000:
                    self.cache[t] = r
            out |= r
        return out


def add_x(e, de, en, src):
    x = e.setdefault("x", [])
    if len(x) >= X_TARGET or any(y[0] == de for y in x):
        return False
    x.append([de, en, src])
    return True


def good_sentence(t, lo=3, hi=18, maxlen=140):
    if not t or len(t) > maxlen:
        return False
    n = len(WORD.findall(t))
    return lo <= n <= hi


def more_examples(st, forms_index, subs_dir):
    de = st.ns["de"]
    m = Matcher(de, forms_index)
    had = sum(1 for e in de.values() if e.get("x"))
    t0 = time.time()

    # w: examples inside all Wiktionary entries
    nw = 0
    for owner, e in list(de.items()):
        for c in e["c"].values():
            for ent in c.get("w", []):
                for sn in ent["s"]:
                    for ex in sn.get("x", []):
                        if len(ex) < 2 or not good_sentence(ex[0], 3, 22, 180):
                            continue
                        for k in m.keys(ex[0]):
                            if k != owner and add_x(de[k], ex[0], ex[1], "w"):
                                nw += 1

    # d: Ding example sentences (sub-entries of type "s"), except on the word's own lines
    own = defaultdict(set)
    for k, e in de.items():
        for c in e["c"].values():
            for _, lid in c.get("_d", []):
                own[k].add(lid)
    nd = 0
    for lid, pairs in enumerate(st.ding_lines):
        for p in pairs[1:]:
            if len(p) < 3 or p[2] != "s":
                continue
            d = re.sub(r"\s+", " ", ANNOT_ONLY.sub("", split_variants(p[0])[0])).strip()
            en = re.sub(r"\s+", " ", ANNOT_ONLY.sub("", split_variants(p[1])[0])).strip()
            if not en or not good_sentence(d, 3, 20, 160) or d[-1] not in ".!?…“\"»" or not d[0].isupper():
                continue
            for k in m.keys(d):
                if lid not in own.get(k, ()) and add_x(de[k], d, en, "d"):
                    nd += 1

    # s: subtitles, only for words that still need sentences
    ns_ = 0
    dpath = os.path.join(subs_dir or "", "OpenSubtitles.de-en.de")
    epath = os.path.join(subs_dir or "", "OpenSubtitles.de-en.en")
    if subs_dir and os.path.exists(dpath) and os.path.exists(epath):
        need = {k for k, e in de.items() if len(e.get("x", [])) < SUBS_FILL}
        print(f"  subtitles: {len(need)} words need sentences", flush=True)
        seen = set()
        lines = 0
        ts = time.time()
        with open(dpath, encoding="utf-8", errors="replace") as fd, open(epath, encoding="utf-8", errors="replace") as fe:
            for d, en in zip(fd, fe):
                lines += 1
                if lines % 2_000_000 == 0:
                    print(f"    {lines/1e6:.0f}M lines, {ns_} added, {len(need)} words still open ({time.time()-ts:.0f}s)", flush=True)
                    if time.time() - ts > SUBS_SECONDS or not need:
                        break
                d = d.strip(); en = en.strip()
                if not (16 <= len(d) <= 110 and 10 <= len(en) <= 120):
                    continue
                if d[0] in "-–([♪#" or en[0] in "-–([♪#" or d[-1] not in ".!?" or en[-1] not in ".!?":
                    continue
                if not (d[0].isupper() or d[0] in "„\"»") or not (en[0].isupper() or en[0] in "\"“"):
                    continue
                if "..." in d or "…" in d or "  " in d or not (0.5 <= len(en) / len(d) <= 1.9):
                    continue
                ks = m.keys(d) & need
                if not ks:
                    continue
                nwords = len(WORD.findall(d))
                if not 4 <= nwords <= 15 or SWEAR.search(d) or SWEAR.search(en):
                    continue
                h = hash(d)
                if h in seen:
                    continue
                seen.add(h)
                for k in ks:
                    if add_x(de[k], d, en, "s"):
                        ns_ += 1
                    if len(de[k].get("x", [])) >= SUBS_FILL:
                        need.discard(k)
        print(f"  subtitles: read {lines/1e6:.1f}M lines in {time.time()-ts:.0f}s", flush=True)
    else:
        print("  subtitles: not available, skipped", flush=True)

    # g: German-only Tatoeba sentences for words that still have fewer than two
    ng = 0
    need2 = {k for k, e in de.items() if len(e.get("x", [])) < 2}
    for t in getattr(st, "de_only", []):
        if not need2:
            break
        if not good_sentence(t, 3, 16, 120):
            continue
        for k in m.keys(t) & need2:
            if add_x(de[k], t, "", "g"):
                ng += 1
            if len(de[k]["x"]) >= 2:
                need2.discard(k)
    st.de_only = []
    now = sum(1 for e in de.values() if e.get("x"))
    print(f"  more examples: +{nw} Wiktionary, +{nd} Ding, +{ns_} subtitles, +{ng} German-only; "
          f"words with sentences {had} -> {now} of {len(de)} ({time.time()-t0:.0f}s)", flush=True)


def find(d, name):
    for ext in ("", ".bz2", ".gz", ".xz"):
        p = os.path.join(d, name + ext)
        if os.path.exists(p):
            return p
    return None


# ---------------------------------------------------------------- finalize + write

def summary_de(e, lines):
    cards = sorted(e["c"], key=lambda c: (not c.get("w"), -len(c.get("d", []))))
    for c in cards:
        for lid in c.get("d", [])[:1]:
            vs = [clean(v) for v in split_variants(lines[lid][0][1])]
            en = "; ".join(v for v in vs[:3] if v)
            if en:
                return en[:70]
        for w in c.get("w", []):
            return w["s"][0]["g"].split(" — ")[-1][:70]
    return ""


def summary_en(e, lines):
    out = []
    for lst, i in ((e.get("t"), 0), (e.get("d"), None), (e.get("rg"), 0)):
        for x in lst or []:
            if i is None:
                lid, j = (x, 0) if isinstance(x, int) else x
                w = clean(split_variants(lines[lid][j][0])[0])
            else:
                w = clean(split_variants(x[i])[0])
            if w and w not in out:
                out.append(w)
            if len(out) >= 4:
                break
        if len(out) >= 4:
            break
    return ", ".join(out)[:80]


def finalize(st, forms_index):
    de = st.ns["de"]
    for k, e in de.items():
        for c in e["c"].values():
            cand = c.pop("_d", None)
            if cand:
                # core senses first: Ding elaborates main meanings with many sub-entries (forms, phrases, examples)
                cand.sort(key=lambda x: (x[0] > 1, -min(len(st.ding_lines[x[1]]), 25), x[0], x[1]))
                out = []
                for _, lid in cand:
                    if lid not in out:
                        out.append(lid)
                c["d"] = out[:15]
        e["c"] = list(e["c"].values())
        e["g"] = summary_de(e, st.ding_lines)
    # forms index: put into the shard of the form; skip forms that are themselves headwords with the same lemma
    st.forms = {}
    for fk, lemmas in forms_index.items():
        if not fk or len(fk) > 60:
            continue
        ls = sorted(l for l in lemmas if fold(l) != fk)[:6]
        if ls:
            st.forms[fk] = ls
    de_rank = {k: e.get("r", 0) for k, e in de.items()}
    for k, e in st.ns["en"].items():
        cand = e.pop("_d", None)
        if cand:
            # primary translations first, then the first-named English variant, short and frequent German words
            cand.sort(key=lambda c: (c[1] > 0, min(c[2], 3), len(c[3].split()),
                                     -min(de_rank.get(c[3], 0), 50), len(c[3]), c[0]))
            seen, out = set(), []
            for lid, i, vpos, dk in cand:
                if (lid, i) in seen:
                    continue
                seen.add((lid, i))
                out.append([lid, i] if i else lid)
                if len(out) >= 25:
                    break
            e["d"] = out
        e.setdefault("h", k)
        e["g"] = summary_en(e, st.ding_lines)
    # English rank = number of translations
    for k, e in st.ns["en"].items():
        e["r"] = len(e.get("t", [])) * 3 + len(e.get("d", [])) + len(e.get("rg", []))


def dumps(o):
    return json.dumps(o, ensure_ascii=False, separators=(",", ":"))


def write(st, out, max_shard=900_000):
    os.makedirs(out, exist_ok=True)
    meta = {"version": time.strftime("%Y%m%d%H%M"), "built": time.strftime("%Y-%m-%d"), "shards": {}, "files": [], "stats": {}}
    total = 0
    for ns in ("de", "en"):
        groups = defaultdict(dict)  # pad3 -> {key: entry}
        for k, e in st.ns[ns].items():
            groups[pad(k)][k] = e
        fgroups = defaultdict(dict)
        if ns == "de":
            for fk, ls in st.forms.items():
                fgroups[pad(fk)][fk] = ls
        sizes = {}
        for p3 in set(groups) | set(fgroups):
            sizes[p3] = len(dumps(groups.get(p3, {}))) + len(dumps(fgroups.get(p3, {})))
        by2 = defaultdict(list)
        for p3 in sizes:
            by2[p3[:2]].append(p3)
        shards = {}
        for p2, p3s in by2.items():
            if sum(sizes[p] for p in p3s) > max_shard:
                for p in p3s:
                    shards[p] = [p]
            else:
                shards[p2] = p3s
        os.makedirs(os.path.join(out, ns), exist_ok=True)
        names = []
        for name, p3s in sorted(shards.items()):
            obj = {"e": {}}
            for p in p3s:
                obj["e"].update(groups.get(p, {}))
                if fgroups.get(p):
                    obj.setdefault("f", {}).update(fgroups[p])
            data = dumps(obj).encode("utf-8")
            fn = os.path.join(out, ns, name + ".json")
            with open(fn, "wb") as fo:
                fo.write(data)
            meta["files"].append([f"{ns}/{name}.json", len(data)])
            total += len(data)
            names.append(name)
        meta["shards"][ns] = names
        meta["stats"][ns + "_keys"] = len(st.ns[ns])
    os.makedirs(os.path.join(out, "dl"), exist_ok=True)
    for i in range(0, len(st.ding_lines), DING_CHUNK):
        data = dumps(st.ding_lines[i:i + DING_CHUNK]).encode("utf-8")
        name = f"dl/{i // DING_CHUNK}.json"
        with open(os.path.join(out, name), "wb") as fo:
            fo.write(data)
        meta["files"].append([name, len(data)])
        total += len(data)
    meta["dingChunk"] = DING_CHUNK
    meta["tagsets"] = [t for t, _ in sorted(st.tagsets.items(), key=lambda x: x[1])]
    meta["stats"]["ding_lines"] = len(st.ding_lines)
    meta["stats"]["forms"] = len(st.forms)
    meta["bytes"] = total
    with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as fo:
        fo.write(dumps(meta))
    print(f"wrote {len(meta['files'])} files, {total/1e6:.1f} MB "
          f"({meta['stats']['de_keys']} German keys, {meta['stats']['en_keys']} English keys, {len(st.forms)} forms)")
    biggest = sorted(meta["files"], key=lambda x: -x[1])[:5]
    print("  largest shards:", ", ".join(f"{a} {b/1e6:.1f}MB" for a, b in biggest))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--kaikki")
    ap.add_argument("--ding")
    ap.add_argument("--tatoeba")
    ap.add_argument("--subs", default="src/subs", help="folder with OpenSubtitles.de-en.de / .en (OPUS moses)")
    a = ap.parse_args()
    st = Store()
    forms_index = defaultdict(set)
    if a.kaikki and os.path.exists(a.kaikki):
        print("Wiktionary…", flush=True)
        load_kaikki(a.kaikki, st, forms_index)
    if a.ding and os.path.exists(a.ding):
        print("Ding…", flush=True)
        load_ding(a.ding, st)
    reverse_glosses(st)
    if a.tatoeba and os.path.isdir(a.tatoeba):
        print("Tatoeba…", flush=True)
        load_tatoeba(a.tatoeba, st, forms_index)
    print("More example sentences…", flush=True)
    more_examples(st, forms_index, a.subs)
    finalize(st, forms_index)
    write(st, a.out)


if __name__ == "__main__":
    main()
