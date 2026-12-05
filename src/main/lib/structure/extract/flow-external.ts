/**
 * Calls that leave the process: HTTP clients (`fetch`, axios, got, ky, `$fetch`, undici) and SDKs (`new Stripe(key)`).
 * Shared by the flow extractor and the links extractor so both produce the same services.
 */
import type * as T from "typescript"
import { serviceKey, slug } from "../../../../shared/structure"
import type { ExtractCtx } from "./types"

export interface ExternalCall {
  service: string
  /** Display name of the service: the host, the env var, or the package. */
  name: string
  serviceKind: "http" | "sdk"
  host?: string
  client: "fetch" | "axios" | "sdk" | "other"
  httpMethod?: string
  urlTemplate?: string
  hostKnown: boolean
  label: string
}

const HTTP_CLIENTS = new Set(["axios", "got", "ky", "$fetch", "ofetch", "undici", "request", "superagent"])
const HTTP_METHOD_NAMES = new Set(["get", "post", "put", "patch", "delete", "head", "request", "options"])
/** Packages whose `new X()` is infrastructure, not a service of its own. */
const SDK_DENY = [
  /^hono($|\/)/, /^@hono\//, /^zod($|\/)/, /^drizzle-orm($|\/)/, /^drizzle-kit/, /^node:/, /^typescript$/, /^@types\//,
  /^(pg|postgres|mysql2?|better-sqlite3|sqlite3|bun:sqlite|@libsql\/.*|@neondatabase\/.*|@vercel\/postgres)($|\/)/,
  /^(bullmq|bull|pg-boss|kafkajs|amqplib|events|eventemitter3|mitt)($|\/)/,
  /^(fs|path|url|util|stream|crypto|os|child_process|http|https|net|buffer)$/,
]

const hostOf = (url: string): string | null => {
  const m = /^https?:\/\/([^/:?#{]+)/i.exec(url.trim())
  return m ? m[1]!.toLowerCase() : null
}

export function makeExternal(ctx: ExtractCtx) {
  const { ts, ast, project } = ctx

  const methodOf = (opts: T.Node | undefined, fallback: string): string => {
    const v = opts ? project.constString(ast.objectProp(opts, "method")) : null
    return (v ?? fallback).toUpperCase()
  }

  /** The service and url info of a url template. Null when the host is neither literal nor an env value. */
  function serviceOfUrl(template: string | null, baseTemplate: string | null): { service: string; name: string; host?: string; hostKnown: boolean; url: string } | null {
    const url = template && !/^https?:\/\//i.test(template) && !template.startsWith("{") && baseTemplate ? `${baseTemplate.replace(/\/+$/, "")}/${template.replace(/^\/+/, "")}` : template
    if (!url) return null
    const host = hostOf(url)
    if (host) return { service: serviceKey(host), name: host, host, hostKnown: true, url }
    const env = /^\{\$([A-Za-z_]\w*)\}/.exec(url)
    if (env) return { service: serviceKey(env[1]!), name: env[1]!, hostKnown: false, url }
    return null
  }

  /** `X.create({baseURL})` / `X.extend(...)` behind an identifier. */
  function clientInstance(ident: T.Identifier): { client: string; base: string | null } | null {
    const d = project.resolveIdent(ident, ident.text)
    const init = d?.init && ast.unwrap(d.init)
    if (!init || !ts.isCallExpression(init)) return null
    const callee = ast.unwrap(init.expression)
    if (ts.isPropertyAccessExpression(callee) && /^(create|extend)$/.test(callee.name.text)) {
      const root = ast.unwrap(callee.expression)
      if (ts.isIdentifier(root) && HTTP_CLIENTS.has(root.text)) {
        const cfg = init.arguments[0]
        const base = cfg ? project.evalUrl(ast.objectProp(cfg, "baseURL") ?? ast.objectProp(cfg, "prefixUrl") ?? ast.objectProp(cfg, "baseUrl")) : null
        return { client: root.text, base }
      }
    }
    return null
  }

  /** The request an HTTP-client call makes: client, method, url template and the instance's base url. No host rules. */
  function requestOf(call: T.CallExpression): { client: ExternalCall["client"]; method: string; template: string | null; base: string | null } | null {
    const callee = ast.unwrap(call.expression)
    let client: ExternalCall["client"] = "other"
    let method = "GET"
    let urlArg: T.Node | undefined = call.arguments[0]
    let opts: T.Node | undefined = call.arguments[1]
    let base: string | null = null
    if (ts.isIdentifier(callee)) {
      if (callee.text === "fetch" || callee.text === "$fetch" || callee.text === "ofetch") {
        client = callee.text === "fetch" ? "fetch" : "other"
        method = methodOf(opts, "GET")
      } else if (HTTP_CLIENTS.has(callee.text) && !project.resolveIdent(callee, callee.text)?.fn) {
        // axios({ url, method }) / got(url, opts)
        const first = call.arguments[0] && ast.unwrap(call.arguments[0])
        client = callee.text === "axios" ? "axios" : "other"
        if (first && ts.isObjectLiteralExpression(first)) {
          urlArg = ast.objectProp(first, "url")
          method = methodOf(first, "GET")
          const b = project.evalUrl(ast.objectProp(first, "baseURL"))
          if (b) base = b
        } else method = methodOf(opts, "GET")
      } else {
        const inst = clientInstance(callee)
        if (!inst) return null
        client = inst.client === "axios" ? "axios" : "other"
        base = inst.base
        method = methodOf(opts, "GET")
      }
    } else if (ts.isPropertyAccessExpression(callee)) {
      const root = ast.unwrap(callee.expression)
      const name = callee.name.text
      if (ts.isPropertyAccessExpression(root) && root.name.text === "fetch" && /^(globalThis|window|self)$/.test(root.expression.getText())) return null
      if (ts.isIdentifier(root) && root.text === "globalThis" && name === "fetch") {
        method = methodOf(opts, "GET")
        client = "fetch"
      } else if (ts.isIdentifier(root) && HTTP_METHOD_NAMES.has(name)) {
        let inst: { client: string; base: string | null } | null = null
        if (HTTP_CLIENTS.has(root.text) && !project.resolveIdent(root, root.text)?.fn) inst = { client: root.text, base: null }
        else inst = clientInstance(root)
        if (!inst) return null
        client = inst.client === "axios" ? "axios" : "other"
        base = inst.base
        if (name === "request") {
          const first = call.arguments[0] && ast.unwrap(call.arguments[0])
          if (first && ts.isObjectLiteralExpression(first)) { urlArg = ast.objectProp(first, "url"); method = methodOf(first, "GET") }
          else method = methodOf(opts, "GET")
        } else if (root.text === "undici" && name === "request") method = methodOf(opts, "GET")
        else {
          method = name.toUpperCase()
          // axios.post(url, data, config) puts the config last; the url is still the first argument
          opts = undefined
        }
      } else return null
    } else return null
    if (!urlArg) return null
    return { client, method, template: project.evalUrl(urlArg), base }
  }

  function httpCall(call: T.CallExpression): ExternalCall | null {
    const req = requestOf(call)
    if (!req) return null
    const { client, method, template, base } = req
    const svc = serviceOfUrl(template, base)
    if (!svc) {
      const where = `${call.getSourceFile().fileName.split("/").slice(-3).join("/")}:${ast.lineOf(call)}`
      ctx.warn(`${where}: outgoing HTTP call with an unknown host, the step is not shown`)
      return null
    }
    return {
      service: svc.service, name: svc.name, serviceKind: "http", ...(svc.host ? { host: svc.host } : {}), client,
      httpMethod: method, urlTemplate: svc.url.slice(0, 300), hostKnown: svc.hostKnown,
      label: `${method} ${svc.name}`.slice(0, 160),
    }
  }

  /** `x.a.b(...)` where `x` is `new Ctor(...)` (or a factory returning one) and Ctor comes from an installed package. */
  function sdkCall(call: T.CallExpression): ExternalCall | null {
    const callee = ast.unwrap(call.expression)
    if (!ts.isPropertyAccessExpression(callee)) return null
    // the chain's root
    let root: T.Node = ast.unwrap(callee.expression)
    let hops = 0
    while (ts.isPropertyAccessExpression(root) && hops < 4) { root = ast.unwrap(root.expression); hops++ }
    let ctor: T.Identifier | null = null
    const ctorOfNew = (n: T.Node | undefined): T.Identifier | null => {
      const e = n && ast.unwrap(n)
      if (e && ts.isNewExpression(e)) { const c = ast.unwrap(e.expression); return ts.isIdentifier(c) ? c : null }
      return null
    }
    const fromIdent = (id: T.Identifier, depth: number): T.Identifier | null => {
      if (depth > 3) return null
      const d = project.resolveIdent(id, id.text)
      if (!d?.init) return null
      const init = ast.unwrap(d.init)
      const direct = ctorOfNew(init)
      if (direct) return direct
      if (ts.isIdentifier(init)) return fromIdent(init, depth + 1)
      if (ts.isCallExpression(init)) {
        const fc = ast.unwrap(init.expression)
        const fn = ts.isIdentifier(fc) ? project.resolveIdent(fc, fc.text)?.fn : undefined
        return fn ? factoryCtor(fn) : null
      }
      return null
    }
    const factoryCtor = (fn: T.FunctionLikeDeclaration): T.Identifier | null => {
      const body = fn.body
      if (!body) return null
      if (!ts.isBlock(body)) return ctorOfNew(body)
      for (const st of body.statements) {
        if (ts.isReturnStatement(st) && st.expression) {
          const e = ast.unwrap(st.expression)
          const direct = ctorOfNew(e)
          if (direct) return direct
          if (ts.isIdentifier(e)) return fromIdent(e, 1)
        }
      }
      return null
    }
    if (ts.isIdentifier(root)) ctor = fromIdent(root, 0)
    else if (ts.isCallExpression(root)) {
      const fc = ast.unwrap(root.expression)
      const fn = ts.isIdentifier(fc) ? project.resolveIdent(fc, fc.text)?.fn : undefined
      ctor = fn ? factoryCtor(fn) : null
    } else if (ts.isNewExpression(root)) ctor = ctorOfNew(root)
    if (!ctor) return null
    const file = ctor.getSourceFile().fileName
    const imp = project.importOf(file, ctor.text)
    if (!imp || imp.spec.startsWith(".") || project.isProjectSpec(file, imp.spec) || SDK_DENY.some((re) => re.test(imp.spec))) return null
    const pkg = imp.spec.startsWith("@") ? imp.spec.split("/").slice(0, 2).join("/") : imp.spec.split("/")[0]!
    const methodChain = (() => {
      const names: string[] = [callee.name.text]
      let n: T.Node = ast.unwrap(callee.expression)
      while (ts.isPropertyAccessExpression(n)) { names.unshift(n.name.text); n = ast.unwrap(n.expression) }
      return names.join(".")
    })()
    return {
      service: serviceKey(pkg), name: pkg, serviceKind: "sdk", client: "sdk", hostKnown: false,
      label: `${pkg} ${methodChain}`.slice(0, 160),
    }
  }

  /** The outgoing call of a call expression, if it is one (HTTP client first, then SDK). */
  function detect(call: T.CallExpression): ExternalCall | null {
    return httpCall(call) ?? sdkCall(call)
  }

  return { detect, httpCall, sdkCall, requestOf }
}

export type External = ReturnType<typeof makeExternal>
export { slug }
