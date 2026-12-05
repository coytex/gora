FROM ubuntu:26.04@sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db
RUN apt-get update && apt-get install -y --no-install-recommends unzip libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/*
COPY sd.zip /tmp/sd.zip
RUN echo "2033b96b8e227d95c6f7e4cfdef4a1160670ac5fbe467f3539cff57681037c05  /tmp/sd.zip" | sha256sum -c - && mkdir -p /sd && unzip -q /tmp/sd.zip -d /sd && chmod +x /sd/sd-server /sd/sd-cli && rm /tmp/sd.zip && apt-get purge -y unzip
WORKDIR /sd
ENTRYPOINT ["/sd/sd-server"]
