import { execFile } from "node:child_process"
import type { ExecutorAppWindow, NativeUiAdapter } from "./ui"

export const NATIVE_EXCLUDED_BUNDLES = ["com.apple.systempreferences", "com.apple.SecurityAgent", "com.apple.loginwindow", "com.apple.keychainaccess", "com.apple.CoreServicesUIAgent", "com.apple.AuthorizationHost"]

/** Quartz receives UTF-16 code units. Keep ordinary graphemes together and
 * never split a surrogate pair when an unusually long grapheme exceeds 20. */
export function unicodeInputChunks(text: string): string[] {
  const chunks: string[] = []
  let current = ""
  const append = (part: string) => {
    if (current.length + part.length > 20) { chunks.push(current); current = "" }
    current += part
  }
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    if (segment.length <= 20) append(segment)
    else for (const codePoint of segment) append(codePoint)
  }
  if (current) chunks.push(current)
  return chunks
}

/** Used by the native script itself immediately before every pointer post.
 * CGWindow order includes covering panels at every layer; unknown hit identity
 * fails closed. This deliberately rejects transparent/ambiguous overlays too. */
export function pointerRecipientAllowed(target: ExecutorAppWindow, point: { x: number; y: number }, inventory: ExecutorAppWindow[], front: { pid: number; bundleId: string }, ownPid: number, blocked: string[]): boolean {
  if (!target.pid || target.pid === ownPid || !target.bundleId || blocked.some(id => id.toLowerCase() === target.bundleId.toLowerCase()) || front.pid !== target.pid || front.bundleId !== target.bundleId) return false
  const hit = inventory.find(w => point.x >= w.x && point.y >= w.y && point.x < w.x + w.width && point.y < w.y + w.height)
  return !!hit && hit.id === target.id && hit.pid === target.pid && hit.bundleId === target.bundleId && hit.pid !== ownPid && !hit.ownProcess && !blocked.some(id => id.toLowerCase() === hit.bundleId.toLowerCase())
}

const inventoryScript = `function inventory() { const rows=ObjC.deepUnwrap($.CGWindowListCopyWindowInfo(17,0)); return rows.filter(w => (w.kCGWindowAlpha === undefined || w.kCGWindowAlpha > 0) && w.kCGWindowBounds.Width > 1 && w.kCGWindowBounds.Height > 1).map(w => { const a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(w.kCGWindowOwnerPID),b=w.kCGWindowBounds; return {id:w.kCGWindowNumber,pid:w.kCGWindowOwnerPID,bundleId:ObjC.unwrap(a.bundleIdentifier)||'',x:b.X,y:b.Y,width:b.Width,height:b.Height,layer:w.kCGWindowLayer,ownProcess:w.kCGWindowOwnerPID===OWN_PID}; }); }`
const runNative = (program: string, args: string[], signal?: AbortSignal): Promise<string> => new Promise((resolve, reject) => execFile(program, args, { signal, timeout: 15000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => error ? reject(new Error("Native UI operation failed")) : resolve(stdout)))

/** Quartz/AX only; no Apple Events or approval-prompt automation. Each process
 * is abortable when the local command/grant/handoff lease retires. */
export function createNativeMacUiAdapter(): NativeUiAdapter {
  const run = (body: string, signal?: AbortSignal) => runNative("/usr/bin/osascript", ["-l", "JavaScript", "-e", `ObjC.import('Cocoa'); ObjC.import('Quartz'); ObjC.import('ApplicationServices'); const OWN_PID=${process.pid}; ${inventoryScript} ${body}`], signal)
  const windows = async (signal?: AbortSignal): Promise<ExecutorAppWindow[]> => {
    const values: unknown = JSON.parse(await run("JSON.stringify(inventory());", signal))
    if (!Array.isArray(values) || values.length > 2048) throw new Error("Window inventory refused")
    return values.filter((w): w is ExecutorAppWindow => !!w && typeof w === "object" && Number.isSafeInteger(w.id) && Number.isSafeInteger(w.pid) && typeof w.bundleId === "string" && [w.x, w.y, w.width, w.height, w.layer].every(Number.isFinite))
  }
  const script = (window: ExecutorAppWindow) => `const target=${JSON.stringify(window)},blocked=${JSON.stringify(NATIVE_EXCLUDED_BUNDLES)}; const allowed=${pointerRecipientAllowed.toString()}; const apps=$.NSRunningApplication.runningApplicationsWithBundleIdentifier(target.bundleId); if(apps.count!==1) throw new Error('Target changed'); apps.objectAtIndex(0).activateWithOptions(2); delay(0.15); function front() {const a=$.NSWorkspace.sharedWorkspace.frontmostApplication; return {pid:a.processIdentifier,bundleId:ObjC.unwrap(a.bundleIdentifier)||''};} function verify() { const f=front(),rows=inventory(); if(f.pid!==target.pid||f.bundleId!==target.bundleId||target.pid===OWN_PID||blocked.some(b=>b.toLowerCase()===f.bundleId.toLowerCase())||!rows.some(w=>w.id===target.id&&w.pid===target.pid&&w.bundleId===target.bundleId)) throw new Error('Target changed'); const focused=Ref(),focusedPid=Ref(); if($.AXUIElementCopyAttributeValue($.AXUIElementCreateSystemWide(),$('AXFocusedApplication'),focused)!==0||$.AXUIElementGetPid(focused[0],focusedPid)!==0||focusedPid[0]!==target.pid) throw new Error('AX keyboard recipient changed'); } function pointerPost(event,x,y) { verify(); if(!allowed(target,{x:x,y:y},inventory(),front(),OWN_PID,blocked)) throw new Error('Overlay blocks target'); const hit=Ref(),pid=Ref(); if($.AXUIElementCopyElementAtPosition($.AXUIElementCreateSystemWide(),x,y,hit)!==0||$.AXUIElementGetPid(hit[0],pid)!==0||pid[0]!==target.pid) throw new Error('AX recipient unknown'); $.CGEventPost(0,event); } verify();`
  const input = async (window: ExecutorAppWindow, action: { op: string; args: Record<string, unknown> }, signal?: AbortSignal): Promise<unknown> => {
    if (signal?.aborted || !window.pid || window.pid === process.pid) throw new Error("Target unavailable")
    const args = action.args, keycodes: Record<string, number> = { return: 36, tab: 48, escape: 53, space: 49, backspace: 51, delete: 117, left: 123, right: 124, up: 126, down: 125, home: 115, end: 119, pageup: 116, pagedown: 121 }
    let body: string
    if (["ui.click", "ui.move", "ui.scroll"].includes(action.op)) {
      const x=Number(args.x),y=Number(args.y)
      if (!Number.isFinite(x)||!Number.isFinite(y)) throw new Error("Invalid point")
      const p=`$.CGPointMake(${x},${y})`
      if (action.op === "ui.click") body=`pointerPost($.CGEventCreateMouseEvent(null,1,${p},0),${x},${y});pointerPost($.CGEventCreateMouseEvent(null,2,${p},0),${x},${y});`
      else if (action.op === "ui.move") body=`pointerPost($.CGEventCreateMouseEvent(null,5,${p},0),${x},${y});`
      else body=`pointerPost($.CGEventCreateMouseEvent(null,5,${p},0),${x},${y});const wheel=$.CGEventCreateScrollWheelEvent(null,0,2,${Number(args.deltaY)},${Number(args.deltaX)});$.CGEventSetLocation(wheel,${p});pointerPost(wheel,${x},${y});`
      body += "JSON.stringify({performed:true});"
    } else if (action.op === "ui.type") body=`const chunks=${JSON.stringify(unicodeInputChunks(String(args.text)))};for(const part of chunks){verify();const data=$(part).dataUsingEncoding(0x94000100),down=$.CGEventCreateKeyboardEvent(null,0,true),up=$.CGEventCreateKeyboardEvent(null,0,false);$.CGEventKeyboardSetUnicodeString(down,part.length,data.bytes);$.CGEventKeyboardSetUnicodeString(up,part.length,data.bytes);verify();$.CGEventPost(0,down);verify();$.CGEventPost(0,up);}JSON.stringify({typed:true});`
    else if (action.op === "ui.key") {
      const code=keycodes[String(args.key)];if(code===undefined)throw new Error("Unknown key")
      const flags:Record<string,number>={command:1<<20,shift:1<<17,control:1<<18,option:1<<19},mask=((args.modifiers??[])as string[]).reduce((a,m)=>a|flags[m],0)
      body=`const down=$.CGEventCreateKeyboardEvent(null,${code},true),up=$.CGEventCreateKeyboardEvent(null,${code},false);$.CGEventSetFlags(down,${mask});$.CGEventSetFlags(up,${mask});verify();$.CGEventPost(0,down);verify();$.CGEventPost(0,up);JSON.stringify({pressed:true});`
    } else if (action.op === "ui.inspect") body=`const app=$.AXUIElementCreateApplication(target.pid);let count=0;function attr(e,k){const out=Ref();return $.AXUIElementCopyAttributeValue(e,$(k),out)===0?out[0]:null;}function text(e,k){const v=attr(e,k);if(!v)return '';try{return String(ObjC.unwrap(v)).slice(0,1000);}catch(e){return '';}}function visit(e,d){if(d>6||++count>500)return null;const role=text(e,'AXRole'),secure=role==='AXSecureTextField'||text(e,'AXSubrole')==='AXSecureTextField',node={role:role,title:text(e,'AXTitle'),description:text(e,'AXDescription')};if(!secure)node.value=text(e,'AXValue');const children=attr(e,'AXChildren');if(children){node.children=[];for(let i=0;i<Math.min(children.count,100)&&count<500;i++){const n=visit(children.objectAtIndex(i),d+1);if(n)node.children.push(n);}}return node;}JSON.stringify({tree:visit(app,0),truncated:count>=500});`
    else throw new Error("Unsupported UI operation")
    return JSON.parse(await run(`${script(window)} ${body}`,signal))
  }
  return {
    windows,
    input,
    click: async (window,x,y,signal) => { await input(window,{op:"ui.click",args:{x,y}},signal) },
    async screenshot(window,signal) {
      if(signal?.aborted)throw new Error("Capture aborted")
      if(window&&!(await windows(signal)).some(w=>w.id===window.id&&w.pid===window.pid&&w.bundleId===window.bundleId))throw new Error("Window changed")
      const {desktopCapturer}=await import("electron"),sources=await desktopCapturer.getSources({types:window?["window"]:["screen"],thumbnailSize:{width:1280,height:1280},fetchWindowIcons:false})
      if(signal?.aborted)throw new Error("Capture aborted")
      const source=window?sources.find(s=>s.id.startsWith(`window:${window.id}:`)):sources[0]
      if(!source||source.thumbnail.isEmpty())throw new Error("Capture unavailable")
      const image=source.thumbnail,resized=image.getSize().width>1280?image.resize({width:1280}):image
      return {bytes:resized.toJPEG(70),...resized.getSize()}
    },
  }
}
