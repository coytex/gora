import { expect, it } from "vitest"
import { markdownHeadings, markdownLinks } from "./markdown-navigation"

it("ignores heading and wiki syntax in fenced and inline code", () => {
  const source = "# Заголовок\n[[Музыка|текст]] и `[[не ссылка]]`\n```md\n# Не заголовок\n[[код]]\n```\n## Припев"
  expect(markdownHeadings(source).map(h => h.text)).toEqual(["Заголовок", "Припев"])
  expect(markdownLinks(source).map(l => [l.target, l.label])).toEqual([["Музыка", "текст"]])
})
