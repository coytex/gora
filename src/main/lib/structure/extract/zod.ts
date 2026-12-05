/** Reads the fields of a zod schema expression statically: `z.object({...})`, identifiers (across files and packages), extend/merge/partial. */
import type * as T from "typescript"
import { STRUCTURE_LIMITS, type Field } from "../../../../shared/structure"
import type { ExtractCtx } from "./types"

interface ZSchema {
  isObject: boolean
  fields: Field[]
  inexact: boolean
  scalar?: string
  enumValues?: string[]
  optional?: boolean
  nullable?: boolean
}

export interface ZodRead {
  fields?: Field[]
  inexact: boolean
  schemaRef?: string
  /** Type of a non-object root (e.g. `uuid` for `z.string().uuid()`). */
  scalar?: string
}

const unknownSchema = (inexact = true): ZSchema => ({ isObject: false, fields: [], inexact, scalar: "unknown" })

export function readZodFields(expr: T.Node, _file: string, ctx: ExtractCtx): ZodRead {
  const root = schemaOf(expr, ctx, 0)
  const e = ctx.ast.unwrap(expr)
  const ts = ctx.ts
  const schemaRef = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) ? e.name.text : undefined
  const out: ZodRead = { inexact: root.inexact }
  if (schemaRef) out.schemaRef = schemaRef
  if (root.isObject) out.fields = root.fields.slice(0, STRUCTURE_LIMITS.fields)
  else if (root.scalar) out.scalar = root.scalar
  return out
}

function objectFields(obj: T.ObjectLiteralExpression, ctx: ExtractCtx, depth: number): { fields: Field[]; inexact: boolean } {
  const ts = ctx.ts
  const fields: Field[] = []
  let inexact = false
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p)) {
      const name = ctx.ast.propKey(p.name)
      if (name === null) { inexact = true; continue }
      fields.push(fieldOf(name, p.initializer, ctx, depth))
    } else if (ts.isShorthandPropertyAssignment(p)) {
      fields.push(fieldOf(p.name.text, p.name, ctx, depth))
    } else if (ts.isSpreadAssignment(p)) {
      const spread = spreadFields(p.expression, ctx, depth)
      if (spread) fields.push(...spread.fields), (inexact ||= spread.inexact)
      else inexact = true
    } else inexact = true
  }
  return { fields, inexact }
}

/** `...Base.shape` or `...shapeConst`. */
function spreadFields(expr: T.Expression, ctx: ExtractCtx, depth: number): { fields: Field[]; inexact: boolean } | null {
  const ts = ctx.ts
  const e = ctx.ast.unwrap(expr)
  if (ts.isPropertyAccessExpression(e) && e.name.text === "shape") {
    const s = schemaOf(e.expression, ctx, depth + 1)
    return s.isObject ? { fields: s.fields, inexact: s.inexact } : null
  }
  if (ts.isIdentifier(e) && depth < 8) {
    const d = ctx.project.resolveIdent(e, e.text)
    const init = d?.init && ctx.ast.unwrap(d.init)
    if (init && ts.isObjectLiteralExpression(init)) return objectFields(init, ctx, depth + 1)
  }
  return null
}

function fieldOf(name: string, expr: T.Expression, ctx: ExtractCtx, depth: number): Field {
  const s = schemaOf(expr, ctx, depth + 1)
  const field: Field = { name: name.slice(0, 120) || "?", type: s.isObject ? "object" : s.scalar ?? "unknown" }
  if (s.optional) field.optional = true
  if (s.nullable) field.nullable = true
  if (s.enumValues?.length) field.enum = s.enumValues.slice(0, 50)
  return field
}

const TYPE_OF_CTOR: Record<string, string> = {
  string: "string", number: "number", boolean: "boolean", bigint: "number", date: "date", uuid: "uuid", email: "string", url: "string",
  cuid: "string", cuid2: "string", ulid: "string", nanoid: "string", ip: "string", ipv4: "string", ipv6: "string", jwt: "string",
  iso: "string", literal: "string", int: "number", symbol: "unknown", any: "unknown", unknown: "unknown", never: "unknown",
  record: "object", map: "object", set: "array", tuple: "array", file: "object", custom: "unknown", instanceof: "object",
}

function applyModifier(s: ZSchema, name: string, args: T.NodeArray<T.Expression>, ctx: ExtractCtx, depth: number): ZSchema {
  const ts = ctx.ts
  switch (name) {
    case "optional": case "default": case "catch": return { ...s, optional: true }
    case "nullable": return { ...s, nullable: true }
    case "nullish": return { ...s, optional: true, nullable: true }
    case "uuid": case "guid": return s.scalar === "string" ? { ...s, scalar: "uuid" } : s
    case "datetime": return s.scalar === "string" ? { ...s, scalar: "timestamp" } : s
    case "array": return { isObject: false, fields: [], inexact: false, scalar: "array", optional: s.optional, nullable: s.nullable }
    case "partial": return s.isObject ? { ...s, fields: s.fields.map((f) => ({ ...f, optional: true })) } : s
    case "required": return s.isObject ? { ...s, fields: s.fields.map((f) => { const { optional: _o, ...rest } = f; return rest }) } : s
    case "extend": case "safeExtend": {
      const arg = args[0] && ctx.ast.unwrap(args[0])
      if (!s.isObject) return s
      if (arg && ts.isObjectLiteralExpression(arg)) {
        const add = objectFields(arg, ctx, depth + 1)
        const byName = new Map(s.fields.map((f) => [f.name, f]))
        for (const f of add.fields) byName.set(f.name, f)
        return { ...s, fields: [...byName.values()], inexact: s.inexact || add.inexact }
      }
      return { ...s, inexact: true }
    }
    case "merge": {
      if (!s.isObject || !args[0]) return { ...s, inexact: true }
      const other = schemaOf(args[0], ctx, depth + 1)
      if (!other.isObject) return { ...s, inexact: true }
      const byName = new Map(s.fields.map((f) => [f.name, f]))
      for (const f of other.fields) byName.set(f.name, f)
      return { ...s, fields: [...byName.values()], inexact: s.inexact || other.inexact }
    }
    case "pick": case "omit": {
      // Reported as inexact on purpose: the key set is applied when it is a literal, but the list is a derivation.
      const arg = args[0] && ctx.ast.unwrap(args[0])
      if (!s.isObject) return { ...s, inexact: true }
      if (arg && ts.isObjectLiteralExpression(arg)) {
        const keys = new Set(arg.properties.flatMap((p) => (ts.isPropertyAssignment(p) ? [ctx.ast.propKey(p.name)] : ts.isShorthandPropertyAssignment(p) ? [p.name.text] : [])).filter((k): k is string => k !== null))
        return { ...s, inexact: true, fields: s.fields.filter((f) => (name === "pick" ? keys.has(f.name) : !keys.has(f.name))) }
      }
      return { ...s, inexact: true }
    }
    default: return s // strict, passthrough, strip, refine, superRefine, describe, brand, transform, min, max, int, ...
  }
}

function schemaOf(expr: T.Node, ctx: ExtractCtx, depth: number): ZSchema {
  if (depth > 10) return unknownSchema()
  const ts = ctx.ts
  const { base, calls } = ctx.ast.chainOf(expr)
  let s: ZSchema
  let from = 0
  if (calls.length === 0 || (base && !isZodBase(base, ctx))) {
    // a reference to another schema, possibly followed by modifiers
    const ref = base
    if (!ref) return unknownSchema()
    if (ts.isIdentifier(ref) || ts.isPropertyAccessExpression(ref)) {
      const d = ctx.project.resolveExpr(ref)
      if (d?.init) s = { ...schemaOf(d.init, ctx, depth + 1) }
      else s = unknownSchema()
    } else s = unknownSchema()
  } else {
    const first = calls[0]!
    if (first.ident) return unknownSchema() // createInsertSchema(table), someFactory(...)
    from = 1
    const ctor = first.name
    const coerce = !!base && ctx.ast.unwrap(base).getText().endsWith("coerce")
    if (ctor === "object" || ctor === "strictObject" || ctor === "looseObject") {
      const arg = first.args[0] && ctx.ast.unwrap(first.args[0])
      if (arg && ts.isObjectLiteralExpression(arg)) {
        const o = objectFields(arg, ctx, depth + 1)
        s = { isObject: true, fields: o.fields, inexact: o.inexact }
      } else s = { isObject: true, fields: [], inexact: true }
    } else if (ctor === "enum" || ctor === "nativeEnum") {
      const arg = first.args[0] && ctx.ast.unwrap(first.args[0])
      const values = arg && ts.isArrayLiteralExpression(arg) ? arg.elements.map((e) => ctx.project.constString(e)).filter((v): v is string => v !== null) : []
      s = { isObject: false, fields: [], inexact: false, scalar: "enum", enumValues: values }
    } else if (ctor === "array") {
      s = { isObject: false, fields: [], inexact: false, scalar: "array" }
    } else if (ctor === "union" || ctor === "discriminatedUnion" || ctor === "intersection" || ctor === "lazy" || ctor === "preprocess" || ctor === "pipe") {
      s = unknownSchema(false)
    } else if (ctor === "optional" || ctor === "nullable") {
      const inner = first.args[0] ? schemaOf(first.args[0], ctx, depth + 1) : unknownSchema()
      s = ctor === "optional" ? { ...inner, optional: true } : { ...inner, nullable: true }
    } else {
      s = { isObject: false, fields: [], inexact: false, scalar: TYPE_OF_CTOR[ctor] ?? "unknown" }
    }
    void coerce
  }
  for (const call of calls.slice(from)) s = applyModifier(s, call.name, call.args, ctx, depth)
  return s
}

function isZodBase(base: T.Expression, ctx: ExtractCtx): boolean {
  const ts = ctx.ts
  const b = ctx.ast.unwrap(base)
  if (ts.isIdentifier(b)) return b.text === "z" || b.text === "zod"
  if (ts.isPropertyAccessExpression(b)) {
    if (b.name.text === "coerce" || b.name.text === "iso") return isZodBase(b.expression, ctx)
    return false
  }
  return false
}
