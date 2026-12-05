# Custom Студия providers (data, not code)

Agents (and the owner) add providers as a declarative spec. Contract: `src/shared/studio-custom-providers.ts`
(schemas, views, router inputs), `src/shared/studio-jsonpath.ts` (JSONPath subset). Server: `src/main/lib/studio/custom-providers.ts`
(registry, approval, keys, test), `src/main/lib/studio/adapters/custom/**` (executor).

## The spec

```jsonc
{
  "id": "acme-media",                       // 3-40 chars [a-z0-9-]; the provider id is "custom:acme-media"
  "label": "Acme Media", "homepage": "https://acme.example", "keyUrl": "https://acme.example/keys", "keyHint": "sk-...",
  "baseUrl": "https://api.acme.example/v1", // https, a host name (no IP, no port, no query); checked against DNS
  "auth": { "scheme": "bearer" },           // or { "scheme": "header", "name": "X-Api-Key", "prefix": "Token " } or { "scheme": "query", "name": "key" }
  "keySlot": "api_key",                     // the slot the owner fills in; the key never appears in a template
  "operations": { "image": ..., "video": ..., "speech": ..., "music": ..., "sfx": ..., "transcript": ... },
  "models": [ { "id": "img-1", "operation": "image", "price": { "unit": "image", "usd": 0.04 }, ... } ],
  "modelLists": [ { "operation": "image", "path": "/models", "itemsPath": "$.data[*]", "idPath": "$.id", "defaults": { ... } } ],
  "test": { "path": "/me" },                // optional cheap GET that proves the key; openai-compatible defaults to GET /models
  "rateLimitPerMinute": 30
}
```

Kinds are derived from the operations (image -> image, video -> video, speech/music/sfx -> audio, transcript -> transcript).

### Operation shapes

* `{ "shape": "openai-compatible", "imageResponse": "auto|b64_json|url", "transcriptionBody": "multipart|json-base64" }`
  for image (`POST /images/generations`), speech (`POST /audio/speech`, bytes) and transcript (`POST /audio/transcriptions`).
  Same wire code as the OpenAI / OpenRouter / local-engine adapters (Together, DeepInfra, Fireworks, Groq ...).
* `{ "shape": "http-recipe", "recipe": { submit, ref?, poll?, cancel?, result } }`:
  * `submit`: `{ method, path, query?, headers?, body? }`; `body` is `{ "type": "json", "json": <template> }` or
    `{ "type": "multipart", "fields": {name: template}, "file": { "field", "from": "input_audio"|"input_image" } }`.
  * `ref`: values kept from the submit answer for polling, `{ name: JSONPath }` (a spec's names start with a letter).
  * `poll`: `{ request, statusPath, doneValues[], failedValues[], progressPath?, progressMax?(1|100), intervalMs?, timeoutMs? }`.
  * `cancel`: a request that may use `{{ref.name}}`.
  * `result`: `{ responseType: "json"|"bytes", urlsPath?, base64Path?, transcript?, errorPath? }`.

### Templates

A template is a structure, never text that is parsed afterwards. Placeholders: `{{prompt}} {{model}} {{aspect_ratio}} {{resolution}}
{{width}} {{height}} {{duration}} {{count}} {{seed}} {{audio}} {{voice}} {{language}} {{speed}} {{instructions}} {{lyrics}}
{{instrumental}} {{format}} {{timestamps}} {{diarize}} {{input_image}} {{input_images}} {{input_audio}}`, and `{{ref.name}}`
(poll and cancel only). Filters: `|default:5`, `|int`, `|b64`, `|data_url` (the last two for input files).

* A JSON string that is exactly one placeholder takes the value's own type; a missing value drops the key (or list item).
* A path value is URL-encoded as one piece; `.` and `..` are refused; the built URL must stay on the base origin and path.
* Files go into a JSON body (data URL, or `|b64`) or a multipart part, never into a path or a query.
* Static headers only, no placeholders; Authorization, Cookie, Host, Content-*, X-Forwarded-*, Proxy-*, Origin ... are refused (the key goes in `auth`).

JSONPath subset: `$ .key ['key'] [n] [-1] [*] .* [?(@.k == "v")]` (== and !=), at most 12 steps, no recursion, no scripts, own properties only.

## Approval and safety

* `propose(spec, createdBy)` (agent tools) validates (schema, templates, a dry render of every request, DNS of the host) and creates a pending
  request: a first add shows as state `awaiting-approval` (no adapter, no key use, no models, invisible to jobs).
  `approve(id)` is «Разрешить», `decline(id)` is «Отклонить» (a first add is discarded with its key).
* An update of an approved provider applies at once when minor (label, models, prices); a change of host, auth, key slot, operations, model
  lists, test path or a higher rate limit waits for approval, and the old spec stays in force meanwhile.
* A changed host or key slot clears the stored key (an approved update can never carry a key to a new address).
* Keys: saved by the owner (`customProviderSetKey`), in the encrypted secrets (`studioCustom[id][slot]`), tested first when the provider is
  approved. Views carry `keySet` and the last four characters only; agents have no way to read one; errors redact the key.
* Network: https only, public addresses only (DNS answers in private, loopback, link-local, CGNAT, metadata ranges are refused before any byte is
  sent, at every request), no redirects, bounded answers (JSON 120 MB, files by kind), a per-provider rate limit (polling has its own), result URLs
  downloaded through the existing guarded downloader (the provider's Authorization only to its own hosts).
* Prices: declared prices are unverified until `confirmPrices`; a model's price then carries `unverified: true`, every agent estimate
  (`estimateStudioCost` without `allowUnverified`) is "unknown", so every paid agent call asks the owner (approval card, unpriced reserve). The monthly cap applies
  either way. Studio's own books (`costOf`) use the declared price. Changing any declared price un-confirms.

## Router (`studio.*`, all owner-only)

`customProviders`, `customProvider`, `customProviderValidate`, `customProviderAdd`, `customProviderUpdate`, `customProviderApprove`,
`customProviderDecline`, `customProviderRemove`, `customProviderSetKey`, `customProviderClearKey`, `customProviderConfirmPrices`,
`customProviderSetEnabled`, `customProviderTest`. The generic `generate`, `catalog`, `providers`, `setKey`, `clearKey`, `testKey`, `list` accept
`custom:<id>` provider ids.

## Persistence

kv entries (`hub_runtime`): `studio.customProviders` (index) and `studio.customProvider.<id>` (spec in force, proposal, specVersion, createdBy,
createdAt, approvedAt, priceConfirmedAt + priceFingerprint, enabled, lastTest). No migration. Keys: `provider-credentials` `studioCustom`.
