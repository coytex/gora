# gora-phoneme: self-hosted phoneme recognition + pronunciation scoring (CPU).
FROM python:3.12-slim-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends espeak-ng ffmpeg \
 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.5.1 torchaudio==2.5.1 \
 && pip install --no-cache-dir transformers==4.46.3 fastapi==0.115.5 uvicorn==0.32.1 python-multipart==0.0.17 phonemizer==3.3.0 numpy==2.1.3
ENV HF_HOME=/models PHONEMIZER_ESPEAK_LIBRARY=/usr/lib/x86_64-linux-gnu/libespeak-ng.so.1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY --chmod=644 app.py /app/app.py
RUN useradd -r -u 10001 phoneme && mkdir -p /models && chown phoneme /models
USER phoneme
EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
