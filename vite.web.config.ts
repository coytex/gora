/**
 * Web build of the Gora renderer: the SAME src/renderer as the Electron app, built for a browser.
 *
 *   npm run dev:web      vite dev server (HMR) on :5180, proxying /trpc, /trpc-ws, /bootstrap, /health, /assets, /files, ... to
 *                        GORA_WEB_SERVER (default http://127.0.0.1:4830, the QA server) - no server change needed
 *   npm run build:web    out/web (static); `npm run serve:web` serves it with the same proxy
 *
 * Nothing under src/renderer is copied or edited: the three seams are swapped here.
 *   1. lib/trpc.ts             -> src/web/trpc.ts      (web link instead of ipcLink)
 *   2. window.desktopApi       -> installed by src/web/main.tsx before the renderer boots
 *   3. runtime target          -> answered by the web link (src/web/target.ts)
 */
import react from "@vitejs/plugin-react"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "tailwindcss"
import autoprefixer from "autoprefixer"
import { defineConfig, type Plugin } from "vite"
import { webPwa } from "./src/web/pwa/plugin"
import { normalizeBase } from "./src/web/pwa/manifest"
import { lazySeams } from "./src/web/pwa/lazy-seams"

const root = __dirname
const rendererTrpc = resolve(root, "src/renderer/lib/trpc.ts")
const webTrpc = resolve(root, "src/web/trpc.ts")
const rendererWebview = resolve(root, "src/renderer/features/agents/ui/webview-element.tsx")
const webFrame = resolve(root, "src/web/preview/web-frame.tsx")
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string }

/** Swap the renderer's tRPC module for the web one, whatever relative path imports it. */
function swapTrpcModule(): Plugin {
  return {
    name: "gora-web-swap-trpc",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!/(^|\/)lib\/trpc$/.test(source) && source !== "./trpc") return null
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (resolved && resolved.id.split("?")[0] === rendererTrpc) return webTrpc
      return null
    },
  }
}

/** Swap the preview's <webview> element for the web build's sandboxed iframe (same imperative surface, see src/web/preview/web-frame.tsx). */
function swapWebviewElement(): Plugin {
  return {
    name: "gora-web-swap-webview",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!/(^|\/)webview-element$/.test(source)) return null
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (resolved && resolved.id.split("?")[0] === rendererWebview) return webFrame
      return null
    },
  }
}

/**
 * The page shell comes from the renderer's own index.html, not from a copy: its <style> (loading splash, body font and
 * colour) and the splash markup are injected into src/web/index.html, minus the rule that makes the Electron window
 * transparent (a browser tab has nothing behind it) and minus the Electron-only CSP meta. The web page gets its policy
 * as a response header from the server (phase 2).
 */
function rendererShell(): Plugin {
  return {
    name: "gora-web-renderer-shell",
    transformIndexHtml(html) {
      const source = readFileSync(resolve(root, "src/renderer/index.html"), "utf8")
      const style = /<style>([\s\S]*?)<\/style>/.exec(source)?.[1]
      const splash = /<div class="loading-container">[\s\S]*?<\/div>\s*<\/div>/.exec(source)?.[0]
      if (!style || !splash) throw new Error("src/renderer/index.html changed shape: update rendererShell() in vite.web.config.ts")
      const opaque = style.replace(/html, body \{\s*background: transparent !important;\s*\}/, "html, body {\n        background: hsl(var(--background, 0 0% 100%));\n      }")
      return html.replace("<!-- renderer-shell -->", `<style>${opaque}</style>`).replace("<!-- renderer-splash -->", splash)
    },
  }
}

/** URL path the build is served under: "/" for the dev rig, "/app/" when gora-server serves it (GORA_WEB_BASE=/app/). */
const base = normalizeBase(process.env.GORA_WEB_BASE ?? "/")
const target = process.env.GORA_WEB_SERVER ?? "http://127.0.0.1:4830"
const PROXIED = ["/trpc", "/bootstrap", "/health", "/assets", "/uploads", "/files", "/models", "/updates", "/vault-objects", "/preview", "/preview-t", "/tickets", "/voice", "/executor"]
const proxy = Object.fromEntries(
  PROXIED.map((prefix) => [prefix, { target, changeOrigin: false, ws: prefix === "/trpc" || prefix === "/voice" || prefix === "/preview" || prefix === "/preview-t" }]),
)
proxy["/trpc-ws"] = { target, changeOrigin: false, ws: true } as never
// The server's browser login (cookie mode); with the slash, so /web-assets (this bundle) is not caught.
proxy["/web/"] = { target, changeOrigin: false }

export default defineConfig({
  root: resolve(root, "src/web"),
  base,
  publicDir: false,
  plugins: [swapTrpcModule(), swapWebviewElement(), lazySeams(root), rendererShell(), react(), webPwa(root, base)],
  define: { __GORA_WEB_VERSION__: JSON.stringify(`${pkg.version}-web`) },
  resolve: { alias: { "@": resolve(root, "src/renderer") } },
  css: { postcss: { plugins: [tailwindcss({ config: resolve(root, "tailwind.config.js") }), autoprefixer] } },
  build: {
    outDir: resolve(root, "out/web"),
    emptyOutDir: true,
    // /assets is the server's asset route (gora-asset://): the bundle must not live under it.
    assetsDir: "web-assets",
    minify: process.env.GORA_NO_MINIFY === "1" ? false : "esbuild",
    cssMinify: true,
    chunkSizeWarningLimit: 4000,
  },
  server: { host: "127.0.0.1", port: Number(process.env.GORA_WEB_PORT ?? 5180), strictPort: true, proxy, fs: { strict: false } },
  preview: { host: "127.0.0.1", port: Number(process.env.GORA_WEB_PORT ?? 5180) },
})
