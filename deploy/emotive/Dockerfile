# gora-emotive: expressive Russian TTS (Chatterbox Multilingual, CPU-only).
FROM python:3.11-slim-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libsndfile1 \
 && rm -rf /var/lib/apt/lists/*
# CPU torch first (so chatterbox-tts does not pull the CUDA build), then the engine + web server.
RUN pip install --no-cache-dir torch torchaudio --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir chatterbox-tts fastapi==0.115.5 "uvicorn[standard]==0.32.1" pydantic==2.9.2
ENV HF_HOME=/models/hf PYTHONUNBUFFERED=1 EMOTIVE_THREADS=16
WORKDIR /app
COPY --chmod=644 app.py /app/app.py
RUN useradd -r -u 10002 emotive && mkdir -p /models && chown emotive /models
USER emotive
EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
