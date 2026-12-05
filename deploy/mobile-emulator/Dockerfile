# Gora phone emulator image: the libraries the Android emulator, a virtual display and the noVNC stream need.
# The emulator itself, platform-tools and the system image are NOT in here: Gora downloads them from Google's repository into the
# Gora profile and mounts them read-only (src/main/lib/mobile-preview/installer.ts). entry.py is mounted too, so this image never
# changes with Gora releases. Built by the agent's rootless Docker; the settings page runs:
#   docker build -t gora-android-ui35:20261017 deploy/mobile-emulator
# Pinned by digest (Debian 12 index, 2026-12-03) so the build is reproducible; change it on purpose, together with the file hash.
FROM debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75
LABEL gora.keep=true gora.purpose=phone-emulator
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates python3 xvfb x11-utils xauth x11vnc openbox novnc websockify \
      fonts-dejavu-core libasound2 libdbus-1-3 libegl1 libfontconfig1 libgl1 libgles2 \
      libnss3 libpulse0 libvulkan1 libx11-6 libx11-xcb1 libxcb1 libxcb-cursor0 \
      libxcb-icccm4 libxcb-image0 libxcb-keysyms1 libxcb-render-util0 libxcb-xinerama0 \
      libxcb-xkb1 libxkbcommon-x11-0 \
      libxcomposite1 libxcursor1 libxi6 libxrandr2 libxrender1 libxtst6 \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 995 android && useradd -M -u 999 -g 995 -d /state/home -s /usr/sbin/nologin android \
 && mkdir -p /state /inputs /opt/android-sdk/emulator /opt/android-sdk/platform-tools /opt/android-sdk/system-images/android-35/default/x86_64
USER 999:995
ENTRYPOINT ["python3", "/opt/gora-mobile/entry.py"]
