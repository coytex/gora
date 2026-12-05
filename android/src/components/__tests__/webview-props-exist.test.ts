import fs from "fs";
import path from "path";

// PreviewWebView types the WebView with its own shim, so tsc cannot catch a prop react-native-webview does not have
// (beta.49–55 passed injectedJavaScriptBeforeDocumentLoaded, which does not exist: the page script never ran).
it("every prop PreviewWebView passes to the WebView exists in react-native-webview", () => {
  const root = path.join(__dirname, "../../..");
  const src = fs.readFileSync(path.join(root, "src/components/PreviewWebView.tsx"), "utf8");
  const types = fs.readdirSync(path.join(root, "node_modules/react-native-webview/lib")).filter(f => f.endsWith(".d.ts"))
    .map(f => fs.readFileSync(path.join(root, "node_modules/react-native-webview/lib", f), "utf8")).join("\n");
  const tag = src.slice(src.indexOf("<WebView"), src.indexOf("/>", src.indexOf("<WebView")));
  const props = [...tag.matchAll(/\s([a-zA-Z]+)=\{/g)].map(m => m[1]).filter(p => !["ref", "style", "key", "source"].includes(p));
  expect(props.length).toBeGreaterThan(5);
  const missing = props.filter(p => !new RegExp(`\\b${p}\\??:`).test(types));
  expect(missing).toEqual([]);
});
