import { test } from 'vitest'

declare const Hono: any

// Fixture only: the extractor must skip this file. The body never runs (test.skip).
test.skip('fixture', () => {
  const r = new Hono()
  r.get('/should-not-appear', (c: any) => c.json({}))
})
