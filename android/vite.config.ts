import {defineConfig} from 'vite';
import {fileURLToPath} from 'node:url';

/** Swaps the app's `native` seam for the fixture bridge; src/gora/contracts has its own `./native` (types) and keeps it. */
const previewNative = fileURLToPath(new URL('./preview/native.ts', import.meta.url));
const nativeSeam = {
  name: 'gora-preview-native', enforce: 'pre' as const,
  resolveId(source: string, importer?: string) {
    if (!/^(?:\.\.\/|\.\/)+(?:src\/)?native(?:\.ts)?$/.test(source)) return null;
    return importer && /[\\/]gora[\\/]contracts[\\/]/.test(importer) ? null : previewNative;
  },
};
/** The WebView of «Превью» is native; in the browser preview an iframe with a made-up site stands in for it. */
const previewSite = fileURLToPath(new URL('./preview/preview-site.tsx', import.meta.url));
const webViewSeam = {
  name: 'gora-preview-webview', enforce: 'pre' as const,
  resolveId(source: string, importer?: string) {return /(^|\/)PreviewWebView$/.test(source) && importer && !importer.includes('/preview/') ? previewSite : null;},
};
/** Development-only preview: Metro and the Android bundle do not read this config. */
export default defineConfig({
  plugins: [nativeSeam, webViewSeam],
  root: fileURLToPath(new URL('./preview', import.meta.url)),
  // The page of «Терминал» (xterm.js, android assets) is served at /terminal for the preview's iframe.
  publicDir: fileURLToPath(new URL('./android/app/src/main/assets', import.meta.url)),
  resolve: {
    alias: [
      {find: /^@\//, replacement: fileURLToPath(new URL('../src/', import.meta.url))},
      {find: /^react-native$/, replacement: fileURLToPath(new URL('./preview/react-native-web.ts', import.meta.url))},
      {find: /^react-native-svg$/, replacement: fileURLToPath(new URL('./node_modules/react-native-svg/lib/module/elements.web.js', import.meta.url))},
      {find: /^@react-native\/assets-registry\/registry$/, replacement: 'react-native-web/dist/modules/AssetRegistry'},
    ],
    extensions: ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.json'],
  },
  // React Native Web's Animated driver references the Node-style global.
  define: {global: 'globalThis'},
  oxc: {jsx: {runtime: 'automatic'}},
  server: {host: '127.0.0.1', port: 3112, strictPort: true},
  build: {
    outDir: '../.preview-dist', emptyOutDir: true,
    rolldownOptions: {onwarn(warning, defaultHandler) {
      // This entry is entirely client-rendered; these library directives are inert.
      if(warning.code==='MODULE_LEVEL_DIRECTIVE'&&warning.message.includes('use client'))return;
      defaultHandler(warning);
    }},
  },
});
