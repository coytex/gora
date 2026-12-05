"""
gora-omnivoice: expressive multilingual TTS sidecar (OmniVoice / k2-fsa, CPU).

Replaces the Chatterbox «gora-emotive» sidecar. Same HTTP contract so the gora-server
engine (synthesizeEmotive) needs only a URL change.

POST /synthesize  {text, emotion?, gender?, voice_id?, language?, num_step?}
  -> streaming raw PCM16 LE mono @ 24000 Hz (audio/L16). OmniVoice has no intra-utterance
     streaming, so the gora-server engine calls this once per sentence and streams across
     sentences; num_step is adaptive there (8 for the first sentence, up to 16 later).
     Built-in male/female and user clones both use a CACHED VoiceClonePrompt (reference
     encoded once, reused) so the voice is consistent and later calls skip the encode.
     emotion "whisper" -> instruct "whisper"; other emotions have no OmniVoice control and
     are ignored (expression otherwise comes through word choice + non-verbal [tags] in text).
     One synthesis at a time (lock); CPU threads capped.

POST /clone/prepare {id, audio_b64, persist?}
  -> validate + normalise (mono 24 kHz) + trim silence; write /clones/<id>.wav and the
     encoded /clones/<id>.pt prompt. {ok, durationSec, gender, pitchHz, quality}.
POST /clone/delete  {id} -> remove /clones/<id>.{wav,pt} and evict the cached prompt.
GET  /health
"""
import os, re, base64, threading, time, logging, tempfile, subprocess
import torch
import torchaudio.functional as AF
import soundfile as sf
from fastapi import FastAPI
from fastapi.responses import StreamingResponse, JSONResponse
from pydantic import BaseModel

# torchaudio 2.x dropped its built-in load/save backends (needs TorchCodec), so do audio I/O with
# soundfile and fall back to ffmpeg for container formats libsndfile can't read (m4a/aac/webm).
def _load_audio(path):
    try:
        data, sr = sf.read(path, dtype="float32", always_2d=True)  # (frames, channels)
    except Exception:
        wavtmp = path + ".conv.wav"
        subprocess.run(["ffmpeg", "-nostdin", "-y", "-i", path, "-ac", "1", "-ar", "24000", wavtmp],
                       check=True, capture_output=True)
        data, sr = sf.read(wavtmp, dtype="float32", always_2d=True)
        try: os.unlink(wavtmp)
        except Exception: pass
    t = torch.from_numpy(data).T  # (channels, frames)
    return t, sr

def _save_wav(path, wav1xn, sr):
    x = wav1xn.squeeze(0) if wav1xn.dim() > 1 else wav1xn
    sf.write(path, x.detach().cpu().numpy(), sr, subtype="PCM_16")

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("omnivoice")
THREADS = int(os.environ.get("OMNIVOICE_THREADS", "16"))
torch.set_num_threads(THREADS)
SR = 24000
CLONES_DIR = "/clones"
BUILTIN_REFS = {"male": "/models/refs/male.wav", "female": "/models/refs/female.wav"}
MODEL_ID = os.environ.get("OMNIVOICE_MODEL", "k2-fsa/OmniVoice")
DEFAULT_STEP = int(os.environ.get("OMNIVOICE_NUM_STEP", "16"))
MAX_PROMPT_CACHE = 14
# OmniVoice instruct accepts a FIXED vocab (accents, age, gender, pitch, whisper) — NO happy/sad/angry.
WHISPER_EMOTIONS = {"whisper"}

from omnivoice import OmniVoice, VoiceClonePrompt

_model = None
_lock = threading.Lock()
_prompts = {}       # cache key -> VoiceClonePrompt
_prompts_order = []  # LRU

def _load():
    global _model
    log.info("loading OmniVoice %s on CPU, threads=%s", MODEL_ID, THREADS)
    _model = OmniVoice.from_pretrained(MODEL_ID, device_map="cpu", dtype=torch.float32)
    os.makedirs(CLONES_DIR, exist_ok=True)
    # Built-in voices use fast voice-DESIGN (instruct), not a reference prompt — reference
    # conditioning is ~4x slower on CPU (RTF ~4 vs ~1). Prompts are built lazily, for user clones only.
    try:
        _gen("Привет.", "female", "ru", 8)
    except Exception as e:
        log.warning("warmup failed: %s", e)
    log.info("loaded threads=%s", torch.get_num_threads())

def _cache_prompt(key, prompt):
    _prompts[key] = prompt
    _prompts_order.append(key)
    while len(_prompts_order) > MAX_PROMPT_CACHE:
        old = _prompts_order.pop(0)
        if old != key and not old.startswith("builtin:"):
            _prompts.pop(old, None)

def _clone_prompt(bare):
    wav = os.path.join(CLONES_DIR, f"{bare}.wav")
    pt = os.path.join(CLONES_DIR, f"{bare}.pt")
    if not os.path.exists(wav):
        return None
    key = f"clone:{bare}:{int(os.path.getmtime(wav))}"
    if key in _prompts:
        return key
    if os.path.exists(pt) and os.path.getmtime(pt) >= os.path.getmtime(wav):
        _cache_prompt(key, VoiceClonePrompt.load(pt))
        return key
    # Migrate / build: encode the stored reference once and persist it.
    prompt = _model.create_voice_clone_prompt(ref_audio=wav)
    try:
        prompt.save(pt)
    except Exception:
        pass
    _cache_prompt(key, prompt)
    return key

def _instruct(emotion):
    e = (emotion or "").lower().strip()
    return "whisper" if e in WHISPER_EMOTIONS else None

def _gen(text, instruct, language, num_step, prompt=None, seed=None):
    """Generate one chunk. Built-in voices pass `instruct` (fast voice-design, no reference).
    Clones pass a cached `prompt`; if the model rejects instruct+prompt together, retry prompt-only.
    A `seed` pins the torch RNG so a named voice-design sounds like the same speaker every call."""
    if seed is not None:
        torch.manual_seed(int(seed))
    kw = dict(text=text, num_step=int(num_step))
    if language:
        kw["language"] = language
    if prompt is not None:
        kw["voice_clone_prompt"] = prompt
    if instruct:
        try:
            return _model.generate(instruct=instruct, **kw)[0]
        except Exception as e:
            if prompt is not None:
                log.warning("instruct+prompt rejected (%s); retrying prompt-only", str(e)[:120])
                return _model.generate(**kw)[0]
            raise
    return _model.generate(**kw)[0]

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
    x = torch.as_tensor(wav).squeeze().detach().clamp(-1, 1)
    return (x * 32767.0).to(torch.int16).numpy().tobytes()

app = FastAPI()

@app.on_event("startup")
def startup():
    _load()

@app.get("/health")
def health():
    return {"ok": _model is not None, "model": "omnivoice", "threads": THREADS,
            "clonesCached": len(_prompts), "defaultStep": DEFAULT_STEP}

class Req(BaseModel):
    text: str
    emotion: str | None = "neutral"
    gender: str | None = "female"
    voice_id: str | None = None
    language: str | None = "ru"
    num_step: int | None = None
    # Full voice-design instruct override (e.g. "male, young adult, low pitch") and a per-voice
    # seed so a named voice-design sounds like the SAME speaker on every call (torch RNG is pinned).
    instruct: str | None = None
    seed: int | None = None

def _resolve(req: Req):
    """Return (kind, prompt_or_None, instruct). Built-in = fast voice-design (instruct, no prompt);
    user clone = cached reference prompt (+ whisper instruct if asked)."""
    whisper = _instruct(req.emotion)  # "whisper" or None
    if req.voice_id and req.voice_id.startswith("clone-"):
        key = _clone_prompt(req.voice_id[len("clone-"):])
        if not key or key not in _prompts:
            return None
        return ("clone", _prompts[key], whisper)
    # A caller-supplied instruct wins (named Russian voice-designs); else gender.
    base = (req.instruct or "").strip() or ((req.gender or "female").lower() if (req.gender or "female").lower() in BUILTIN_REFS else "female")
    instruct = f"{base}, whisper" if whisper else base
    return ("builtin", None, instruct)

@app.post("/synthesize")
def synthesize(req: Req):
    if _model is None:
        return JSONResponse({"error": "model not loaded"}, status_code=503)
    resolved = _resolve(req)
    if not resolved:
        return JSONResponse({"error": "voice not found"}, status_code=404)
    kind, prompt, instruct = resolved
    step = int(req.num_step or DEFAULT_STEP)
    segs = _segments(req.text)
    if not segs:
        return JSONResponse({"error": "empty text"}, status_code=400)

    def gen():
        with _lock:
            for i, seg in enumerate(segs):
                t0 = time.time()
                if kind == "clone":
                    wav = _gen(seg, instruct, (req.language or "ru"), step, prompt=prompt, seed=req.seed)
                else:
                    wav = _gen(seg, instruct, (req.language or "ru"), step, seed=req.seed)
                log.info("seg%d gen=%.2fs chars=%d step=%d kind=%s instruct=%s",
                         i, time.time() - t0, len(seg), step, kind, instruct)
                yield _pcm(wav)
    return StreamingResponse(gen(), media_type="audio/L16;rate=24000;channels=1",
                             headers={"X-Omnivoice-Kind": kind, "X-Omnivoice-Step": str(step)})

# ---- voice cloning ----

class PrepareReq(BaseModel):
    id: str
    audio_b64: str
    persist: bool = True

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
            wav, sr = _load_audio(tmp)
        except Exception as e:
            log.warning("ref load failed for %s: %s", req.id, str(e)[:150])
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
            # OmniVoice clones best from a 3–10 s reference; keep it short to keep synth fast.
            if dur > 10:
                x_t = x_t[: int(10 * sr)]; dur = 10.0
            os.makedirs(CLONES_DIR, exist_ok=True)
            wavp = os.path.join(CLONES_DIR, f"{req.id}.wav")
            _save_wav(wavp, x_t.unsqueeze(0), sr)
            try:
                with _lock:
                    prompt = _model.create_voice_clone_prompt(ref_audio=wavp)
                    prompt.save(os.path.join(CLONES_DIR, f"{req.id}.pt"))
                    _cache_prompt(f"clone:{req.id}:{int(os.path.getmtime(wavp))}", prompt)
            except Exception as e:
                log.warning("prompt build failed for %s: %s", req.id, e)
            log.info("clone saved %s dur=%.1fs gender=%s pitch=%s snr=%.0fdB", req.id, dur, gender, pitch, snr_db)
        return {"ok": ok, "durationSec": round(dur, 2), "gender": gender, "pitchHz": pitch, "quality": quality}
    finally:
        try: os.unlink(tmp)
        except Exception: pass

class DeleteReq(BaseModel):
    id: str

@app.post("/clone/delete")
def clone_delete(req: DeleteReq):
    removed = False
    for ext in ("wav", "pt"):
        p = os.path.join(CLONES_DIR, f"{req.id}.{ext}")
        try:
            if os.path.exists(p): os.unlink(p); removed = True
        except Exception as e:
            return {"ok": False, "reason": str(e)}
    for k in [k for k in _prompts_order if k.startswith(f"clone:{req.id}:")]:
        _prompts.pop(k, None)
        try: _prompts_order.remove(k)
        except ValueError: pass
    return {"ok": True, "removed": removed}
