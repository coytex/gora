# Gora server API reference (copied 2026-10-22 from the Gora desktop repo, read-only)

- route-manifest.ts: every tRPC route the server exposes and its access policy.
- server-protocol.ts: protocol/handshake types.
- runs.ts / chats.ts / project-orchestrator.ts: key routers (runs.start/attach streaming, chats, project main chat + tasks).
The Kotlin client (android/app/src/main/java/com/gora/mobile/, packages live/ transport/ security/) is the working reference for pairing, SSH tunnel, auth and live streaming.
