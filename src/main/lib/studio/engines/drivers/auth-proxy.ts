/**
 * Студия engines: the bearer-key front for an engine that has no key support of its own (neither engine shipped in wave 1
 * needs it: speaches reads the key from a file via its entrypoint and sd-server has --api-key-file). An engine that is added
 * later and cannot check a key runs behind `nginx:alpine` in its network namespace; only the proxy's port is published.
 *
 * Not exercised against a real nginx yet (no wave 1 engine uses it). Pure builders only: the config text and the `docker run` argv. The key is a file mounted read-only (an nginx `include` of a
 * file that holds the `map` line), never an argument or a variable.
 */
import { assertMountsInside } from "../paths"
import { StudioFailure } from "../../errors"

export const PROXY_IMAGE = "nginx:alpine"

/** nginx.conf: 401 unless `Authorization: Bearer <key>` (the key sits in /etc/nginx/gora-key.conf as `set $gora_key "…";`). */
export function buildNginxConf(innerPort: number, proxyPort = 8080): string {
  if (!Number.isInteger(innerPort) || !Number.isInteger(proxyPort)) throw new StudioFailure("internal", "Invalid proxy ports")
  return `user root;
worker_processes 1;
pid /tmp/nginx.pid;
events { worker_connections 256; }
http {
  client_max_body_size 0;
  proxy_read_timeout 3600s;
  proxy_send_timeout 3600s;
  server {
    listen ${proxyPort};
    include /etc/nginx/gora-key.conf;
    location / {
      if ($http_authorization != "Bearer $gora_key") { return 401; }
      proxy_pass http://127.0.0.1:${innerPort};
      proxy_http_version 1.1;
      proxy_buffering off;
    }
  }
}
`
}

/** The key file nginx includes. Written with mode 0400 by the caller; the key is hex, so it needs no escaping. */
export function buildNginxKeyInclude(key: string): string {
  if (!/^[0-9a-f]{32,128}$/.test(key)) throw new StudioFailure("internal", "Invalid key format")
  return `set $gora_key "${key}";\n`
}

export interface ProxyRunInput {
  name: string
  /** The engine container whose network namespace the proxy joins. */
  engineContainer: string
  root: string
  confFile: string
  keyIncludeFile: string
  envLabel: "prod" | "qa"
  engineId: string
}

export function buildProxyRunArgs(input: ProxyRunInput): string[] {
  assertMountsInside(input.root, [input.confFile, input.keyIncludeFile])
  return [
    "run", "-d", "--name", input.name,
    "--label", `gora.studio-engine=${input.engineId}`, "--label", "gora.keep=true", "--label", `gora.studio-env=${input.envLabel}`, "--label", "gora.studio-proxy=true",
    "--network", `container:${input.engineContainer}`,
    "--memory", String(128 * 1024 * 1024), "--memory-swap", String(128 * 1024 * 1024), "--pids-limit", "64",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--tmpfs", "/tmp", "--tmpfs", "/var/cache/nginx", "--tmpfs", "/run",
    "-v", `${input.confFile}:/etc/nginx/nginx.conf:ro`,
    "-v", `${input.keyIncludeFile}:/etc/nginx/gora-key.conf:ro`,
    PROXY_IMAGE,
  ]
}
