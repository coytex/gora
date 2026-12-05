# gora-phoneme — pronunciation scoring sidecar

CPU-only service for Gora's English practice. It recognises the IPA phones the
speaker actually produced (wav2vec2 espeak-phoneme CTC,
`facebook/wav2vec2-lv-60-espeak-cv-ft`), force-aligns the intended text
(espeak-ng phonemes) and returns GOP-style per-phone / per-word scores plus a
list of substitutions, deletions and insertions with Russian hints
(θ→s, v→w, æ→e, final devoicing, vowel length, …). See `app.py` for the API.

- Internal only: on the `gora_gora` network as `http://gora-phoneme:8000`;
  gora-server reads `GORA_VOICE_PHONEME_URL`.
- Model cache: `/srv/gora/phoneme/hf-cache` (≈1.3 GB, downloaded on first start;
  create the dir owned by uid 10001).
- No keys, no egress after the first model download.

Deploy: `docker compose -f deploy/phoneme/compose.yml up -d --build`, then
`curl http://gora-phoneme:8000/health` from gora-server.
