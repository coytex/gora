# gora-omnivoice: expressive multilingual TTS (OmniVoice / k2-fsa, CPU-only).
# Weights are CC-BY-NC (code Apache-2.0) — used here only for the owner's personal self-hosted assistant.
FROM python:3.11-slim-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libsndfile1 \
 && rm -rf /var/lib/apt/lists/*
# CPU torch + torchaudio as a matched pair FIRST (so omnivoice does not pull a mismatched/CUDA build),
# then the engine + web server. Constrain so the omnivoice install cannot swap torch/torchaudio.
RUN pip install --no-cache-dir torch torchaudio --index-url https://download.pytorch.org/whl/cpu \
 && TV=$(python -c "import torch;print(torch.__version__)") \
 && TA=$(python -c "import torchaudio;print(torchaudio.__version__)") \
 && printf "torch==%s\ntorchaudio==%s\n" "$TV" "$TA" > /tmp/c.txt \
 && pip install --no-cache-dir -c /tmp/c.txt omnivoice soundfile numpy fastapi==0.115.5 "uvicorn[standard]==0.32.1" pydantic==2.9.2
ENV HF_HOME=/models/hf PYTHONUNBUFFERED=1 OMNIVOICE_THREADS=16
WORKDIR /app
COPY --chmod=644 app.py /app/app.py
RUN useradd -r -u 10003 omnivoice && mkdir -p /models && chown omnivoice /models
USER omnivoice
EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
