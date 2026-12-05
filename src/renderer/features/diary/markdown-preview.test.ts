import { describe, expect, it } from 'vitest'
import { safeMarkdownUrl } from './markdown-url'
describe('Markdown URL boundaries', () => {
  it('rejects executable and obfuscated schemes', () => {
    for(const value of ['javascript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,<script>', '//host/script', '\\host\\share']) expect(safeMarkdownUrl(value)).toBe('')
  })
  it('permits portable images and ordinary links', () => {
    expect(safeMarkdownUrl('assets/image.png',true)).toBe('assets/image.png')
    expect(safeMarkdownUrl('https://example.com')).toBe('https://example.com')
    expect(safeMarkdownUrl('file:///tmp/image.png',true)).toBe('file:///tmp/image.png')
    expect(safeMarkdownUrl('file:///tmp/image.png')).toBe('')
  })
})
