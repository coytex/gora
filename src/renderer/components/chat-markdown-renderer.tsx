import { cn } from "../lib/utils"
import { memo, useState, useCallback, useEffect, useMemo, type ReactNode } from "react"
import { Streamdown, defaultRehypePlugins, parseMarkdownIntoBlocks } from "streamdown"
import remarkBreaks from "remark-breaks"
import remarkGfm from "remark-gfm"
import { Copy, Check } from "../icons/gora"
import { useCodeTheme } from "../lib/hooks/use-code-theme"
import { highlightCode } from "../lib/themes/shiki-theme-loader"
import { MermaidBlock } from "./mermaid-block"
import { ChatFileCard, ChatImage, ChatImageGallery, PathChip, PathRef, useChatFilesChatId } from "../features/agents/ui/chat-file-card"
import { imageOnlyChildren, joinImageLines } from "../lib/markdown-image-groups"
import { assetIdFromHref, findPathsInText, looksLikeFilePath, looksLikeHostPath, looksLikeServerPath } from "../../shared/chat-files"

// Function to strip emojis from text (only common emojis, preserving markdown symbols)
export function stripEmojis(text: string): string {
  return text
    .replace(/[\u{1F600}-\u{1F64F}]/gu, "") // Emoticons
    .replace(/[\u{1F300}-\u{1F5FF}]/gu, "") // Misc Symbols and Pictographs
    .replace(/[\u{1F680}-\u{1F6FF}]/gu, "") // Transport and Map
    .replace(/[\u{1F1E0}-\u{1F1FF}]/gu, "") // Flags
    .replace(/[\u{1F900}-\u{1F9FF}]/gu, "") // Supplemental Symbols
    .replace(/[\u{1FA00}-\u{1FAFF}]/gu, "") // Extended-A
    .replace(/[\u{2700}-\u{27BF}]/gu, "") // Dingbats
}

// Escape HTML special characters for safe rendering
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

// Code block text sizes matching paragraph text sizes
const codeBlockTextSize = {
  sm: "text-body",
  md: "text-body",
  lg: "text-body",
}

// Code block with copy button using Shiki
function CodeBlock({
  language,
  children,
  themeId,
  size = "md",
}: {
  language?: string
  children: string
  themeId: string
  size?: "sm" | "md" | "lg"
}) {
  const [copied, setCopied] = useState(false)
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null)

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(children)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [children])

  // Only use Shiki for known programming languages, not for plaintext/ASCII art
  const shouldHighlight = language && language !== "plaintext" && language !== "text"

  useEffect(() => {
    if (!shouldHighlight) return

    let cancelled = false

    const highlight = async () => {
      try {
        const html = await highlightCode(children, language, themeId)
        if (!cancelled) {
          setHighlightedHtml(html)
        }
      } catch (error) {
        console.error("Failed to highlight code:", error)
      }
    }

    highlight()

    return () => {
      cancelled = true
    }
  }, [children, language, themeId, shouldHighlight])

  // For plaintext/ASCII art, just escape and render directly (no Shiki)
  // For code with syntax highlighting, use Shiki output when available
  const htmlContent = shouldHighlight
    ? (highlightedHtml ?? escapeHtml(children))
    : escapeHtml(children)

  return (
    <div className="relative rounded-lg bg-muted overflow-hidden">
      <button
        onClick={handleCopy}
        tabIndex={-1}
        className="absolute top-2 right-2 p-1 z-2"
        title={copied ? "Copied!" : "Copy code"}
      >
        <div className="relative w-3 h-3">
          <Copy
            className={cn(
              "absolute inset-0 w-3 h-3 text-muted-foreground transition-[opacity,color] hover:text-foreground",
              copied ? "opacity-0" : "opacity-100",
            )}
          />
          <Check
            className={cn(
              "absolute inset-0 w-3 h-3 text-muted-foreground transition-opacity",
              copied ? "opacity-100" : "opacity-0",
            )}
          />
        </div>
      </button>
      <pre
        className={cn(
          "m-0 bg-transparent",
          "text-foreground",
          codeBlockTextSize[size],
          "px-4 py-3",
          "overflow-x-auto",
          "whitespace-pre",
          // Force all nested elements to preserve whitespace and have no background
          "[&_*]:whitespace-pre [&_*]:bg-transparent",
          "[&_pre]:m-0 [&_code]:m-0",
          "[&_pre]:p-0 [&_code]:p-0",
        )}
        style={{
          fontFamily: "SFMono-Regular, Menlo, Consolas, 'PT Mono', 'Liberation Mono', Courier, monospace",
          lineHeight: 1.5,
          tabSize: 2,
        }}
      >
        <code dangerouslySetInnerHTML={{ __html: htmlContent }} />
      </pre>
    </div>
  )
}

type MarkdownSize = "sm" | "md" | "lg"

interface ChatMarkdownRendererProps {
  content: string
  /** Size variant: sm for compact views, md for normal, lg for fullscreen */
  size?: MarkdownSize
  /** Additional className for the wrapper */
  className?: string
  /** Whether to enable syntax highlighting (default: true) */
  syntaxHighlight?: boolean
  /** Whether content is being streamed */
  isStreaming?: boolean
}

// Inline code: one quiet chip, wraps at word edges (never mid-word unless a token is too long)
const INLINE_CODE =
  "font-mono text-[13px] px-1 py-px rounded-sm bg-foreground/[0.06] text-ink-secondary [overflow-wrap:anywhere] [box-decoration-break:clone]"

// Response rhythm: 12px between blocks (set on the wrapper), 4px inside lists
// Size-based styles inspired by Notion's spacing
const sizeStyles: Record<
  MarkdownSize,
  {
    h1: string
    h2: string
    h3: string
    h4: string
    h5: string
    h6: string
    p: string
    ul: string
    ol: string
    li: string
    inlineCode: string
    blockquote: string
    hr: string
    table: string
    thead: string
    tbody: string
    tr: string
    th: string
    td: string
  }
> = {
  sm: {
    h1: "text-lead font-medium text-foreground mt-6 first:mt-0",
    h2: "text-lead font-medium text-foreground mt-6 first:mt-0",
    h3: "text-body font-medium text-foreground mt-4 first:mt-0",
    h4: "text-body font-medium text-foreground mt-4 first:mt-0",
    h5: "text-body font-medium text-foreground mt-4 first:mt-0",
    h6: "text-body font-medium text-foreground mt-4 first:mt-0",
    p: "text-body leading-6 text-foreground my-0",
    ul: "list-disc list-outside pl-5 text-body leading-6 text-foreground marker:text-muted-foreground",
    ol: "list-decimal list-outside pl-6 text-body leading-6 text-foreground marker:text-muted-foreground",
    li: "text-body leading-6 text-foreground py-0.5 pl-1",
    inlineCode: INLINE_CODE,
    blockquote: "border-l-2 border-hairline-strong pl-4 text-body leading-6 text-ink-secondary",
    hr: "border-t border-hairline",
    table: "w-full text-body",
    thead: "border-b border-hairline",
    tbody: "",
    tr: "[&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline",
    th: "text-left text-body font-medium text-foreground px-3 py-2 bg-muted border-r border-hairline last:border-r-0",
    td: "text-body leading-6 text-foreground px-3 py-2 border-r border-hairline last:border-r-0",
  },
  md: {
    h1: "text-title font-medium text-foreground mt-6 first:mt-0",
    h2: "text-title font-medium text-foreground mt-6 first:mt-0",
    h3: "text-lead font-medium text-foreground mt-4 first:mt-0",
    h4: "text-lead font-medium text-foreground mt-4 first:mt-0",
    h5: "text-body font-medium text-foreground mt-4 first:mt-0",
    h6: "text-body font-medium text-foreground mt-4 first:mt-0",
    p: "text-body leading-6 text-foreground my-0",
    ul: "list-disc list-outside pl-5 text-body leading-6 text-foreground marker:text-muted-foreground",
    ol: "list-decimal list-outside pl-6 text-body leading-6 text-foreground marker:text-muted-foreground",
    li: "text-body leading-6 text-foreground py-0.5 pl-1",
    inlineCode: INLINE_CODE,
    blockquote: "border-l-2 border-hairline-strong pl-4 text-body leading-6 text-ink-secondary",
    hr: "border-t border-hairline",
    table: "w-full text-body",
    thead: "border-b border-hairline",
    tbody: "",
    tr: "[&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline",
    th: "text-left text-body font-medium text-foreground px-3 py-2 bg-muted border-r border-hairline last:border-r-0",
    td: "text-body leading-6 text-foreground px-3 py-2 border-r border-hairline last:border-r-0",
  },
  lg: {
    h1: "text-display font-medium text-foreground mt-6 first:mt-0",
    h2: "text-title font-medium text-foreground mt-6 first:mt-0",
    h3: "text-lead font-medium text-foreground mt-4 first:mt-0",
    h4: "text-lead font-medium text-foreground mt-4 first:mt-0",
    h5: "text-body font-medium text-foreground mt-4 first:mt-0",
    h6: "text-body font-medium text-foreground mt-4 first:mt-0",
    p: "text-body leading-6 text-foreground my-0",
    ul: "list-disc list-outside pl-5 text-body leading-6 text-foreground marker:text-muted-foreground",
    ol: "list-decimal list-outside pl-6 text-body leading-6 text-foreground marker:text-muted-foreground",
    li: "text-body leading-6 text-foreground py-0.5 pl-1",
    inlineCode: INLINE_CODE,
    blockquote: "border-l-2 border-hairline-strong pl-4 text-body leading-6 text-ink-secondary",
    hr: "border-t border-hairline",
    table: "w-full text-body",
    thead: "border-b border-hairline",
    tbody: "",
    tr: "[&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline",
    th: "text-left text-body font-medium text-foreground px-3 py-2 bg-muted border-r border-hairline last:border-r-0",
    td: "text-body leading-6 text-foreground px-3 py-2 border-r border-hairline last:border-r-0",
  },
}

// Streamdown's sanitizer keeps only web protocols in links and images, which would strip
// `gora-asset://<id>` (files and pictures an agent sent) before the card or image is built.
const [sanitizePlugin, sanitizeSchema] = defaultRehypePlugins.sanitize as [any, any]
const NO_PATH_TAGS = new Set(["a", "code", "pre", "kbd", "samp", "script", "style"])

/** Plain text that holds a file path (`src/a.ts`, `/srv/x/report.pdf`) gets `<chat-path>` around the path (see `ChatPathText`). */
function rehypeChatPaths() {
  const walk = (node: any) => {
    if (!node || !Array.isArray(node.children)) return
    if (node.type === "element" && NO_PATH_TAGS.has(node.tagName)) return
    const out: any[] = []
    for (const child of node.children) {
      if (child.type === "text" && typeof child.value === "string" && child.value.includes("/")) {
        const hits = findPathsInText(child.value)
        if (hits.length === 0) {
          out.push(child)
          continue
        }
        let at = 0
        for (const hit of hits) {
          if (hit.start > at) out.push({ type: "text", value: child.value.slice(at, hit.start) })
          out.push({ type: "element", tagName: "chat-path", properties: {}, children: [{ type: "text", value: hit.path }] })
          at = hit.end
        }
        if (at < child.value.length) out.push({ type: "text", value: child.value.slice(at) })
      } else {
        walk(child)
        out.push(child)
      }
    }
    node.children = out
  }
  return (tree: any) => walk(tree)
}

/** A path in prose: a chip once the server confirms the file exists and may be opened, the plain text until then. */
function ChatPathText({ children, node: _node }: any) {
  return <PathRef path={String(Array.isArray(children) ? children.join("") : children ?? "")} />
}

const CHAT_REHYPE_PLUGINS = [
  defaultRehypePlugins.raw,
  [
    sanitizePlugin,
    {
      ...sanitizeSchema,
      protocols: {
        ...sanitizeSchema?.protocols,
        href: [...(sanitizeSchema?.protocols?.href ?? []), "gora-asset"],
        src: [...(sanitizeSchema?.protocols?.src ?? []), "gora-asset"],
      },
    },
  ],
  defaultRehypePlugins.harden,
  // After the sanitizer on purpose: it would drop the custom element this makes
  rehypeChatPaths,
] as any[]

/** Inline code; an absolute server path in a chat opens as a file (resolved on click). */
function InlineCode({ className, text, children }: { className: string; text: string; children: ReactNode }) {
  const chatId = useChatFilesChatId()
  if (chatId && looksLikeServerPath(text)) return <PathChip path={text} chatId={chatId} />
  const plain = <span className={className}>{children}</span>
  // `src/a.ts`, `README.md`: a chip only if that file exists in this chat's project
  if (chatId && looksLikeFilePath(text, { bare: true }) && !looksLikeHostPath(text)) return <PathRef path={text} fallback={plain} />
  return plain
}

const LINK_CLASS = "text-primary no-underline hover:underline hover:decoration-current underline-offset-2 decoration-1 transition-colors cursor-pointer"

function decodeHref(href: string): string {
  try {
    return decodeURI(href)
  } catch {
    return href
  }
}

/**
 * Links in chat text: `gora-asset://<id>` is a file card (never an external
 * URL), an absolute server path is a chip that resolves on click, everything
 * else opens in the browser as before.
 */
function MarkdownLink({ href, children, node: _node, ...props }: any) {
  const chatId = useChatFilesChatId()
  if (typeof href === "string" && /^gora-asset:/i.test(href)) {
    const assetId = assetIdFromHref(href)
    return assetId ? <ChatFileCard assetId={assetId} label={children} /> : <span>{children}</span>
  }
  const path = typeof href === "string" ? decodeHref(href) : ""
  if (looksLikeServerPath(path)) {
    return chatId ? <PathChip path={path} chatId={chatId} label={children} /> : <span>{children}</span>
  }
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault()
        // A bare path (not a URL) goes nowhere on this Mac.
        if (href && !/^(\/|~)/.test(href)) {
          window.desktopApi.openExternal(href)
        }
      }}
      className={LINK_CLASS}
      {...props}
    >
      {children}
    </a>
  )
}

function MarkdownImage({ src, alt, node: _node }: any) {
  return <ChatImage src={src} alt={alt} />
}

/** A paragraph made only of images is one gallery; any other paragraph is a plain `<p>`. */
function createParagraph(className: string) {
  return function MarkdownParagraph({ children, node: _node, ...props }: any) {
    const images = imageOnlyChildren(children, (type) => type === MarkdownImage)
    if (images) return <ChatImageGallery items={images} />
    return (
      <p className={className} {...props}>
        {children}
      </p>
    )
  }
}

// Custom code component that uses our theme system
function createCodeComponent(codeTheme: string, size: MarkdownSize, styles: typeof sizeStyles.md, isStreaming: boolean = false) {
  return function CodeComponent({ className, children, node, ...props }: any) {
    const match = /language-(\w+)/.exec(className || "")
    const language = match ? match[1] : undefined
    const codeContent = String(children)

    // Check if this is a code block (has language) or inline code
    // Streamdown wraps code blocks in <pre><code>, inline code is just <code>
    const isCodeBlock = language || (codeContent.includes("\n") && codeContent.length > 100)

    if (isCodeBlock) {
      // Route mermaid blocks to MermaidBlock component
      if (language === "mermaid") {
        // Pass isStreaming to MermaidBlock
        // When streaming, MermaidBlock shows a placeholder instead of trying to render
        return <MermaidBlock code={codeContent.replace(/\n$/, "")} size={size} isStreaming={isStreaming} />
      }

      return (
        <CodeBlock
          language={language}
          themeId={codeTheme}
          size={size}
        >
          {codeContent.replace(/\n$/, "")}
        </CodeBlock>
      )
    }

    // Inline code
    return <InlineCode className={styles.inlineCode} text={codeContent}>{children}</InlineCode>
  }
}

export const ChatMarkdownRenderer = memo(function ChatMarkdownRenderer({
  content,
  size = "md",
  className,
  isStreaming = false,
}: ChatMarkdownRendererProps) {
  const codeTheme = useCodeTheme()
  const styles = sizeStyles[size]

  // Process content - strip emojis
  const processedContent = useMemo(() => stripEmojis(joinImageLines(content)), [content])

  // Memoize components object to prevent re-renders
  // This is critical for Streamdown's block-level memoization to work
  const components = useMemo(
    () => ({
      h1: ({ children, ...props }: any) => (
        <h1 className={styles.h1} {...props}>
          {children}
        </h1>
      ),
      h2: ({ children, ...props }: any) => (
        <h2 className={styles.h2} {...props}>
          {children}
        </h2>
      ),
      h3: ({ children, ...props }: any) => (
        <h3 className={styles.h3} {...props}>
          {children}
        </h3>
      ),
      h4: ({ children, ...props }: any) => (
        <h4 className={styles.h4} {...props}>
          {children}
        </h4>
      ),
      h5: ({ children, ...props }: any) => (
        <h5 className={styles.h5} {...props}>
          {children}
        </h5>
      ),
      h6: ({ children, ...props }: any) => (
        <h6 className={styles.h6} {...props}>
          {children}
        </h6>
      ),
      p: createParagraph(styles.p),
      ul: ({ children, ...props }: any) => (
        <ul className={styles.ul} {...props}>
          {children}
        </ul>
      ),
      ol: ({ children, ...props }: any) => (
        <ol className={styles.ol} {...props}>
          {children}
        </ol>
      ),
      li: ({ children, ...props }: any) => (
        <li className={styles.li} {...props}>
          {children}
        </li>
      ),
      a: MarkdownLink,
      "chat-path": ChatPathText,
      img: MarkdownImage,
      strong: ({ children, ...props }: any) => (
        <strong className="font-medium text-foreground" {...props}>
          {children}
        </strong>
      ),
      em: ({ children, ...props }: any) => (
        <em className="italic" {...props}>
          {children}
        </em>
      ),
      blockquote: ({ children, ...props }: any) => (
        <blockquote className={styles.blockquote} {...props}>
          {children}
        </blockquote>
      ),
      hr: ({ ...props }: any) => <hr className={styles.hr} {...props} />,
      table: ({ children, ...props }: any) => (
        <div className="overflow-x-auto rounded-lg border border-hairline overflow-hidden">
          <table className={cn(styles.table, "border-collapse")} {...props}>
            {children}
          </table>
        </div>
      ),
      thead: ({ children, ...props }: any) => (
        <thead className={styles.thead} {...props}>
          {children}
        </thead>
      ),
      tbody: ({ children, ...props }: any) => (
        <tbody className={styles.tbody} {...props}>
          {children}
        </tbody>
      ),
      tr: ({ children, ...props }: any) => (
        <tr className={styles.tr} {...props}>
          {children}
        </tr>
      ),
      th: ({ children, ...props }: any) => (
        <th className={styles.th} {...props}>
          {children}
        </th>
      ),
      td: ({ children, ...props }: any) => (
        <td className={styles.td} {...props}>
          {children}
        </td>
      ),
      pre: ({ children }: any) => <>{children}</>,
      code: createCodeComponent(codeTheme, size, styles, isStreaming),
    }),
    [styles, codeTheme, size, isStreaming],
  )

  return (
    <div
      className={cn(
        "prose prose-sm max-w-none dark:prose-invert prose-code:before:content-none prose-code:after:content-none",
        // Reset prose margins - block rhythm (12px) comes from space-y-3
        "prose-p:my-0 prose-ul:my-0 prose-ol:my-0 prose-li:my-0",
        // Reset prose hr margins - we use our own
        "prose-hr:my-0",
        // Reset prose table margins
        "prose-table:my-0",
        // Fix for p inside li - make it inline so numbered list items don't break
        "[&_li>p]:inline [&_li>p]:mb-0",
        // Prevent horizontal overflow on mobile
        "overflow-hidden break-words",
        className,
      )}
    >
      <Streamdown
        mode="streaming"
        className="space-y-3"
        components={components}
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={CHAT_REHYPE_PLUGINS}
        isAnimating={isStreaming}
        parseIncompleteMarkdown={isStreaming}
        controls={false}
      >
        {processedContent}
      </Streamdown>
    </div>
  )
})

// Convenience exports for specific use cases
export const CompactMarkdownRenderer = memo(function CompactMarkdownRenderer({
  content,
  className,
}: {
  content: string
  className?: string
}) {
  return (
    <ChatMarkdownRenderer
      content={content}
      size="sm"
      className={className}
    />
  )
})

export const FullscreenMarkdownRenderer = memo(
  function FullscreenMarkdownRenderer({
    content,
    className,
  }: {
    content: string
    className?: string
  }) {
    return (
      <ChatMarkdownRenderer
        content={content}
        size="lg"
        className={className}
      />
    )
  },
)

// ============================================================================
// MEMOIZED MARKDOWN - Block-level memoization for streaming performance
// ============================================================================
// This is the KEY optimization for streaming performance!
// Instead of re-rendering the entire markdown on each chunk, we:
// 1. Parse markdown into discrete blocks (paragraphs, headers, code blocks, etc.)
// 2. Memoize each block individually with content-based keys
// 3. Only the last (incomplete) block re-renders during streaming
//
// Streamdown's internal memoization only works within a single render pass.
// When the parent component re-renders (due to atom update), Streamdown
// re-renders all blocks. This external block-level memoization prevents that.

// Simple hash function for content-based keys
// Using djb2 algorithm - fast and good distribution
function hashString(str: string): string {
  let hash = 5381
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) ^ str.charCodeAt(i)
  }
  // Convert to unsigned 32-bit and then to base36 for shorter keys
  return (hash >>> 0).toString(36)
}

interface ParsedBlock {
  content: string
  // Stable key based on: content hash + occurrence index
  key: string
}

function parseIntoBlocks(markdown: string): ParsedBlock[] {
  try {
    // Use Streamdown's built-in parser for consistency
    const blocks = parseMarkdownIntoBlocks(markdown)
    // Track occurrences of each content hash to handle duplicates
    const seen = new Map<string, number>()
    return blocks.map((content) => {
      const baseKey = hashString(content)
      const occurrence = seen.get(baseKey) ?? 0
      seen.set(baseKey, occurrence + 1)
      const key = occurrence > 0 ? `${baseKey}-${occurrence}` : baseKey
      return { content, key }
    })
  } catch {
    // Fallback: return entire content as single block
    return [{ content: markdown, key: `fallback-${hashString(markdown)}` }]
  }
}

// Individual block - only re-renders when its content changes
const MemoizedMarkdownBlock = memo(
  function MemoizedMarkdownBlock({
    content,
    size,
    className,
    codeTheme,
  }: {
    content: string
    size: MarkdownSize
    className?: string
    codeTheme: string
  }) {
    // Don't render empty blocks
    if (!content.trim()) return null

    const styles = sizeStyles[size]

    // Memoize components object - critical for preventing re-renders
    const components = useMemo(
      () => ({
        h1: ({ children, ...props }: any) => (
          <h1 className={styles.h1} {...props}>
            {children}
          </h1>
        ),
        h2: ({ children, ...props }: any) => (
          <h2 className={styles.h2} {...props}>
            {children}
          </h2>
        ),
        h3: ({ children, ...props }: any) => (
          <h3 className={styles.h3} {...props}>
            {children}
          </h3>
        ),
        h4: ({ children, ...props }: any) => (
          <h4 className={styles.h4} {...props}>
            {children}
          </h4>
        ),
        h5: ({ children, ...props }: any) => (
          <h5 className={styles.h5} {...props}>
            {children}
          </h5>
        ),
        h6: ({ children, ...props }: any) => (
          <h6 className={styles.h6} {...props}>
            {children}
          </h6>
        ),
        p: createParagraph(styles.p),
        ul: ({ children, ...props }: any) => (
          <ul className={styles.ul} {...props}>
            {children}
          </ul>
        ),
        ol: ({ children, ...props }: any) => (
          <ol className={styles.ol} {...props}>
            {children}
          </ol>
        ),
        li: ({ children, ...props }: any) => (
          <li className={styles.li} {...props}>
            {children}
          </li>
        ),
        a: MarkdownLink,
      "chat-path": ChatPathText,
        img: MarkdownImage,
        strong: ({ children, ...props }: any) => (
          <strong className="font-medium text-foreground" {...props}>
            {children}
          </strong>
        ),
        em: ({ children, ...props }: any) => (
          <em className="italic" {...props}>
            {children}
          </em>
        ),
        blockquote: ({ children, ...props }: any) => (
          <blockquote className={styles.blockquote} {...props}>
            {children}
          </blockquote>
        ),
        hr: ({ ...props }: any) => <hr className={styles.hr} {...props} />,
        table: ({ children, ...props }: any) => (
          <div className="overflow-x-auto rounded-lg border border-hairline overflow-hidden">
            <table className={cn(styles.table, "border-collapse")} {...props}>
              {children}
            </table>
          </div>
        ),
        thead: ({ children, ...props }: any) => (
          <thead className={styles.thead} {...props}>
            {children}
          </thead>
        ),
        tbody: ({ children, ...props }: any) => (
          <tbody className={styles.tbody} {...props}>
            {children}
          </tbody>
        ),
        tr: ({ children, ...props }: any) => (
          <tr className={styles.tr} {...props}>
            {children}
          </tr>
        ),
        th: ({ children, ...props }: any) => (
          <th className={styles.th} {...props}>
            {children}
          </th>
        ),
        td: ({ children, ...props }: any) => (
          <td className={styles.td} {...props}>
            {children}
          </td>
        ),
        pre: ({ children }: any) => <>{children}</>,
        code: createCodeComponent(codeTheme, size, styles),
      }),
      [styles, codeTheme, size],
    )

    return (
      <Streamdown
        mode="static"
        components={components}
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={CHAT_REHYPE_PLUGINS}
        controls={false}
      >
        {joinImageLines(content)}
      </Streamdown>
    )
  },
  (prevProps, nextProps) => {
    // Only re-render if content or styling actually changed
    return (
      prevProps.content === nextProps.content &&
      prevProps.size === nextProps.size &&
      prevProps.className === nextProps.className &&
      prevProps.codeTheme === nextProps.codeTheme
    )
  },
)

MemoizedMarkdownBlock.displayName = "MemoizedMarkdownBlock"

// Main memoized markdown component - splits into blocks and memoizes each
export const MemoizedMarkdown = memo(
  function MemoizedMarkdown({
    content,
    id,
    size = "sm",
    className,
  }: {
    content: string
    id: string
    size?: MarkdownSize
    className?: string
  }) {
    const codeTheme = useCodeTheme()

    // Pre-process content - strip emojis
    const processedContent = useMemo(() => stripEmojis(joinImageLines(content)), [content])

    // Split into blocks - this recalculates when content changes,
    // but each block is individually memoized with content-based keys
    const blocks = useMemo(
      () => parseIntoBlocks(processedContent),
      [processedContent],
    )

    return (
      <div
        className={cn(
          "prose prose-sm max-w-none dark:prose-invert prose-code:before:content-none prose-code:after:content-none",
          "prose-p:my-0 prose-ul:my-0 prose-ol:my-0 prose-li:my-0",
          "prose-hr:my-0",
          "prose-table:my-0",
          "[&_li>p]:inline [&_li>p]:mb-0",
          "overflow-hidden break-words",
          // 12px between response blocks (each block is its own Streamdown wrapper)
          "space-y-3",
          className,
        )}
      >
        {blocks.map((block) => (
          <MemoizedMarkdownBlock
            key={`${id}-${block.key}`}
            content={block.content}
            size={size}
            className={className}
            codeTheme={codeTheme}
          />
        ))}
      </div>
    )
  },
)

MemoizedMarkdown.displayName = "MemoizedMarkdown"
