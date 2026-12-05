import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
type HtmlNode = DefaultTreeAdapterMap["node"];
export function markdownPlainText(markdown: string): string {
    return markdown.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/^\s{0,3}#{1,6}\s+/gm, "").replace(/[*_~`]/g, "");
}
/** Read-only adapter: first save backs up both original fields, including divergence. */
export function legacyDiaryMarkdown(content: string, html?: string | null): {
    markdown: string;
    warning: string | null;
} {
    if (!html)
        return { markdown: content, warning: null };
    let unsupported = false;
    function render(node: HtmlNode, depth = 0): string {
        if (node.nodeName === "#text")
            return (node as DefaultTreeAdapterMap["textNode"]).value;
        if (!("childNodes" in node))
            return "";
        const tag = "tagName" in node ? node.tagName : "";
        const attr = (name: string) => "attrs" in node ? node.attrs.find(a => a.name === name)?.value ?? "" : "";
        const body = () => node.childNodes.map(child => render(child, depth)).join("");
        if (["script", "style"].includes(tag)) {
            unsupported = true;
            return "";
        }
        if (/^h[1-6]$/.test(tag))
            return `\n${"#".repeat(Number(tag[1]))} ${body()}\n\n`;
        if (["strong", "b"].includes(tag))
            return `**${body()}**`;
        if (["em", "i"].includes(tag))
            return `*${body()}*`;
        if (["s", "del"].includes(tag))
            return `~~${body()}~~`;
        if (tag === "br")
            return "\n";
        if (tag === "a")
            return `[${body()}](${attr("href")})`;
        if (tag === "img")
            return `![${attr("alt")}](${attr("src")})`;
        if (tag === "pre") {
            const text = node.childNodes.map(child => "childNodes" in child ? child.childNodes.map(renderText).join("") : renderText(child)).join("");
            const fence = text.includes("```") ? "````" : "```";
            return `\n${fence}\n${text}\n${fence}\n\n`;
        }
        if (tag === "code") {
            const text = body();
            const fence = text.includes("`") ? "``" : "`";
            return `${fence}${text}${fence}`;
        }
        if (tag === "blockquote")
            return `\n${body().trim().split("\n").map(line => "> " + line).join("\n")}\n\n`;
        if (tag === "ul" || tag === "ol") {
            let i = Number(attr("start")) || 1;
            return "\n" + node.childNodes.filter(n => "tagName" in n && n.tagName === "li").map(li => {
                const element = li as DefaultTreeAdapterMap["element"];
                const task = element.attrs.find(a => a.name === "data-type")?.value === "taskItem";
                const checked = element.attrs.find(a => a.name === "data-checked")?.value === "true";
                const marker = task ? `- [${checked ? "x" : " "}] ` : tag === "ol" ? `${i++}. ` : "- ";
                return "  ".repeat(depth) + marker + element.childNodes.map(child => render(child, depth + 1)).join("").trim();
            }).join("\n") + "\n";
        }
        if (tag === "input")
            return "";
        if (["p", "div", "section"].includes(tag))
            return body() + "\n\n";
        if (tag && !["li", "span", "label"].includes(tag))
            unsupported = true;
        return body();
    }
    function renderText(node: HtmlNode): string { return node.nodeName === "#text" ? (node as DefaultTreeAdapterMap["textNode"]).value : "childNodes" in node ? node.childNodes.map(renderText).join("") : ""; }
    const markdown = render(parseFragment(html)).trim();
    const plain = markdownPlainText(markdown).replace(/\s+/g, " ").trim();
    const differs = plain !== content.replace(/\s+/g, " ").trim();
    return { markdown, warning: differs ? "Legacy HTML and text differ; both originals are retained in history on save." : unsupported ? "Unsupported legacy content: original HTML is retained in history on save." : null };
}
