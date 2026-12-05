/**
 * The registry of ACP agents Gora installs, signs in and launches from data
 * (see shared/acp-agent-spec.ts). OpenCode and Qwen Code keep their built-in
 * provider ids and gain their own auth next to the OpenRouter route; Antigravity
 * and Grok are listed as `acp:antigravity` / `acp:grok` (no stored row: the
 * registry is the definition, like a local model's Qwen Code wrapper).
 *
 * Versions, hashes and commands below were taken from the real binaries on
 * 2026-11-28: each was installed in a throwaway container and answered the
 * ACP `initialize` handshake (see __tests__/fixtures/real-handshakes.json).
 */
import type { AcpAgentSpec } from "../../../shared/acp-agent-spec"
import { customAcpProviderId, isCustomAcpProviderId } from "../../../shared/custom-acp"

export const ACP_SPECS: readonly AcpAgentSpec[] = [
  {
    id: "opencode",
    providerId: "opencode",
    label: "OpenCode",
    brand: "opencode",
    launch: { bin: "opencode", args: ["acp"] },
    install: [
      {
        kind: "npm",
        pkg: "opencode-ai",
        version: "1.19.6",
        integrity: "sha512-x0yTvlq3Cyhp3z1IhsNlktLa9M/FSbpMWiDlcGljKMTlBKdHM/um/03JedJa71N2yNlHkOvOPI0H4tbyXuuGwA==",
        bin: "opencode",
      },
    ],
    // Its free models answer without any account.
    authOptional: true,
    auth: [
      { id: "opencode-login", kind: "login", loginArgs: ["auth", "login"], files: [".local/share/opencode/auth.json"] },
      { id: "openrouter", kind: "openrouter" },
    ],
    authErrorPattern: "auth(?:entication)?\\s+required|not\\s+logged\\s+in|opencode auth login",
    models: { source: "acp-session", switch: "config-option", default: "" },
    modes: { plan: "plan", agent: "build" },
    hint:
      "OpenCode with its own providers (its free models, API keys the owner connected, GitHub Copilot, a ChatGPT plan, local servers) or OpenRouter. " +
      "Broadest choice of models; good for mechanical work and a cheap second opinion. One prompt at a time per session. " +
      "Its plan mode refuses every edit tool.",
    costKind: "api",
    limits: { maxProcesses: 4 },
    envSignedIn: ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"],
  },
  {
    id: "qwen",
    providerId: "qwen",
    label: "Qwen Code",
    brand: "qwen",
    launch: { bin: "qwen", args: ["--acp"] },
    install: [
      {
        kind: "npm",
        pkg: "@qwen-code/qwen-code",
        version: "0.29.0",
        integrity: "sha512-juBnZHYk7spAO8LhvvLbRXQlNRhftJIxxnp+3xHeiygUe4HanEw41YKEGKZwhQlgsLT7pM9fXqu9ghih7NNLZg==",
        bin: "qwen",
      },
    ],
    auth: [
      {
        id: "openai",
        kind: "env",
        methodId: "openai",
        env: [
          { key: "OPENAI_API_KEY", secret: true },
          { key: "OPENAI_BASE_URL", secret: false, optional: true },
          { key: "OPENAI_MODEL", secret: false, optional: true },
        ],
      },
      { id: "qwen-login", kind: "login", files: [".qwen/oauth_creds.json"] },
      { id: "openrouter", kind: "openrouter" },
    ],
    authErrorPattern: "auth(?:entication)?\\s+required|\\/auth",
    models: { source: "configured", switch: "env", default: "" },
    modes: { planPatterns: ["^plan$", "plan"], agentPatterns: ["^default$", "auto[-_ ]?edit", "^agent$"] },
    hint:
      "Qwen Code with an OpenAI-compatible key and endpoint (the vendor's, a local server or OpenRouter). Strong coding model family, cheap per token; " +
      "takes images. Quality is that of the model behind the endpoint.",
    costKind: "api",
    limits: { maxProcesses: 4 },
    envSignedIn: ["OPENAI_API_KEY"],
  },
  {
    id: "antigravity",
    providerId: customAcpProviderId("antigravity"),
    label: "Google Antigravity",
    brand: "antigravity",
    launch: { bin: "agy", args: ["acp"] },
    install: [
      {
        kind: "download",
        version: "1.5.19",
        bin: "agy",
        files: {
          "linux-x64": {
            url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.19-4821414830800896/linux-x64/cli_linux_x64.tar.gz",
            pack: "tar.gz",
            member: "antigravity",
            hash: { algo: "sha512", value: "8160da6ceef2b7b62bb4a630b54b3fb4ee5283377509230736880c4ba4815e848a25cf346954a98134b647eb2f5d34e0364e77fbf74367ffd7dc29c525ddd82d" },
          },
          "linux-arm64": {
            url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.19-4821414830800896/linux-arm/cli_linux_arm64.tar.gz",
            pack: "tar.gz",
            member: "antigravity",
            hash: { algo: "sha512", value: "eeecedfc2a63af281e245d73bb69f949a17c6d3ebcd3d023220056ddcc05e204a00d1d0ea77f68741b2fc15a1f66f740bc0e3bf800d734721c60938e61653010" },
          },
          "darwin-arm64": {
            url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.19-4821414830800896/darwin-arm/cli_mac_arm64.tar.gz",
            pack: "tar.gz",
            member: "antigravity",
            hash: { algo: "sha512", value: "d798b1b2f91eb88a43c304ea5075db13cb069f01219c3b9f370037dc2c89d7e6c36ee96f160f9019947c1f5b55e744d8102e8303271d618f70d71cdb0911b213" },
          },
          "darwin-x64": {
            url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.19-4821414830800896/darwin-x64/cli_mac_x64.tar.gz",
            pack: "tar.gz",
            member: "antigravity",
            hash: { algo: "sha512", value: "c989fa40e36858cecebaa1223ed93fbb9aaaba6fbaf3697d5d397cd451b4eea9ba7cebb3b5a6faf8ddec6dbce3730bdfda98b1c182062a522a7b9ea875d30894" },
          },
        },
      },
    ],
    auth: [
      { id: "oauth-personal", kind: "login", loginArgs: ["acp", "--login"] },
      { id: "gemini-api-key", kind: "env", methodId: "gemini-api-key", env: [{ key: "GEMINI_API_KEY", secret: true }] },
    ],
    authErrorPattern: "authentication\\s+required|not\\s+authenticated",
    models: { source: "acp-session", switch: "config-option", default: "" },
    modes: { plan: "plan", agent: "default", agentPatterns: ["^default$", "accept[-_ ]?edits"] },
    hint:
      "Google Antigravity (Gemini models). Strong at long-context reading, front-end work and browsing-style research; takes images. " +
      "It has a plan mode that does not edit. Heavy process: use few at a time.",
    costKind: "subscription",
    limits: { maxProcesses: 2, idleEvictMs: 5 * 60_000 },
    envSignedIn: ["GEMINI_API_KEY"],
  },
  {
    id: "grok",
    providerId: customAcpProviderId("grok"),
    label: "Grok Build",
    brand: "grok",
    // The auto-updater would replace the pinned binary under a running Gora.
    launch: { bin: "grok", args: ["--no-auto-update", "agent", "stdio"] },
    install: [
      {
        kind: "download",
        version: "1.0.92",
        bin: "grok",
        files: {
          "linux-x64": {
            url: "https://x.ai/cli/grok-1.0.92-linux-x86_64.gz",
            pack: "gz",
            binaryHash: { algo: "sha256", value: "add4d201dbf2c0bd6077a36feb55a76939de30bae48dbb06f16b2307d38ceacb" },
          },
          "linux-arm64": {
            url: "https://x.ai/cli/grok-1.0.92-linux-aarch64.gz",
            pack: "gz",
            binaryHash: { algo: "sha256", value: "8c74f1dc6cdc1befff6b9faada06bec4cf6759d04f2a60cdc28ece5ff696b44f" },
          },
          "darwin-arm64": {
            url: "https://x.ai/cli/grok-1.0.92-macos-aarch64.gz",
            pack: "gz",
            binaryHash: { algo: "sha256", value: "8b5f67b24f2cc9a4341d8e2eb7f67e3228d7d647ed04752a4f932f7133e5ab08" },
          },
          "darwin-x64": {
            url: "https://x.ai/cli/grok-1.0.92-macos-x86_64.gz",
            pack: "gz",
            binaryHash: { algo: "sha256", value: "66b7a3ef1d647280ac649b68d89b5a3d4800b1ae9df76707c011e2d400858ea9" },
          },
        },
      },
    ],
    auth: [
      { id: "grok.com", kind: "login", loginArgs: ["login", "--device-auth"], files: [".grok/auth.json"] },
      { id: "xai-api-key", kind: "env", env: [{ key: "XAI_API_KEY", secret: true }] },
    ],
    authErrorPattern: "authentication\\s+required|not\\s+(?:authenticated|logged\\s+in)|grok login",
    // It lists its models in `initialize`, with the reasoning efforts of each.
    models: { source: "acp-initialize", switch: "set-model", default: "" },
    modes: { planPatterns: ["^plan$", "plan"], agentPatterns: ["^default$", "^agent$", "^build$"] },
    hint:
      "xAI Grok Build. Fast agentic coding with a 500k context and per-model reasoning effort (low to xhigh); has real-time X search tools. " +
      "Good for broad exploration and a different model family's opinion.",
    costKind: "subscription",
    limits: { maxProcesses: 3 },
    envSignedIn: ["XAI_API_KEY"],
  },
]

export function getAcpAgentSpec(id: string): AcpAgentSpec | null {
  return ACP_SPECS.find((spec) => spec.id === id) ?? null
}

/** The spec behind a provider id: `opencode`, `qwen` or `acp:<specId>`; null for anything else. */
export function specForProvider(providerId: string | undefined | null): AcpAgentSpec | null {
  if (!providerId) return null
  return ACP_SPECS.find((spec) => spec.providerId === providerId) ?? null
}

/** `acp:antigravity` / `acp:grok`: registry-defined agents that have no stored row. */
export function isSpecAgentProviderId(value: unknown): value is `acp:${string}` {
  return isCustomAcpProviderId(value) && ACP_SPECS.some((spec) => spec.providerId === value)
}

/** The specs that are ids of their own (everything but the built-in OpenCode/Qwen). */
export function specAgents(): AcpAgentSpec[] {
  return ACP_SPECS.filter((spec) => isCustomAcpProviderId(spec.providerId))
}

/** The pinned install for this platform, or null when the spec has no managed install for it. */
export function installRecipeFor(spec: AcpAgentSpec, platform: string = `${process.platform}-${process.arch}`) {
  for (const recipe of spec.install) {
    if (recipe.kind === "npm") return recipe
    if (recipe.files[platform]) return recipe
  }
  return null
}
