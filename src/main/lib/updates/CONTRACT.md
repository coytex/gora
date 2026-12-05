# Update contract (server <-> desktop updater <-> phone)

This is the one contract. The server half lives in this directory plus
`src/server/updates-http.ts` and `src/server/release-cli.ts`; the desktop
updater and the Android app are clients of it. Enforced by
`src/server/__tests__/updates-contract.test.ts`.

## Store and publishing

- Layout: `<releases>/<product>/<channel>/<version>-<build>/` holding the
  artifact, `manifest.json`, `manifest.sig`, `SHA256` (single file, one line,
  `<sha256>  <artifact>`). A release is identified by (version, build); two
  builds of one version coexist. Pointer: `<product>/<channel>/latest.json`.
- Publish with `scripts/release/gora-release.sh publish --product P --channel C
  --version V --build N --artifact FILE --min-server V [--max-server V]
  [--notes-ru T] [--notes-en T] [--name FILE] [--commit SHA]`. `--artifact` and
  `--min-server` are required; there is no `--file`.
- Manifest fields (strict, unknown fields refused): `product channel version
  build minServerVersion maxServerVersion? artifact sha256 size notes{ru,en}
  publishedAt commit?`. The artifact field is `artifact`, not `file`.
- Signature: Ed25519 over the exact bytes of `manifest.json`, base64 in
  `manifest.sig`. Clients pin `RELEASE_PUBLIC_KEY_BASE64`
  (`src/shared/release-key.ts`); the server trusts the same pinned key plus
  `GORA_RELEASE_PUBKEY`, never a file in the writable store.

## Offer: tRPC `updates.latest`

Input: `{ product, channel?, currentVersion?, currentBuild? }` (channel falls
back to the server's `updates.channel` setting; send it to pin one).

Reply: `{ status, channel, serverVersion, release?, blockedBy?, reason? }`

- `status`: `available` | `up-to-date` | `blocked` | `none` | `unavailable`.
  Only `available` with a `release` is an update. Anything else is "nothing
  newer" (not an error).
- `release`: `{ manifest (parsed object), manifestText (exact signed text),
  signature, artifactPath, manifestPath, signaturePath }`. Verify
  `signature` over the UTF-8 bytes of `manifestText`, then read the manifest
  from that text, not from `manifest`.
- `serverVersion`: the server's version. A client must also check the signed
  `minServerVersion`/`maxServerVersion` of the manifest against it.

## Download: `GET|HEAD /updates/<product>/<channel>/<version>-<build>/<file>`

Authenticated by the device token (any role). Range 206/416, ETag = sha256,
304. Only a complete release whose signature verifies is served. Compare
sha256 and size from the signed manifest after downloading.

## Rollback

`set-latest` moves the offered release. Clients never downgrade, so it only
withdraws a bad release from devices that have not updated. Devices that
already took it need a higher build.
