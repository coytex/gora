/**
 * Queues and events: BullMQ, pg-boss, kafkajs, amqplib and EventEmitter-like publishers and consumers.
 * The name must be a constant string, otherwise nothing is reported (a warning is kept).
 */
import type * as T from "typescript"
import { queueKey } from "../../../../shared/structure"
import type { ExtractCtx, FnLike } from "./types"
import { toPosix } from "./walk"
import { relative } from "node:path"

export type QueueKind = "queue" | "topic" | "event"

export interface QueueRef {
  queue: string
  name: string
  queueKind: QueueKind
  label: string
}

export interface ConsumerRef extends QueueRef {
  node: T.Node
  fn: FnLike | null
  file: string
}

export function makeQueue(ctx: ExtractCtx) {
  const { ts, ast, project } = ctx
  const rel = (file: string) => toPosix(relative(ctx.root, file))
  const warnAt = (node: T.Node, message: string) => ctx.warn(`${rel(node.getSourceFile().fileName)}:${ast.lineOf(node)}: ${message}`)

  /** What an identifier was initialised with: the constructor name (`Queue`, `PgBoss`...) and its arguments, or a method call root. */
  function originOf(expr: T.Node, depth = 0): { ctor?: string; args?: readonly T.Expression[]; callName?: string; callBase?: T.Node } | null {
    if (depth > 3) return null
    const e = ast.unwrap(expr)
    if (ts.isNewExpression(e)) {
      const c = ast.unwrap(e.expression)
      const name = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : ""
      return name ? { ctor: name, args: e.arguments ? [...e.arguments] : [] } : null
    }
    if (ts.isIdentifier(e)) {
      const d = project.resolveIdent(e, e.text)
      return d?.init ? originOf(d.init, depth + 1) : null
    }
    if (ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword) return null
    if (ts.isCallExpression(e)) {
      const callee = ast.unwrap(e.expression)
      if (ts.isPropertyAccessExpression(callee)) return { callName: callee.name.text, callBase: callee.expression }
      if (ts.isIdentifier(callee)) {
        if (callee.text === "mitt") return { ctor: "mitt", args: [] }
        const fn = project.resolveIdent(callee, callee.text)?.fn
        const body = fn && (fn as T.FunctionLikeDeclaration).body
        if (body) {
          const ret = ts.isBlock(body) ? body.statements.find((s): s is T.ReturnStatement => ts.isReturnStatement(s) && !!s.expression)?.expression : body
          if (ret) return originOf(ret, depth + 1)
        }
      }
    }
    return null
  }

  const receiverRoot = (callee: T.PropertyAccessExpression): T.Node => ast.unwrap(callee.expression)

  const mk = (name: string, queueKind: QueueKind, verb: string): QueueRef => ({ queue: queueKey(name), name, queueKind, label: `${verb} ${name}`.slice(0, 160) })

  /** A publish call: `q.add(..)` (BullMQ), `boss.send('n')`, `producer.send({topic})`, `ch.sendToQueue('q')`, `ch.publish(ex, key)`, `emitter.emit('e')`. */
  function publish(call: T.CallExpression): QueueRef | null {
    const callee = ast.unwrap(call.expression)
    if (!ts.isPropertyAccessExpression(callee)) return null
    const method = callee.name.text
    if (method === "sendToQueue") {
      const name = project.constString(call.arguments[0])
      if (name) return mk(name, "queue", "publish")
      warnAt(call, "queue name is not a constant, the publish is not shown")
      return null
    }
    if (method === "publish" && call.arguments.length >= 2) {
      const key = project.constString(call.arguments[1]) || project.constString(call.arguments[0])
      const origin = originOf(receiverRoot(callee))
      if (key && (!origin?.ctor || /Boss/.test(origin.ctor) === false)) return mk(key, "queue", "publish")
    }
    if (!/^(add|addBulk|send|publish|emit)$/.test(method)) return null
    const root = receiverRoot(callee)
    if (!ts.isIdentifier(root) && !ts.isPropertyAccessExpression(root)) return null
    const origin = originOf(root)
    if (!origin) return null
    if (origin.ctor === "Queue" && (method === "add" || method === "addBulk")) {
      const name = project.constString(origin.args?.[0])
      if (name) return mk(name, "queue", "publish")
      warnAt(call, "queue name is not a constant, the publish is not shown")
      return null
    }
    if (origin.ctor === "PgBoss" && (method === "send" || method === "publish")) {
      const name = project.constString(call.arguments[0])
      if (name) return mk(name, "queue", "publish")
      warnAt(call, "queue name is not a constant, the publish is not shown")
      return null
    }
    if (method === "send" && origin.callName === "producer") {
      const topic = project.constString(ast.objectProp(call.arguments[0], "topic"))
      if (topic) return mk(topic, "topic", "publish")
      warnAt(call, "kafka topic is not a constant, the publish is not shown")
      return null
    }
    if (method === "emit" && (origin.ctor === "EventEmitter" || origin.ctor === "mitt")) {
      const name = project.constString(call.arguments[0])
      if (name) return mk(name, "event", "emit")
      return null
    }
    return null
  }

  /** A consumer registration: `new Worker('n', fn)`, `boss.work('n', fn)`, `ch.consume('q', fn)`, `emitter.on('e', fn)`, kafka `subscribe({topic})`. */
  function consumer(node: T.CallExpression | T.NewExpression): ConsumerRef | null {
    const file = node.getSourceFile().fileName
    const fnOf = (arg: T.Node | undefined): FnLike | null => {
      if (!arg) return null
      const direct = ast.fnOfExpr(arg)
      if (direct) return direct
      const e = ast.unwrap(arg)
      if (ts.isIdentifier(e)) return project.resolveIdent(e, e.text)?.fn ?? null
      return null
    }
    if (ts.isNewExpression(node)) {
      const c = ast.unwrap(node.expression)
      if (ts.isIdentifier(c) && c.text === "Worker" && node.arguments?.[0]) {
        const name = project.constString(node.arguments[0])
        if (!name) return null
        return { ...mk(name, "queue", "consume"), node, fn: fnOf(node.arguments[1]), file }
      }
      return null
    }
    const callee = ast.unwrap(node.expression)
    if (!ts.isPropertyAccessExpression(callee)) return null
    const method = callee.name.text
    if (method === "work" && node.arguments.length >= 2) {
      const origin = originOf(receiverRoot(callee))
      const name = project.constString(node.arguments[0])
      if (name && origin?.ctor === "PgBoss") return { ...mk(name, "queue", "consume"), node, fn: fnOf(node.arguments[node.arguments.length - 1]), file }
    }
    if (method === "consume" && node.arguments.length >= 2) {
      const name = project.constString(node.arguments[0])
      if (name) return { ...mk(name, "queue", "consume"), node, fn: fnOf(node.arguments[1]), file }
    }
    if (method === "on" && node.arguments.length >= 2) {
      const origin = originOf(receiverRoot(callee))
      const name = project.constString(node.arguments[0])
      if (name && (origin?.ctor === "EventEmitter" || origin?.ctor === "mitt")) return { ...mk(name, "event", "consume"), node, fn: fnOf(node.arguments[1]), file }
    }
    if (method === "subscribe" && node.arguments[0]) {
      const topic = project.constString(ast.objectProp(node.arguments[0], "topic"))
      if (topic) return { ...mk(topic, "topic", "consume"), node, fn: null, file }
    }
    return null
  }

  /** Every consumer registration in the project (each file is scanned once; files without queue words are skipped). */
  function scanConsumers(): ConsumerRef[] {
    const out: ConsumerRef[] = []
    for (const [, sf] of project.files) {
      if (ctx.expired()) break
      if (!/\b(EventEmitter|mitt|Worker|PgBoss)\b|\.consume\(|\.subscribe\(/.test(sf.text)) continue
      ast.walk(sf, (n) => {
        if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
          const c = consumer(n)
          if (c) out.push(c)
        }
      })
    }
    return out
  }

  return { publish, consumer, scanConsumers }
}

export type QueueDetector = ReturnType<typeof makeQueue>
