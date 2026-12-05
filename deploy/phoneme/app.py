"""
gora-phoneme — self-hosted pronunciation scoring for Gora's language lessons.

POST /score  multipart: file=<audio, any ffmpeg format>, text=<intended text>,
             lang=en-us|en-gb|de|es|fr-fr|it|pt-br|pl|tr|nl (optional, espeak-ng voice; default en-us)
  → {
      "phonemes":  [{"p": "θ", "start": 0.12, "end": 0.18}, ...],   # what was actually said (free CTC decode)
      "heard":     "θ ɪ ŋ k",
      "expected":  "θ ɪ ŋ k",
      "words":     [{"word", "expected", "heard", "score", "phones": [{"p", "heard", "score", "start", "end", "op"}]}],
      "errors":    [{"word", "op": "sub|del|ins", "expected", "heard", "kind", "hint"}],
      "overall":   {"score", "accuracy", "phones", "errors"},
      "timing":    {"decodeMs", "inferMs", "alignMs", "audioSec"}
    }
POST /phonemes  multipart: file=<audio>  → {"phonemes", "heard", "timing"} (no target)
GET  /health

Model: facebook/wav2vec2-lv-60-espeak-cv-ft (CTC over espeak IPA phones, multilingual
CommonVoice fine-tune — it transcribes the sounds, not words, so accents show).
Expected phones: espeak-ng via `phonemizer`, split exactly as the model's labels were.
Scores are GOP-style: at the frames forced-aligned to an expected phone, the log
posterior of that phone vs the best competing phone.
"""
from __future__ import annotations

import math
import os
import subprocess
import tempfile
import threading
import time
from typing import Any

import numpy as np
import torch
import torchaudio.functional as AF
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from phonemizer.backend import EspeakBackend
from phonemizer.separator import Separator
from transformers import Wav2Vec2FeatureExtractor, Wav2Vec2ForCTC, Wav2Vec2PhonemeCTCTokenizer

MODEL_ID = os.environ.get("PHONEME_MODEL", "facebook/wav2vec2-lv-60-espeak-cv-ft")
THREADS = int(os.environ.get("PHONEME_THREADS", "8"))
MAX_SECONDS = float(os.environ.get("PHONEME_MAX_SECONDS", "30"))
SR = 16_000

torch.set_num_threads(THREADS)
torch.set_grad_enabled(False)

app = FastAPI(title="gora-phoneme")

_model: Wav2Vec2ForCTC | None = None
_features: Wav2Vec2FeatureExtractor | None = None
_vocab: dict[str, int] = {}
_inv: dict[int, str] = {}
_blank = 0
_lock = threading.Lock()
_backends: dict[str, EspeakBackend] = {}


def load() -> None:
    global _model, _features, _vocab, _inv, _blank
    if _model is not None:
        return
    _features = Wav2Vec2FeatureExtractor.from_pretrained(MODEL_ID)
    tok = Wav2Vec2PhonemeCTCTokenizer.from_pretrained(MODEL_ID)
    _vocab = dict(tok.get_vocab())
    _inv = {i: p for p, i in _vocab.items()}
    _blank = tok.pad_token_id
    model = Wav2Vec2ForCTC.from_pretrained(MODEL_ID)
    model.eval()
    _model = model


SPECIAL = {"<pad>", "<s>", "</s>", "<unk>", "|", " "}


def backend(lang: str) -> EspeakBackend:
    if lang not in _backends:
        _backends[lang] = EspeakBackend(lang, with_stress=False, preserve_punctuation=False, language_switch="remove-flags")
    return _backends[lang]


def decode_audio(data: bytes) -> np.ndarray:
    with tempfile.NamedTemporaryFile(suffix=".bin") as f:
        f.write(data)
        f.flush()
        out = subprocess.run(
            ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-i", f.name, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
            capture_output=True, timeout=60,
        )
    if out.returncode != 0 or not out.stdout:
        raise HTTPException(400, f"cannot decode audio: {out.stderr.decode(errors='ignore')[:200]}")
    wav = np.frombuffer(out.stdout, dtype=np.float32)
    if len(wav) / SR > MAX_SECONDS:
        raise HTTPException(413, f"audio longer than {MAX_SECONDS:.0f}s")
    return wav


def logits_of(wav: np.ndarray) -> torch.Tensor:
    assert _model is not None and _features is not None
    inputs = _features(wav, sampling_rate=SR, return_tensors="pt")
    with _lock:
        logits = _model(inputs.input_values).logits[0]
    return torch.log_softmax(logits.float(), dim=-1)  # (T, V)


def frame_sec(n_frames: int, n_samples: int) -> float:
    return (n_samples / SR) / max(1, n_frames)


def greedy(logp: torch.Tensor, fs: float) -> list[dict[str, Any]]:
    """Free decoding: what was actually pronounced, with timings."""
    ids = logp.argmax(-1).tolist()
    out: list[dict[str, Any]] = []
    prev = -1
    for t, i in enumerate(ids):
        if i != prev and i != _blank:
            p = _inv.get(i, "")
            if p and p not in SPECIAL:
                out.append({"p": p, "start": round(t * fs, 3), "end": round((t + 1) * fs, 3), "_t": t})
        elif i == prev and out and i != _blank:
            out[-1]["end"] = round((t + 1) * fs, 3)
        prev = i
    for o in out:
        o.pop("_t", None)
    return out


def to_tokens(phones: str) -> list[str]:
    """Split an espeak phone string into model tokens (longest match for unknown clusters)."""
    toks: list[str] = []
    for ph in phones.split():
        if ph in _vocab:
            toks.append(ph)
            continue
        i = 0
        while i < len(ph):
            for j in range(len(ph), i, -1):
                if ph[i:j] in _vocab:
                    toks.append(ph[i:j])
                    i = j
                    break
            else:
                i += 1  # drop symbols the model never emits (stress, ties)
    return [t for t in toks if t not in SPECIAL]


PUNCT = ".,!?;:\"'()[]«»—-…"


def expected_words(text: str, lang: str) -> list[dict[str, Any]]:
    """Expected phones per word. The sentence is phonemized as a whole, so weak
    forms come out as in connected speech («a» ɐ, «to» tə); per word only when
    espeak's word count does not match."""
    words = [w for w in text.replace("\n", " ").split() if any(c.isalpha() for c in w)]
    if not words:
        return []
    clean = [w.strip(PUNCT) for w in words]
    whole = backend(lang).phonemize([" ".join(clean)], separator=Separator(phone=" ", word="|", syllable=""), strip=True)[0]
    parts = [p.strip() for p in whole.split("|") if p.strip()]
    if len(parts) != len(words):
        parts = backend(lang).phonemize(clean, separator=Separator(phone=" ", word="", syllable=""), strip=True)
    return [{"word": w, "tokens": to_tokens(p)} for w, p in zip(words, parts)]


# espeak-ng voices a lesson may score in (every phone they produce is in the model's vocabulary).
LANGS = {"en-us", "en-gb", "de", "es", "fr-fr", "it", "pt-br", "pl", "tr", "nl"}

# Variants the recogniser and espeak spell differently for the same sound.
_EQUIV = [{"ə", "ɐ"}, {"ɡ", "g"}, {"ɹ", "r"}, {"ɚ", "ɜː", "ɝ"}, {"ɾ", "t"}, {"ɾ", "d"}, {"ɔː", "ɑː"}, {"ɔːɹ", "ɔː"}, {"ɑːɹ", "ɑː"}]

# Function words are said in weak forms in connected speech («to» tə, «for» fɚ, «and» ən):
# a reduced vowel or a dropped final consonant there is native, not an error.
FUNCTION_WORDS = {
    "a", "an", "the", "to", "for", "of", "and", "or", "but", "at", "from", "as", "than", "that", "can", "could",
    "was", "were", "have", "has", "had", "do", "does", "you", "your", "them", "her", "him", "his", "some", "are",
    "am", "is", "be", "been", "would", "should", "will", "just", "there", "we", "he", "she", "me", "us", "our",
}
REDUCED = {"ə", "ɐ", "ɪ", "ɚ", "ɜː", "ʊ", "i"}


def native_variant(word: str, exp: str, heard: str | None, is_final: bool, next_first: str | None) -> bool:
    """Connected-speech variants a native speaker produces: not pronunciation errors."""
    w = word.strip(PUNCT).lower()
    if w in FUNCTION_WORDS:
        if heard is None and (is_vowel(exp) or is_final):
            return True
        if heard is not None and is_vowel(exp) and base(heard) in {base(r) for r in REDUCED}:
            return True
    # «went to», «and then»: a final t/d before another consonant is elided.
    if heard is None and is_final and exp in ("t", "d") and next_first is not None and not is_vowel(next_first):
        return True
    return False


def same(a: str | None, b: str | None) -> bool:
    if a is None or b is None:
        return False
    return a == b or any(a in c and b in c for c in _EQUIV)


# ── phone knowledge for readable errors ──────────────────────────────────

VOICED_PAIR = {"b": "p", "d": "t", "ɡ": "k", "g": "k", "v": "f", "z": "s", "ð": "θ", "ʒ": "ʃ", "dʒ": "tʃ"}
LONG = {"iː": "ɪ", "uː": "ʊ", "ɑː": "ɑ", "ɔː": "ɔ", "ɜː": "ɜ"}


def kind_of(exp: str | None, heard_raw: str | None, word_final: bool) -> tuple[str, str]:
    heard = base(heard_raw) if heard_raw else heard_raw
    if exp and heard:
        if exp == "ɪ" and heard in ("i", "iː"):
            return "ih", "краткий /ɪ/ звучит как русское «и» — рот расслабленнее, звук короче и «между и и э»"
        if exp == "ʊ" and heard in ("u", "uː"):
            return "uh", "краткий /ʊ/ звучит как русское «у» — губы почти не вытянуты, звук короткий"
        if exp == "θ" and heard in ("s", "f", "t"):
            return "th", f"«th» в {{w}} звучит как /{heard}/ — кончик языка между зубами, выдох без голоса"
        if exp == "ð" and heard in ("d", "z", "v", "s", "θ"):
            return "th", f"звонкое «th» /ð/ звучит как /{heard}/ — язык между зубами, с голосом"
        if exp == "v" and heard == "w":
            return "v-w", "/v/ звучит как /w/ — верхние зубы касаются нижней губы"
        if exp == "w" and heard == "v":
            return "w-v", "/w/ звучит как /v/ — губы трубочкой, зубы не касаются губы"
        if exp == "æ" and heard in ("e", "ɛ", "a"):
            return "ae", f"/æ/ звучит как /{heard}/ — рот шире, челюсть ниже"
        if word_final and VOICED_PAIR.get(exp) == heard:
            return "devoicing", f"оглушение в конце слова: /{exp}/ → /{heard}/ — держите голос до конца"
        if LONG.get(exp) == heard or LONG.get(heard) == exp:
            return "length", f"долгота гласного: /{exp}/ → /{heard}/"
        if heard_raw != heard and heard == exp:
            return "soft", f"мягкий /{heard_raw}/ вместо /{exp}/ — в английском согласные перед i не смягчаются"
        if base(exp) == heard:
            return "length", f"долгота гласного: /{exp}/ → /{heard}/"
        if exp in ("ɹ", "r") and heard in ("r", "ɾ", "ɹ", "rʲ"):
            return "r", f"/ɹ/ звучит как /{heard}/ — английский r без вибрации, язык не касается нёба"
        if exp == "h" and heard == "x":
            return "h", "/h/ звучит как русское «х» — просто выдох, без трения"
        if exp == "ŋ" and heard in ("n", "ŋɡ", "ɡ", "k", "m"):
            return "ng", f"/ŋ/ звучит как /{heard}/ — задняя часть языка к нёбу, без «г» в конце"
        return "sub", f"/{exp}/ звучит как /{heard_raw}/"
    if exp and not heard:
        return "del", f"пропущен звук /{exp}/"
    return "ins", f"лишний звук /{heard_raw}/"


# ── alignment & scoring ──────────────────────────────────────────────────

VOWELS = set("aeiouyæɑɐɒɔəɘɚɛɜɝɞɤɨɪɯɵʉʊʌʏøœɶ")


def base(p: str) -> str:
    return p.replace("ʲ", "").replace("ː", "").replace("ˑ", "")


def is_vowel(p: str) -> bool:
    return any(c in VOWELS for c in p)


def sub_cost(a: str, b: str) -> float:
    """Phonetic substitution cost: same sound 0, same base (length / softness) 0.3,
    vowel↔vowel or consonant↔consonant 0.6, vowel↔consonant 1.8 (never cheaper than skipping)."""
    if same(a, b):
        return 0.0
    if base(a) == base(b) or same(base(a), base(b)):
        return 0.3
    return 0.6 if is_vowel(a) == is_vowel(b) else 1.8


def edit_align(exp: list[str], heard: list[str]) -> list[tuple[int | None, int | None]]:
    """Weighted Levenshtein alignment: pairs (expected index | None, heard index | None)."""
    n, m = len(exp), len(heard)
    d = np.zeros((n + 1, m + 1), dtype=np.float64)
    d[:, 0] = np.arange(n + 1)
    d[0, :] = np.arange(m + 1)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            d[i, j] = min(d[i - 1, j] + 1, d[i, j - 1] + 1, d[i - 1, j - 1] + sub_cost(exp[i - 1], heard[j - 1]))
    i, j, path = n, m, []
    while i > 0 or j > 0:
        if i > 0 and j > 0 and abs(d[i, j] - (d[i - 1, j - 1] + sub_cost(exp[i - 1], heard[j - 1]))) < 1e-9:
            path.append((i - 1, j - 1)); i -= 1; j -= 1
        elif i > 0 and abs(d[i, j] - (d[i - 1, j] + 1)) < 1e-9:
            path.append((i - 1, None)); i -= 1
        else:
            path.append((None, j - 1)); j -= 1
    return path[::-1]


def gop_scores(logp: torch.Tensor, targets: list[int]) -> list[dict[str, Any]] | None:
    """Forced-align the expected tokens; per token: frames, GOP and a 0–100 score."""
    if not targets or logp.shape[0] < len(targets):
        return None
    try:
        tgt = torch.tensor([targets], dtype=torch.int32)
        ali, _ = AF.forced_align(logp.unsqueeze(0), tgt, blank=_blank)
        spans = AF.merge_tokens(ali[0], torch.zeros_like(ali[0], dtype=torch.float))
    except Exception:
        return None
    if len(spans) != len(targets):
        return None
    masked = logp.clone()
    masked[:, _blank] = -1e9
    out = []
    for k, sp in enumerate(spans):
        frames = logp[sp.start:sp.end]
        own = frames[:, targets[k]]
        comp = masked[sp.start:sp.end].clone()
        comp[:, targets[k]] = -1e9
        best_other = comp.max(-1)
        gop = float((own - best_other.values).mean())  # >0: the expected phone wins
        rival = _inv.get(int(best_other.indices[int((own - best_other.values).argmin())]), "")
        score = 100.0 / (1.0 + math.exp(-1.2 * gop))  # logistic: gop 0 → 50, +2 → 92, −2 → 8
        out.append({"start": sp.start, "end": sp.end, "gop": round(gop, 2), "score": round(score), "rival": rival})
    return out


@app.on_event("startup")
def _startup() -> None:
    load()
    # warm-up: one second of silence through the model and espeak
    logits_of(np.zeros(SR, dtype=np.float32))
    expected_words("warm up", "en-us")


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": _model is not None, "model": MODEL_ID, "threads": THREADS}


@app.post("/phonemes")
async def phonemes(file: UploadFile = File(...)) -> dict[str, Any]:
    t0 = time.perf_counter()
    wav = decode_audio(await file.read())
    t1 = time.perf_counter()
    logp = logits_of(wav)
    t2 = time.perf_counter()
    heard = greedy(logp, frame_sec(logp.shape[0], len(wav)))
    return {
        "phonemes": heard,
        "heard": " ".join(h["p"] for h in heard),
        "timing": {"decodeMs": round((t1 - t0) * 1000), "inferMs": round((t2 - t1) * 1000), "audioSec": round(len(wav) / SR, 2)},
    }


@app.post("/score")
async def score(file: UploadFile = File(...), text: str = Form(...), lang: str = Form("en-us")) -> dict[str, Any]:
    if lang not in LANGS:
        lang = "en-us"
    t0 = time.perf_counter()
    wav = decode_audio(await file.read())
    t1 = time.perf_counter()
    logp = logits_of(wav)
    t2 = time.perf_counter()
    fs = frame_sec(logp.shape[0], len(wav))
    heard = greedy(logp, fs)
    words = expected_words(text[:500], lang)
    flat: list[tuple[int, str]] = [(wi, tok) for wi, w in enumerate(words) for tok in w["tokens"]]
    exp_tokens = [t for _, t in flat]
    gops = gop_scores(logp, [_vocab[t] for t in exp_tokens]) if exp_tokens else None
    path = edit_align(exp_tokens, [h["p"] for h in heard])
    t3 = time.perf_counter()

    # per expected phone: what was heard there (or nothing), its GOP score
    word_out = [{"word": w["word"], "expected": " ".join(w["tokens"]), "phones": [], "_heard": []} for w in words]
    errors: list[dict[str, Any]] = []
    last_word = 0
    last_exp_index: int | None = None
    for ei, hi in path:
        h = heard[hi]["p"] if hi is not None else None
        if ei is None:
            word_out[last_word]["_heard"].append(h) if word_out else None
            prev_exp = flat[path_prev_exp][1] if (path_prev_exp := last_exp_index) is not None else None
            if h in ("ɹ", "r") and prev_exp is not None and ("ɚ" in prev_exp or "ɹ" in prev_exp or prev_exp in ("ɜː", "ɝ")):
                continue  # r-colouring heard as a separate /ɹ/
            if word_out:
                kind, hint = kind_of(None, h, False)
                errors.append({"word": word_out[last_word]["word"], "op": "ins", "expected": None, "heard": h, "kind": kind, "hint": hint})
            continue
        wi, exp = flat[ei]
        last_word = wi
        last_exp_index = ei
        g = gops[ei] if gops else None
        is_final = ei == len(flat) - 1 or flat[ei + 1][0] != wi
        next_first = flat[ei + 1][1] if is_final and ei + 1 < len(flat) else None
        op = "ok" if same(h, exp) else ("del" if h is None else "sub")
        # Weak forms and elisions are English connected speech; other languages score phone by phone.
        variant = op != "ok" and lang.startswith("en") and native_variant(words[wi]["word"], exp, h, is_final, next_first)
        if variant:
            op = "ok"
        # The free decode can agree while the posterior is weak, or disagree on a near-tie: GOP decides "ok".
        phone_score = g["score"] if g else (100 if op == "ok" else 0)
        if op == "sub" and g and g["gop"] > 1.0:
            op, phone_score = "ok", g["score"]
        if op == "del":
            phone_score = min(phone_score, 15)
        elif variant:
            phone_score = max(phone_score, 80)  # elided / weak form
        if h is not None:
            word_out[wi]["_heard"].append(h)
        start = round(g["start"] * fs, 3) if g else (heard[hi]["start"] if hi is not None else None)
        end = round(g["end"] * fs, 3) if g else (heard[hi]["end"] if hi is not None else None)
        word_out[wi]["phones"].append({"p": exp, "heard": h, "score": phone_score, "op": op, "start": start, "end": end})
        if op != "ok":
            kind, hint = kind_of(exp, h, is_final)
            errors.append({"word": words[wi]["word"], "op": op, "expected": exp, "heard": h, "kind": kind, "hint": hint.replace("{w}", f"«{words[wi]['word']}»")})

    for w in word_out:
        ps = [p["score"] for p in w["phones"]]
        w["score"] = round(sum(ps) / len(ps)) if ps else 0
        w["heard"] = " ".join(x for x in w.pop("_heard") if x)
    n = len(exp_tokens)
    wrong = sum(1 for e in errors if e["op"] != "ins")
    overall = {
        "score": round(sum(w["score"] * len(w["phones"]) for w in word_out) / max(1, n)) if n else None,
        "accuracy": round(max(0.0, 1 - len(errors) / max(1, n)), 3) if n else None,
        "phones": n,
        "errors": len(errors),
        "wrong": wrong,
    }
    return {
        "phonemes": heard,
        "heard": " ".join(h["p"] for h in heard),
        "expected": " ".join(exp_tokens),
        "words": word_out,
        "errors": errors,
        "overall": overall,
        "lang": lang,
        "timing": {"decodeMs": round((t1 - t0) * 1000), "inferMs": round((t2 - t1) * 1000), "alignMs": round((t3 - t2) * 1000), "audioSec": round(len(wav) / SR, 2)},
    }
