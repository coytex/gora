import type { Context } from 'hono'
import type { z } from 'zod'

function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const res = schema.safeParse(data)
  if (!res.success) throw new Error('validation failed')
  return res.data
}

export function parseQuery<S extends z.ZodType>(c: Context, schema: S): z.output<S> {
  return parse(schema, c.req.query())
}

export async function parseJson<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    throw new Error('body must be JSON')
  }
  return parse(schema, body)
}

export function parseData<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  return parse(schema, data)
}
