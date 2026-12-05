/** The single definitions module of the `canvas` agent tool: both transports (Claude MCP and ACP/OpenAI) are built from it. */
import { z } from "zod"
import type { DesignRole } from "../../../shared/design"

export const CANVAS_TOOL_NAME = "canvas"

export const CANVAS_ACTIONS = ["draw", "set", "move", "delete", "dup", "align", "distribute", "fit", "component", "inst", "style", "var", "link", "bind", "get", "tokens", "check", "shot", "claim", "release", "batch"] as const
export type CanvasAction = (typeof CANVAS_ACTIONS)[number]
/** The small set for weak models: `key=value` pairs, a map instead of a picture, one-call repair. */
export const CANVAS_LITE_ACTIONS = ["draw", "set", "delete", "link", "get", "check", "shot"] as const

const GLOBAL_ONLY: readonly CanvasAction[] = ["var", "style", "component"]
/** What a role may call: a task agent draws and edits its own boards but does not change the shared tokens, styles and components. */
export const CANVAS_ROLE_ACTIONS: Record<DesignRole, readonly CanvasAction[]> = {
  orchestrator: CANVAS_ACTIONS,
  task: CANVAS_ACTIONS.filter((a) => !GLOBAL_ONLY.includes(a)),
}
export function canvasActionsFor(role: DesignRole, lite = false): readonly CanvasAction[] {
  const own = CANVAS_ROLE_ACTIONS[role]
  return lite ? own.filter((a) => (CANVAS_LITE_ACTIONS as readonly string[]).includes(a)) : own
}

// i18n-ignore: instructions for the model
export const CANVAS_TOOL_DESCRIPTION =
  "Draw and edit interface screens on the project's canvas (Схема, Экраны): boards of nodes in the Figma model. You write a compact scene, you get ids, what changed and what is wrong. " + // i18n-ignore
  "Scene: one line per node, indent = child: <type> [#id] [name] [\"text\"] [x,y] [WxH] [key=value]. Types: frame row col grid rect ellipse line text img group comp. " +
  "Keys: w=fill|hug|N h= gap= pad=16|v,h|t,r,b,l jc=start|center|end|between ai= wrap grow fill=#hex|$token|lin(90,#a,#b) stroke=#c/2/in r= op= shadow=0,4,12,#0003 font=PT Sans/700/20 c= ta= lines= icon=home go=screen:app/slug|back|url:.. anim=push-left bind=\"POST /api/x\" role= hide; any Figma field also works (layoutMode=HORIZONTAL), raw={json} as the way out. " +
  "Colours are tokens $bg $fg $muted $surface $border $accent $accentFg $danger (light and dark follow). A col child fills its width, a text wraps. " +
  // i18n-ignore: agent-facing text and Russian kit defaults, not interface text
  "Place kit components, do not build buttons from rects: comp Button label=\"..\" kind=secondary|ghost|danger; Input label value|placeholder error; Chip label on; ListRow title sub meta; Badge; Divider; Avatar; Icon icon=home c=; frames Card; Section title; AppBar title back actions=search,plus; TabBar items=home:Главная,user:Профиль active=0 (children go under a frame line). " +
  // i18n-ignore: agent-facing text and Russian kit defaults, not interface text
  "Actions: draw {scene, board?, into?}: a top frame line like `frame #login Вход 390x844 col pad=16 screen=screen:web/login` opens a new board (phone 390, web 1200); " +
  "set {items:[{id|sel, key=..}]} sel: #id .name type:TEXT role:button in:id; move {items:[{id,x,y,into,order}]}; delete; dup; align {ids,to:left|right|top|bottom|hcenter|vcenter}; distribute; fit {board,w,h}; component {id,name}; inst {component,into,props}; var {items:[{name,light,dark}]}; style; link {from,to,anim}; bind {ids,props:\"bind=..\"}; " +
  "get {board?, id?, format:scene|raw|map}; check {board?, fix:\"safe\"} (overflow, overlap, text size, touch 44, contrast, tokens, links); shot {board, marks:true} writes a PNG and returns its path: look at it; claim/release {ids}; batch {ops:[...]}. " +
  "dry:true writes nothing and shows the diff. A call is atomic: one bad line fails all, and every error comes back at once. Draw, shot, check, fix."

// i18n-ignore: instructions for the model
export const CANVAS_TOOL_DESCRIPTION_LITE =
  "Draw interface screens on the project's canvas. draw {scene}: one line per node, indent = child: <type> [#id] [\"text\"] [WxH] [key=value]; a top line `frame #login Вход 390x844 col pad=16` is a new screen. " + // i18n-ignore
  "Types: frame row col rect ellipse text img comp. Keys: w=fill|hug|N gap= pad= fill=#hex|$token r= font=PT Sans/700/20 c= go=screen:app/slug icon=home role=. Kit: comp Button label=\"..\"; Input label placeholder; ListRow title sub; Chip label; Card; AppBar title back; TabBar items=home:Главная,user:Профиль. " +
  "set {id, props:\"fill=$surface w=fill\"}; delete {id}; link {from, to}; get {board, format:map} lists nodes with their boxes; check {fix:\"safe\"} finds and repairs problems; shot {board} writes a PNG, returns its path."

const rec = z.record(z.string(), z.unknown())

/** The input shape; the same object is used by both transports. */
export const canvasToolShape: z.ZodRawShape = {
  action: z.enum(CANVAS_ACTIONS),
  /** A board: its id, its name or its screen key. */
  board: z.string().max(200).optional(),
  /** draw: the node the scene goes into (default: a new board, or the root of `board`). */
  into: z.string().max(120).optional(),
  scene: z.string().max(60_000).optional(),
  id: z.string().max(200).optional(),
  ids: z.array(z.string().max(200)).max(200).optional(),
  /** A selector instead of ids: `#id`, `.name`, `type:TEXT`, `role:button`, `in:id`, `text:part`, words are AND-ed. */
  sel: z.string().max(300).optional(),
  /** `key=value ...` (or an object) for set, link, bind, inst. */
  props: z.union([z.string().max(4000), rec]).optional(),
  /** Several targets at once: [{id|sel, ...keys}] (set, move, var, style, link, bind). */
  items: z.array(rec).max(200).optional(),
  /** batch: the calls to run in order, all or nothing. */
  ops: z.array(rec).max(60).optional(),
  to: z.string().max(300).optional(),
  from: z.union([z.string().max(200), z.array(z.string().max(200)).max(100)]).optional(),
  name: z.string().max(200).optional(),
  component: z.string().max(200).optional(),
  dry: z.boolean().optional(),
  /** The `rev` of the board you last saw: the call is refused if the board changed since. */
  base: z.string().max(40).optional(),
  format: z.enum(["scene", "raw", "map"]).optional(),
  fix: z.literal("safe").optional(),
  marks: z.boolean().optional(),
  theme: z.enum(["light", "dark"]).optional(),
  w: z.number().optional(),
  h: z.number().optional(),
  /** move: a place (x, y), a shift (dx, dy), a new parent (into) or a position among siblings (index, order). */
  x: z.union([z.number(), z.string().max(40)]).optional(),
  y: z.union([z.number(), z.string().max(40)]).optional(),
  dx: z.union([z.number(), z.string().max(40)]).optional(),
  dy: z.union([z.number(), z.string().max(40)]).optional(),
  index: z.union([z.number(), z.string().max(40)]).optional(),
  order: z.string().max(40).optional(),
}

const LITE_FIELDS = ["action", "board", "into", "scene", "id", "ids", "sel", "props", "to", "from", "format", "fix", "marks", "theme", "dry"] as const
export const canvasToolShapeLite: z.ZodRawShape = {
  ...Object.fromEntries(LITE_FIELDS.map((k) => [k, canvasToolShape[k]!])),
  action: z.enum(CANVAS_LITE_ACTIONS),
}
export const canvasShapeFor = (lite: boolean): z.ZodRawShape => (lite ? canvasToolShapeLite : canvasToolShape)
export const canvasDescriptionFor = (lite: boolean): string => (lite ? CANVAS_TOOL_DESCRIPTION_LITE : CANVAS_TOOL_DESCRIPTION)
