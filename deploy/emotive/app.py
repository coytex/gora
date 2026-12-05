"""
gora-emotive: expressive Russian TTS sidecar (Chatterbox Multilingual, CPU).

POST /synthesize  {text, emotion?, gender?, voice_id?, language?}
  -> streaming raw PCM16 LE mono @ 24000 Hz (audio/L16). The first segment is kept short
     so first audio arrives fast. One synthesis at a time (lock); CPU threads capped.
     gender -> built-in male/female clone; voice_id "custom-<id>" -> user clone /clones/<id>.wav.
     Speaker conditioning is cached per voice so later requests don't re-encode the reference.

POST /clone/prepare {id, audio_b64}
  -> validate + normalise (mono 24 kHz) + trim silence a user reference; write /clones/<id>.wav.
     {ok, durationSec, gender, pitchHz} or {ok:false, reason} (too short / clipped / noisy).
POST /clone/delete  {id} -> remove /clones/<id>.wav and evict its cached conditioning.
GET  /health
"""
import os, re, io, base64, threading, time, logging, tempfile
import torch, torchaudio as ta
import torchaudio.functional as AF
from fastapi import FastAPI
from fastapi.responses import StreamingResponse, JSONResponse
from pydantic import BaseModel

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("emotive")
THREADS = int(os.environ.get("EMOTIVE_THREADS", "16"))
torch.set_num_threads(THREADS)
SR = 24000
REF_SECONDS = 3.0
CLONES_DIR = "/clones"
BUILTIN_REFS = {"male": "/models/refs/male.wav", "female": "/models/refs/female.wav"}
MAX_CONDS_CACHE = 14

EMOTIONS = {
    "neutral": (0.5, 0.5), "warm": (0.55, 0.45), "happy": (0.75, 0.35), "excited": (0.85, 0.3),
    "sad": (0.3, 0.55), "calm": (0.4, 0.5), "whisper": (0.3, 0.5), "surprised": (0.85, 0.4),
    "serious": (0.45, 0.55), "tender": (0.5, 0.45),
}

from chatterbox.mtl_tts import ChatterboxMultilingualTTS

_model = None
_builtin = {}
_lock = threading.Lock()
_conds = {}            # cache key -> prepared Conditionals
_conds_order = []      # LRU

def _trim_ref(path, out, seconds):
    wav, sr = ta.load(path)
    n = int(seconds * sr)
    ta.save(out, wav[:, :n], sr)
    return out

def _load():
    global _model, _builtin
    _model = ChatterboxMultilingualTTS.from_pretrained(device="cpu")
    os.makedirs(CLONES_DIR, exist_ok=True)
    for g, p in BUILTIN_REFS.items():
        if os.path.exists(p):
            _builtin[g] = _trim_ref(p, f"/tmp/ref_{g}.wav", REF_SECONDS)
    try:
        _use_conds("builtin:female", _builtin.get("female"))
        _model.generate("Привет.", language_id="ru", exaggeration=0.5, cfg_weight=0.5)
    except Exception as e:
        log.warning("warmup failed: %s", e)
    log.info("loaded sr=%s threads=%s builtins=%s", _model.sr, torch.get_num_threads(), list(_builtin))

def _use_conds(key, ref_path):
    """Set _model.conds to the cached conditioning for `key`, preparing (and caching) it once."""
    if key in _conds:
        _model.conds = _conds[key]
        return
    if not ref_path or not os.path.exists(ref_path):
        raise FileNotFoundError(ref_path or "no reference")
    _model.prepare_conditionals(ref_path, exaggeration=0.5)
    _conds[key] = _model.conds
    _conds_order.append(key)
    while len(_conds_order) > MAX_CONDS_CACHE:
        old = _conds_order.pop(0)
        if old != key:
            _conds.pop(old, None)

app = FastAPI()

@app.on_event("startup")
def startup():
    _load()

@app.get("/health")
def health():
    return {"ok": _model is not None, "model": "chatterbox-multilingual", "threads": THREADS,
            "builtins": list(_builtin), "condsCached": len(_conds)}

class Req(BaseModel):
    text: str
    emotion: str | None = "neutral"
    gender: str | None = "female"
    voice_id: str | None = None
    language: str | None = "ru"

def _segments(text: str):
    text = (text or "").strip()
    sents = [s.strip() for s in re.split(r"(?<=[.!?…])\s+", text) if s.strip()]
    if not sents:
        return []
    first = sents[0]
    if len(first.split()) > 12:
        m = re.search(r"^(.{20,}?[,—–:])\s+(.+)$", first)
        if m:
            sents = [m.group(1).strip(), m.group(2).strip()] + sents[1:]
    return sents

def _pcm(wav) -> bytes:
    x = wav.squeeze().detach().clamp(-1, 1)
    return (x * 32767.0).to(torch.int16).numpy().tobytes()

def _resolve(req: Req):
    """(cache key, reference path) for this request's voice."""
    if req.voice_id and req.voice_id.startswith("clone-"):
        bare = req.voice_id[len("clone-"):]
        p = os.path.join(CLONES_DIR, f"{bare}.wav")
        return (f"clone:{bare}:{int(os.path.getmtime(p))}", p) if os.path.exists(p) else (None, None)
    g = (req.gender or "female").lower()
    g = g if g in _builtin else "female"
    return (f"builtin:{g}", _builtin.get(g))

@app.post("/synthesize")
def synthesize(req: Req):
    if _model is None:
        return JSONResponse({"error": "model not loaded"}, status_code=503)
    key, ref = _resolve(req)
    if not ref:
        return JSONResponse({"error": "voice not found"}, status_code=404)
    ex, cfg = EMOTIONS.get((req.emotion or "neutral").lower(), EMOTIONS["neutral"])
    segs = _segments(req.text)
    if not segs:
        return JSONResponse({"error": "empty text"}, status_code=400)

    def gen():
        with _lock:
            _use_conds(key, ref)
            for i, seg in enumerate(segs):
                t0 = time.time()
                wav = _model.generate(seg, language_id=(req.language or "ru"),
                                      exaggeration=ex, cfg_weight=cfg)  # conds cached -> no re-encode
                log.info("seg%d gen=%.2fs chars=%d voice=%s", i, time.time() - t0, len(seg), key)
                yield _pcm(wav)
    return StreamingResponse(gen(), media_type="audio/L16;rate=24000;channels=1",
                             headers={"X-Emotive-Voice": key})

# ---- voice cloning ----

class PrepareReq(BaseModel):
    id: str            # bare id (no "clone-" prefix)
    audio_b64: str
    persist: bool = True   # False = validate only (check without saving)

def _estimate_pitch_gender(wav1d, sr):
    try:
        f0 = AF.detect_pitch_frequency(wav1d.unsqueeze(0), sr, freq_low=65, freq_high=300)
        vals = f0[(f0 > 65) & (f0 < 300)]
        med = float(vals.median()) if vals.numel() else 0.0
    except Exception:
        med = 0.0
    gender = "male" if (med and med < 165) else "female"
    return gender, round(med)

def _trim_silence(x, sr, thresh_ratio=3.0):
    """Energy-gate trim: keep from the first to the last 20 ms frame above (noise floor * ratio)."""
    fr = max(1, int(0.02 * sr))
    n = x.shape[-1]
    frames = x[: (n // fr) * fr].reshape(-1, fr)
    rms = frames.pow(2).mean(dim=1).sqrt()
    if rms.numel() == 0:
        return x, 0.0, 0.0
    floor = float(rms.quantile(0.1)) + 1e-6
    speech = float(rms.quantile(0.9))
    gate = floor * thresh_ratio
    voiced = (rms > gate).nonzero().flatten()
    if voiced.numel() == 0:
        return x, floor, speech
    lo = int(voiced[0].item()) * fr
    hi = min(n, (int(voiced[-1].item()) + 1) * fr)
    return x[lo:hi], floor, speech

@app.post("/clone/prepare")
def clone_prepare(req: PrepareReq):
    """Validate + normalise a reference. quality.issues ⊂ {too_short,too_long,noisy,clipped,silence};
    ok == no issues. Writes /clones/<id>.wav only when persist and ok."""
    if _model is None:
        return JSONResponse({"error": "model not loaded"}, status_code=503)
    try:
        raw = base64.b64decode(req.audio_b64)
    except Exception:
        return {"ok": False, "durationSec": 0.0, "quality": {"ok": False, "snrDb": 0, "issues": ["silence"]}}
    with tempfile.NamedTemporaryFile(suffix=".bin", delete=False) as f:
        f.write(raw); tmp = f.name
    try:
        try:
            wav, sr = ta.load(tmp)
        except Exception:
            return {"ok": False, "durationSec": 0.0, "quality": {"ok": False, "snrDb": 0, "issues": ["silence"]}}
        if wav.shape[0] > 1:
            wav = wav.mean(dim=0, keepdim=True)
        if sr != SR:
            wav = AF.resample(wav, sr, SR); sr = SR
        x = wav.squeeze(0)
        clip_frac = float((x.abs() > 0.98).float().mean()) if x.numel() else 1.0
        x_t, floor, speech = _trim_silence(x, sr)
        dur = x_t.shape[-1] / sr
        snr_db = 20.0 * torch.log10(torch.tensor(speech / (floor + 1e-6))).item() if floor > 0 else 0.0
        issues = []
        if dur < 1.0:
            issues.append("silence")
        if dur < 8:
            issues.append("too_short")
        if dur > 40:
            issues.append("too_long")
        if clip_frac > 0.02:
            issues.append("clipped")
        if snr_db < 8:
            issues.append("noisy")
        ok = len(issues) == 0
        gender, pitch = _estimate_pitch_gender(x_t, sr) if ok else ("female", 0)
        quality = {"ok": ok, "snrDb": round(snr_db), "issues": issues}
        if ok and req.persist:
            if dur > 30:
                x_t = x_t[: int(30 * sr)]; dur = 30.0
            os.makedirs(CLONES_DIR, exist_ok=True)
            ta.save(os.path.join(CLONES_DIR, f"{req.id}.wav"), x_t.unsqueeze(0), sr)
            log.info("clone saved %s dur=%.1fs gender=%s pitch=%s snr=%.0fdB", req.id, dur, gender, pitch, snr_db)
        return {"ok": ok, "durationSec": round(dur, 2), "gender": gender, "pitchHz": pitch, "quality": quality}
    finally:
        try: os.unlink(tmp)
        except Exception: pass

class DeleteReq(BaseModel):
    id: str  # bare id

@app.post("/clone/delete")
def clone_delete(req: DeleteReq):
    p = os.path.join(CLONES_DIR, f"{req.id}.wav")
    removed = False
    try:
        if os.path.exists(p): os.unlink(p); removed = True
    except Exception as e:
        return {"ok": False, "reason": str(e)}
    for k in [k for k in _conds_order if k.startswith(f"custom:{req.id}:")]:
        _conds.pop(k, None)
        try: _conds_order.remove(k)
        except ValueError: pass
    return {"ok": True, "removed": removed}
