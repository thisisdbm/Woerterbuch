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


def pad(key, n=4):
    """Shard prefix of n characters (a-z, anything else '_'). MUST match padN() in app.js."""
    return "".join(shard_char(c) for c in (key + "____")[:n])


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
        self.en_forms = defaultdict(set)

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


def add_en_senses(obj, st, k):
    """English definitions from English Wiktionary (used only where WordNet has nothing)."""
    out = []
    for s in obj.get("senses") or []:
        if s.get("form_of") or s.get("alt_of"):
            continue
        gl = s.get("glosses") or []
        if not gl:
            continue
        sense = {"g": gl[-1][:300]}
        tags = [t for t in (s.get("tags") or []) if t not in JUNK_TAGS and t not in ("form-of", "alt-of")]
        if tags:
            sense["t"] = tags[:4]
        for ex in s.get("examples") or []:
            t = (ex.get("text") or "").strip()
            if 8 <= len(t) <= 200:
                sense["x"] = [t]
                break
        out.append(sense)
        if len(out) >= 8:
            break
    if out:
        e = st.en(k)
        lst = e.setdefault("_wk", [])
        if len(lst) < 4:
            lst.append({"p": obj.get("pos") or "", "s": out})
        e.setdefault("h", obj.get("word"))


def add_en_translations(obj, st):
    word = (obj.get("word") or "").strip()
    if not word or len(word) > 50:
        return 0
    n = 0
    k = en_key(word)
    if not k:
        return 0
    add_en_senses(obj, st, k)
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


# ---------------------------------------------------------------- German Wiktionary (de.wiktionary via kaikki)
# German definitions written in German, with examples, synonyms (=), opposites (≠), English equivalents per sense,
# derived words, idioms, German etymology, IPA; also many extra headwords and inflected forms.

DW_REF = re.compile(r"\[\d+\]|\[Quellen fehlen\]|''+|\{\{[^}]*\}\}")
DW_FORM_LEMMA = re.compile(r"\b(?:des|der|von)\s+(?:Verbs|Substantivs|Adjektivs|Pronomens|Numerales|Artikels|Adverbs|Partizips)\s+[„\"»]?([A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß-]*)")
DW_SKIP_POS = {"name"}
DW_ART = re.compile(r"^(der|die|das|des|dem|den|ein|eine|eines|einem|einen|einer)\s+", re.I)
DW_TAG = {"participle-2": ["participle", "past"], "participle-1": ["participle", "present"]}


def dw_clean(s, n):
    s = DW_REF.sub("", s or "")
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"\s+([,.;:!?])", r"\1", s)
    return s if len(s) <= n else s[:n - 1].rsplit(" ", 1)[0] + "…"


def sense_targets(idx):
    """'1' / '1, 2' / '1–3' / '1a' -> ['1', '2', ...]"""
    if not idx:
        return []
    idx = str(idx)
    out = []
    for a, b in re.findall(r"(\d+)\s*[–-]\s*(\d+)", idx):
        out += [str(i) for i in range(int(a), min(int(b), 30) + 1)]
    out += re.findall(r"\d+[a-z]?", idx)
    return list(dict.fromkeys(out))


def pron_tags(pronouns):
    p = set(x.lower() for x in pronouns or [])
    if "ich" in p: return ["first-person", "singular"]
    if "du" in p: return ["second-person", "singular"]
    if "er" in p or "es" in p: return ["third-person", "singular"]
    if "wir" in p: return ["first-person", "plural"]
    if "ihr" in p: return ["second-person", "plural"]
    if "sie" in p: return ["third-person", "plural"]
    return []


def load_dewikt(path, st, forms_index):
    n_ent = n_form = n_new = 0
    t0 = time.time()
    de = st.ns["de"]
    with openf(path) as f:
        for line in f:
            try:
                obj = json.loads(line)
            except Exception:
                continue
            if obj.get("lang_code") != "de":
                continue
            word = (obj.get("word") or "").strip()
            if not word or len(word) > 60 or word.startswith("-") and len(word) < 3:
                continue
            pos = obj.get("pos") or ""
            is_form = "Form" in (obj.get("pos_title") or "") or "form-of" in (obj.get("tags") or [])
            defs = []
            for i, s in enumerate(obj.get("senses") or []):
                fo = s.get("form_of") or []
                gl = [g for g in (s.get("glosses") or []) if g]
                if fo or is_form:
                    lw = [x.get("word") for x in fo if x.get("word")]
                    if not lw:
                        for g in gl:
                            lw += DW_FORM_LEMMA.findall(g)
                    for x in lw:
                        if x != word:
                            forms_index[fold(word)].add(x)
                    continue
                if not gl:
                    continue
                g = dw_clean("; ".join(gl), 320)
                if not g:
                    continue
                sense = {"g": g, "i": str(s.get("sense_index") or i + 1)}
                tags = (s.get("raw_tags") or []) + [t for t in (s.get("tags") or []) if t not in JUNK_TAGS]
                if tags:
                    sense["t"] = list(dict.fromkeys(tags))[:4]
                exs = []
                for ex in s.get("examples") or []:
                    t = dw_clean(ex.get("text"), 240)
                    if 12 <= len(t) <= 220 and t not in exs:
                        exs.append(t)
                    if len(exs) >= (2 if len(defs) < 5 else 1):
                        break
                if exs:
                    sense["x"] = exs
                defs.append(sense)
                if len(defs) >= 10:
                    break
            if is_form:
                n_form += 1
                continue
            # inflected forms -> search index (and tables where English Wiktionary has none)
            key = fold(word)
            card_has_forms = any(w.get("f") for c in de.get(key, {}).get("c", {}).values() for w in c.get("w", []))
            fl, seen = [], set()
            for fm in obj.get("forms") or []:
                form = (fm.get("form") or "").strip()
                form = DW_ART.sub("", form)
                if not form or len(form) > 60 or form in ("-", "—", "–"):
                    continue
                tags = [DW_TAG.get(t, t) for t in (fm.get("tags") or []) if t not in JUNK_TAGS] + pron_tags(fm.get("pronouns"))
                tags = [x for t in tags for x in (t if isinstance(t, list) else [t])]
                if fold(form) in ARTICLES or "article" in tags:
                    continue
                if form != word and "auxiliary" not in tags:
                    fk = fold(form)
                    if fk != key:
                        forms_index[fk].add(word)
                if not card_has_forms and pos != "name":
                    tk = " ".join(sorted(set(tags)))
                    if (form, tk) not in seen:
                        seen.add((form, tk))
                        fl.append([form, st.tagset(tk)])
            if not defs or pos in DW_SKIP_POS:
                continue
            idx = {s["i"]: s for s in defs}

            def attach(lst, field, cap, want_en=False):
                for x in obj.get(lst) or []:
                    if want_en and (x.get("lang_code") or x.get("code")) != "en":
                        continue
                    w = (x.get("word") or "").strip()
                    if not w or len(w) > 50:
                        continue
                    tg = sense_targets(x.get("sense_index")) or [defs[0]["i"]]
                    for t in tg:
                        s = idx.get(t) or idx.get(re.sub(r"[a-z]$", "", t))
                        if s is None:
                            continue
                        L = s.setdefault(field, [])
                        if w not in L and len(L) < cap:
                            L.append(w)
            attach("synonyms", "syn", 6)
            attach("antonyms", "ant", 4)
            attach("translations", "en", 4, want_en=True)
            for s in defs:
                s.pop("i", None)
            ent = {"p": pos, "s": defs}
            for t in obj.get("tags") or []:
                if t in GENDER:
                    ent["gen"] = ent.get("gen", "") + GENDER[t]
            for snd in obj.get("sounds") or []:
                if snd.get("ipa"):
                    ent["ipa"] = snd["ipa"]
                    break
            der = words_of(obj.get("derived"), 24)
            if der:
                ent["der"] = der
            rw = words_of(obj.get("expressions"), 8)
            if rw:
                ent["rw"] = rw
            ety = " ".join(obj.get("etymology_texts") or ([obj["etymology_text"]] if obj.get("etymology_text") else []))
            if ety:
                ent["ety"] = dw_clean(ety, 420)
            if fl:
                ent["f"] = fl[:300]
            if key not in de:
                n_new += 1
            card = st.de_card(key, word)
            card.setdefault("v", []).append(ent)
            n_ent += 1
            # English -> German links from the per-sense translations
            for s in defs:
                for w in s.get("en", [])[:2]:
                    ek = en_key(w)
                    if ek and len(ek) <= 50:
                        en = st.en(ek)
                        lst = en.setdefault("rg", [])
                        if len(lst) < 30 and not any(x[0] == word for x in lst):
                            lst.append([word, pos, ent.get("gen", "")])
                            en.setdefault("h", w)
    print(f"  de.wiktionary: {n_ent} German entries with definitions ({n_new} new headwords), "
          f"{n_form} form pages ({time.time()-t0:.0f}s)", flush=True)


# ---------------------------------------------------------------- Open English WordNet
# English definitions, examples, synonyms and derived words (like the classic WordNet dictionary view).

WN_POS = {"n": "noun", "v": "verb", "a": "adjective", "s": "adjective", "r": "adverb"}


def load_wordnet(path, st):
    import xml.etree.ElementTree as ET
    t0 = time.time()
    entries, sense_entry, synsets, members = {}, {}, {}, defaultdict(list)
    opener = gzip.open(path, "rb") if path.endswith(".gz") else open(path, "rb")
    with opener as fh:
        for ev, el in ET.iterparse(fh, events=("end",)):
            tag = el.tag.rsplit("}", 1)[-1]
            if tag == "LexicalEntry":
                lem = el.find("Lemma")
                if lem is None:
                    el.clear(); continue
                eid = el.get("id")
                pron = lem.find("Pronunciation")
                ent = {"w": lem.get("writtenForm") or "", "p": WN_POS.get(lem.get("partOfSpeech"), "other"),
                       "ipa": (pron.text or "").strip() if pron is not None else "",
                       "forms": [f.get("writtenForm") for f in el.findall("Form") if f.get("writtenForm")], "senses": []}
                for s in el.findall("Sense"):
                    sid, syn = s.get("id"), s.get("synset")
                    der = [r.get("target") for r in s.findall("SenseRelation") if r.get("relType") in ("derivation", "pertainym")]
                    ent["senses"].append((syn, der))
                    sense_entry[sid] = eid
                    members[syn].append(eid)
                entries[eid] = ent
                el.clear()
            elif tag == "Synset":
                d = el.find("Definition")
                exs = [re.sub(r'^["“]|["”]$', "", (x.text or "").strip()) for x in el.findall("Example")]
                synsets[el.get("id")] = ((d.text or "").strip() if d is not None else "", [x for x in exs if x][:2])
                el.clear()
    n = 0
    for eid, ent in entries.items():
        k = en_key(ent["w"])
        if not k or len(k) > 50:
            continue
        group = {"p": ent["p"], "s": []}
        if ent["ipa"]:
            group["ipa"] = ent["ipa"]
        der = defaultdict(list)
        for syn, ders in ent["senses"][:12]:
            d, exs = synsets.get(syn, ("", []))
            if not d:
                continue
            sense = {"g": d}
            if exs:
                sense["x"] = exs
            sy = []
            for m in members.get(syn, []):
                w = entries[m]["w"] if m in entries else ""
                if w and w != ent["w"] and w not in sy:
                    sy.append(w)
            if sy:
                sense["syn"] = sy[:8]
            group["s"].append(sense)
            for t in ders:
                te = entries.get(sense_entry.get(t))
                if te and te["w"] != ent["w"] and te["w"] not in der[te["p"]] and len(der[te["p"]]) < 8:
                    der[te["p"]].append(te["w"])
        if not group["s"]:
            continue
        if der:
            group["der"] = [[p, ws] for p, ws in der.items()]
        e = st.en(k)
        e.setdefault("wn", []).append(group)
        e.setdefault("h", ent["w"])
        n += 1
        for fm in ent["forms"]:
            fk = en_key(fm)
            if fk and fk != k:
                st.en_forms[fk].add(ent["w"])
    print(f"  wordnet: {n} entries, {len(synsets)} synsets ({time.time()-t0:.0f}s)", flush=True)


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
SUBS_SECONDS = 30 * 60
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
    for c in cards:
        for v in c.get("v", []):
            ens = [w for s in v["s"][:3] for w in s.get("en", [])[:2]]
            if ens:
                return ", ".join(dict.fromkeys(ens))[:70]
            return v["s"][0]["g"][:70]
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
    if not out:
        for grp in (e.get("wn") or e.get("wk") or [])[:1]:
            return grp["s"][0]["g"][:80]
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
        wk = e.pop("_wk", None)
        if wk and not e.get("wn"):
            e["wk"] = wk
        e["g"] = summary_en(e, st.ding_lines)
    # English rank = number of translations
    for k, e in st.ns["en"].items():
        e["r"] = (len(e.get("t", [])) * 3 + len(e.get("d", [])) + len(e.get("rg", []))
                  + sum(len(g["s"]) for g in e.get("wn", [])))
    # English inflected forms (from WordNet) -> lemma, skipping forms that are headwords themselves
    st.en_forms_out = {}
    for fk, ls in st.en_forms.items():
        if fk not in st.ns["en"]:
            st.en_forms_out[fk] = sorted(ls)[:4]


def dumps(o):
    return json.dumps(o, ensure_ascii=False, separators=(",", ":"))


def write(st, out, max_shard=900_000):
    os.makedirs(out, exist_ok=True)
    meta = {"version": time.strftime("%Y%m%d%H%M"), "built": time.strftime("%Y-%m-%d"), "shards": {}, "files": [], "stats": {}}
    total = 0
    for ns in ("de", "en"):
        groups = defaultdict(dict)  # pad4 -> {key: entry}
        for k, e in st.ns[ns].items():
            groups[pad(k)][k] = e
        fgroups = defaultdict(dict)
        for fk, ls in (st.forms if ns == "de" else st.en_forms_out).items():
            fgroups[pad(fk)][fk] = ls
        sizes = {}
        for p4 in set(groups) | set(fgroups):
            sizes[p4] = len(dumps(groups.get(p4, {}))) + len(dumps(fgroups.get(p4, {})))
        # a 2-letter shard unless it is too big, then 3 letters, then 4 letters
        shards = {}

        def split(prefix, members):
            if len(prefix) >= 4 or sum(sizes[p] for p in members) <= max_shard:
                shards[prefix] = members
                return
            sub = defaultdict(list)
            for p in members:
                sub[p[:len(prefix) + 1]].append(p)
            for q, ms in sub.items():
                split(q, ms)
        by2 = defaultdict(list)
        for p4 in sizes:
            by2[p4[:2]].append(p4)
        for p2, ms in by2.items():
            split(p2, ms)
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
    ap.add_argument("--dewikt", default="src/dewikt-de.jsonl", help="German entries from de.wiktionary (kaikki)")
    ap.add_argument("--wordnet", default="src/wordnet.xml.gz", help="Open English WordNet (GWA LMF XML)")
    a = ap.parse_args()
    st = Store()
    forms_index = defaultdict(set)
    if a.kaikki and os.path.exists(a.kaikki):
        print("Wiktionary…", flush=True)
        load_kaikki(a.kaikki, st, forms_index)
    if a.dewikt and os.path.exists(a.dewikt):
        print("German Wiktionary…", flush=True)
        load_dewikt(a.dewikt, st, forms_index)
    if a.wordnet and os.path.exists(a.wordnet):
        print("WordNet…", flush=True)
        load_wordnet(a.wordnet, st)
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
