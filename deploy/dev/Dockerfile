# The Gora development container on the server: all installs, tests and builds
# run here, never on the Mac. Node 22 with the build tools for the native modules
# (better-sqlite3, node-pty) and the shared libraries the Linux Electron binary
# loads even as plain Node (npm test runs vitest on Electron with
# ELECTRON_RUN_AS_NODE=1). Built and started by deploy/dev/dev.sh.
FROM node:22-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends \
      libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libgtk-3-0 libgbm1 libasound2 \
      libxss1 libxshmfence1 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libxfixes3 libpango-1.0-0 \
      libcairo2 libexpat1 libdbus-1-3 sqlite3 \
    && rm -rf /var/lib/apt/lists/*
# The host user gora (999:995) owns the checkout; give it a passwd entry (os.userInfo needs one).
RUN groupadd -o -g 995 gora && useradd -o -u 999 -g 995 -d /home/dev -M -s /bin/sh gora
