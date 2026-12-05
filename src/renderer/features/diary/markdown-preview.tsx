import { Streamdown } from "streamdown"
import remarkGfm from "remark-gfm"
import { markdownLinks } from "./markdown-navigation"

import { safeMarkdownUrl } from "./markdown-url"
export { safeMarkdownUrl } from "./markdown-url"

export function MarkdownPreview({ source, onOpenLink }: { source: string; onOpenLink: (target: string) => void }) {
  let markdown = source
  for (const link of markdownLinks(source).reverse()) markdown = markdown.slice(0, link.from) + `[${link.label}](#wiki:${encodeURIComponent(link.target)})` + markdown.slice(link.to)
  return <div className="prose prose-sm max-w-none break-words text-foreground dark:prose-invert prose-headings:font-semibold prose-pre:bg-muted prose-a:text-primary prose-img:rounded-lg">
    <Streamdown mode="static" remarkPlugins={[remarkGfm]} skipHtml urlTransform={(url, key) => safeMarkdownUrl(url, key === "src")}
      components={{ a: ({ href, children }) => <a href={href} onClick={e => {
        e.preventDefault()
        if (href?.startsWith("#wiki:")) onOpenLink(decodeURIComponent(href.slice(6)))
        else if (href && /^https?:|^mailto:/i.test(href)) void window.desktopApi.openExternal(href)
      }}>{children}</a>, img: ({ src, alt }) => <img src={typeof src === "string" ? safeMarkdownUrl(src, true) : undefined} alt={alt ?? ""} loading="lazy" /> }}>
      {markdown}
    </Streamdown>
  </div>
}
