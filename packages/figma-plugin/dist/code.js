"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __defProps = Object.defineProperties;
  var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
  var __getOwnPropSymbols = Object.getOwnPropertySymbols;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __propIsEnum = Object.prototype.propertyIsEnumerable;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __spreadValues = (a, b) => {
    for (var prop in b || (b = {}))
      if (__hasOwnProp.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    if (__getOwnPropSymbols)
      for (var prop of __getOwnPropSymbols(b)) {
        if (__propIsEnum.call(b, prop))
          __defNormalProp(a, prop, b[prop]);
      }
    return a;
  };
  var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));

  // src/protocol.ts
  var FORMAT = "gora-figma-export";
  var FORMAT_VERSION = 1;
  var LIMITS = {
    maxNodes: 15e4,
    maxPathBytesPerNode: 4e5,
    maxImageBytes: 24 * 1024 * 1024,
    maxImagesTotalBytes: 120 * 1024 * 1024,
    maxRenders: 60,
    maxRenderSide: 6e3,
    maxRendersTotalBytes: 60 * 1024 * 1024,
    maxUsedComponents: 400,
    /** A node count between two yields to Figma. */
    yieldEvery: 250,
    /** JSON text sent from the code half to the UI half in one message. */
    chunkChars: 2e6
  };
  var B64_MARK = "__GORA_B64__";

  // src/convert.ts
  var rgba = (c, alpha) => ({ r: c.r, g: c.g, b: c.b, a: typeof c.a === "number" ? c.a : alpha != null ? alpha : 1 });
  var round = (n, digits = 6) => {
    const k = 10 ** digits;
    return Math.round(n * k) / k;
  };
  var clean = (v) => typeof v === "number" ? round(v) : v;
  function gradientHandles(t) {
    const [[a, b, c], [d, e, f]] = t;
    const det = a * e - b * d;
    if (!det) return [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }];
    const ia = e / det, ib = -b / det, ic = (b * f - c * e) / det;
    const id = -d / det, ie = a / det, iff = (c * d - a * f) / det;
    const at = (x, y) => ({ x: round(ia * x + ib * y + ic), y: round(id * x + ie * y + iff) });
    return [at(0, 0.5), at(1, 0.5), at(0, 1)];
  }
  function convertPaint(p, images) {
    var _a;
    const out = { type: p.type };
    if (p.visible === false) out.visible = false;
    if (typeof p.opacity === "number" && p.opacity !== 1) out.opacity = round(p.opacity);
    if (p.blendMode && p.blendMode !== "NORMAL") out.blendMode = p.blendMode;
    if (p.boundVariables && Object.keys(p.boundVariables).length) out.boundVariables = p.boundVariables;
    if (p.type === "SOLID") {
      out.color = rgba(p.color, 1);
    } else if (typeof p.type === "string" && p.type.startsWith("GRADIENT_")) {
      out.gradientStops = ((_a = p.gradientStops) != null ? _a : []).map((s) => __spreadValues({ position: round(s.position), color: rgba(s.color) }, s.boundVariables ? { boundVariables: s.boundVariables } : {}));
      if (p.gradientTransform) {
        out.gradientHandlePositions = gradientHandles(p.gradientTransform);
        out.gradientTransform = p.gradientTransform;
      }
    } else if (p.type === "IMAGE") {
      if (p.imageHash) {
        out.imageRef = p.imageHash;
        images == null ? void 0 : images.add(p.imageHash);
      }
      out.scaleMode = p.scaleMode === "CROP" ? "STRETCH" : p.scaleMode;
      if (p.imageTransform) out.imageTransform = p.imageTransform;
      if (typeof p.scalingFactor === "number") out.scalingFactor = p.scalingFactor;
      if (typeof p.rotation === "number" && p.rotation) out.rotation = p.rotation;
      if (p.filters && Object.keys(p.filters).length) out.filters = p.filters;
    } else if (p.type === "VIDEO") {
      if (p.videoHash) out.videoHash = p.videoHash;
      out.scaleMode = p.scaleMode;
    }
    return out;
  }
  var convertPaints = (list, images) => Array.isArray(list) ? list.map((p) => convertPaint(p, images)) : void 0;
  function convertEffect(e) {
    const out = { type: e.type, visible: e.visible !== false };
    if (typeof e.radius === "number") out.radius = e.radius;
    if (e.color) out.color = rgba(e.color);
    if (e.offset) out.offset = { x: e.offset.x, y: e.offset.y };
    if (typeof e.spread === "number") out.spread = e.spread;
    if (e.blendMode) out.blendMode = e.blendMode;
    if (typeof e.showShadowBehindNode === "boolean") out.showShadowBehindNode = e.showShadowBehindNode;
    if (e.blurType) out.blurType = e.blurType;
    if (typeof e.startRadius === "number") out.startRadius = e.startRadius;
    if (e.startOffset) out.startOffset = e.startOffset;
    if (e.endOffset) out.endOffset = e.endOffset;
    if (e.boundVariables && Object.keys(e.boundVariables).length) out.boundVariables = e.boundVariables;
    return out;
  }
  function convertReaction(r) {
    if (!r || typeof r !== "object") return null;
    const actions = Array.isArray(r.actions) ? r.actions : r.action ? [r.action] : [];
    return { trigger: r.trigger ? __spreadValues({}, r.trigger) : null, actions: actions.filter(Boolean).map((a) => __spreadValues({}, a)) };
  }
  var WEIGHTS = [[/thin|hairline/i, 100], [/extra.?light|ultra.?light/i, 200], [/light/i, 300], [/medium/i, 500], [/semi.?bold|demi.?bold/i, 600], [/extra.?bold|ultra.?bold|heavy/i, 800], [/black/i, 900], [/bold/i, 700]];
  function weightOfStyle(style) {
    for (const [re, w] of WEIGHTS) if (re.test(style)) return w;
    return 400;
  }
  function typeStyleOf(f, images) {
    var _a;
    const s = {};
    if (f.fontName && typeof f.fontName === "object") {
      s.fontFamily = f.fontName.family;
      s.fontStyle = f.fontName.style;
      s.italic = /italic|oblique/i.test(String(f.fontName.style));
      s.fontPostScriptName = `${String(f.fontName.family).replace(/\s+/g, "")}-${String(f.fontName.style).replace(/\s+/g, "")}`;
    }
    if (typeof f.fontWeight === "number") s.fontWeight = f.fontWeight;
    else if ((_a = f.fontName) == null ? void 0 : _a.style) s.fontWeight = weightOfStyle(String(f.fontName.style));
    if (typeof f.fontSize === "number") s.fontSize = f.fontSize;
    if (f.textCase) s.textCase = f.textCase;
    if (f.textDecoration) s.textDecoration = f.textDecoration;
    const size = typeof f.fontSize === "number" ? f.fontSize : void 0;
    if (f.letterSpacing && typeof f.letterSpacing === "object" && size !== void 0) s.letterSpacing = round(f.letterSpacing.unit === "PERCENT" ? f.letterSpacing.value / 100 * size : f.letterSpacing.value);
    const lh = f.lineHeight;
    if (lh && typeof lh === "object") {
      if (lh.unit === "PIXELS") {
        s.lineHeightUnit = "PIXELS";
        s.lineHeightPx = lh.value;
      } else if (lh.unit === "PERCENT") {
        s.lineHeightUnit = "FONT_SIZE_%";
        s.lineHeightPercentFontSize = lh.value;
        if (size !== void 0) s.lineHeightPx = round(lh.value / 100 * size);
      } else {
        s.lineHeightUnit = "INTRINSIC_%";
        s.lineHeightPercent = 100;
      }
    }
    if (typeof f.paragraphIndent === "number") s.paragraphIndent = f.paragraphIndent;
    if (typeof f.paragraphSpacing === "number") s.paragraphSpacing = f.paragraphSpacing;
    if (typeof f.listSpacing === "number") s.listSpacing = f.listSpacing;
    if (f.fills) s.fills = convertPaints(f.fills, images);
    if (f.hyperlink && typeof f.hyperlink === "object") s.hyperlink = f.hyperlink.type === "URL" ? { type: "URL", url: f.hyperlink.value } : { type: "NODE", nodeID: f.hyperlink.value };
    if (f.openTypeFeatures && typeof f.openTypeFeatures === "object") s.opentypeFlags = f.openTypeFeatures;
    return s;
  }
  function diffStyle(base, over) {
    const out = {};
    for (const k of Object.keys(over)) if (JSON.stringify(over[k]) !== JSON.stringify(base[k])) out[k] = over[k];
    return out;
  }
  function sniffMime(b) {
    if (b.length > 8 && b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71) return { mime: "image/png", ext: "png" };
    if (b.length > 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) return { mime: "image/jpeg", ext: "jpg" };
    if (b.length > 5 && b[0] === 71 && b[1] === 73 && b[2] === 70) return { mime: "image/gif", ext: "gif" };
    if (b.length > 12 && b[0] === 82 && b[1] === 73 && b[2] === 70 && b[3] === 70 && b[8] === 87 && b[9] === 69 && b[10] === 66 && b[11] === 80) return { mime: "image/webp", ext: "webp" };
    return { mime: "application/octet-stream", ext: "bin" };
  }

  // src/serialize.ts
  function newCtx(mixed, isCancelled = () => false) {
    return { mixed, images: /* @__PURE__ */ new Set(), components: /* @__PURE__ */ new Map(), componentSets: /* @__PURE__ */ new Map(), externalComponents: /* @__PURE__ */ new Map(), exportedIds: /* @__PURE__ */ new Set(), styleIds: /* @__PURE__ */ new Set(), skipped: {}, warnings: [], nodes: 0, truncated: false, isCancelled, tickCount: 0 };
  }
  var skip = (ctx, why) => {
    var _a;
    ctx.skipped[why] = ((_a = ctx.skipped[why]) != null ? _a : 0) + 1;
  };
  var yieldToFigma = () => new Promise((resolve) => setTimeout(resolve, 0));
  async function tick(ctx) {
    var _a;
    ctx.nodes++;
    if (++ctx.tickCount >= LIMITS.yieldEvery) {
      ctx.tickCount = 0;
      (_a = ctx.onProgress) == null ? void 0 : _a.call(ctx, ctx.nodes);
      await yieldToFigma();
    }
  }
  var CONTAINERS = /* @__PURE__ */ new Set(["FRAME", "GROUP", "COMPONENT", "COMPONENT_SET", "INSTANCE", "BOOLEAN_OPERATION", "SECTION"]);
  var FRAMELIKE = /* @__PURE__ */ new Set(["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE"]);
  var HAS_GEOMETRY = /* @__PURE__ */ new Set(["VECTOR", "STAR", "POLYGON", "LINE", "ELLIPSE", "BOOLEAN_OPERATION", "RECTANGLE"]);
  var FIGJAM = /* @__PURE__ */ new Set(["STICKY", "CONNECTOR", "SHAPE_WITH_TEXT", "CODE_BLOCK", "STAMP", "WIDGET", "EMBED", "LINK_UNFURL", "MEDIA", "TABLE", "WASHI_TAPE", "HIGHLIGHT"]);
  var VALUE_PROPS = ["blendMode", "layoutAlign", "layoutGrow", "layoutPositioning", "layoutSizingHorizontal", "layoutSizingVertical", "minWidth", "maxWidth", "minHeight", "maxHeight"];
  var LAYOUT_PROPS = ["layoutMode", "layoutWrap", "primaryAxisSizingMode", "counterAxisSizingMode", "primaryAxisAlignItems", "counterAxisAlignItems", "counterAxisAlignContent", "paddingLeft", "paddingRight", "paddingTop", "paddingBottom", "itemSpacing", "counterAxisSpacing", "itemReverseZIndex", "strokesIncludedInLayout", "gridRowCount", "gridColumnCount", "gridRowGap", "gridColumnGap"];
  function put(out, key, v, ctx) {
    if (v === void 0 || v === null || v === ctx.mixed) return;
    out[key] = clean(v);
  }
  function box(b) {
    return b && typeof b.x === "number" ? { x: clean(b.x), y: clean(b.y), width: clean(b.width), height: clean(b.height) } : void 0;
  }
  function safe(fn) {
    try {
      return fn();
    } catch (e) {
      return void 0;
    }
  }
  function styleRefs(n, ctx) {
    const map = [["fill", "fillStyleId"], ["stroke", "strokeStyleId"], ["effect", "effectStyleId"], ["text", "textStyleId"], ["grid", "gridStyleId"]];
    const out = {};
    for (const [k, prop] of map) {
      const id = safe(() => n[prop]);
      if (typeof id === "string" && id) {
        out[k] = id;
        ctx.styleIds.add(id);
      }
    }
    return Object.keys(out).length ? out : void 0;
  }
  function strokeFields(n, out, ctx) {
    const strokes = safe(() => n.strokes);
    if (Array.isArray(strokes) && strokes.length) {
      out.strokes = convertPaints(strokes, ctx.images);
      put(out, "strokeWeight", safe(() => n.strokeWeight), ctx);
      put(out, "strokeAlign", safe(() => n.strokeAlign), ctx);
      put(out, "strokeCap", safe(() => n.strokeCap), ctx);
      put(out, "strokeJoin", safe(() => n.strokeJoin), ctx);
      const dash = safe(() => n.dashPattern);
      if (Array.isArray(dash) && dash.length) out.strokeDashes = dash;
      const miter = safe(() => n.strokeMiterLimit);
      if (typeof miter === "number" && miter !== 4) out.strokeMiterAngle = miter;
      const t = safe(() => n.strokeTopWeight);
      if (typeof t === "number") {
        const w = { top: t, right: n.strokeRightWeight, bottom: n.strokeBottomWeight, left: n.strokeLeftWeight };
        if ((/* @__PURE__ */ new Set([w.top, w.right, w.bottom, w.left])).size > 1) out.individualStrokeWeights = w;
      }
    } else if (Array.isArray(strokes)) out.strokes = [];
  }
  async function paintFields(n, out, ctx) {
    const fills = safe(() => n.fills);
    if (Array.isArray(fills)) out.fills = convertPaints(fills, ctx.images);
    strokeFields(n, out, ctx);
    const radius = safe(() => n.cornerRadius);
    if (typeof radius === "number" && radius) out.cornerRadius = radius;
    else if (radius === ctx.mixed) out.rectangleCornerRadii = [n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius];
    put(out, "cornerSmoothing", safe(() => n.cornerSmoothing) || void 0, ctx);
  }
  function geometryFields(n, out, ctx) {
    var _a, _b;
    if (!HAS_GEOMETRY.has(n.type)) return;
    const toPaths = (list) => Array.isArray(list) ? list.map((g) => ({ path: g.data, windingRule: g.windingRule })) : void 0;
    const fillG = (_a = toPaths(safe(() => n.fillGeometry))) != null ? _a : [];
    const strokeG = (_b = toPaths(safe(() => n.strokeGeometry))) != null ? _b : [];
    const size = JSON.stringify(fillG).length + JSON.stringify(strokeG).length;
    if (size > LIMITS.maxPathBytesPerNode) {
      skip(ctx, "path data over the cap");
      ctx.warnings.push(`\xAB${n.name}\xBB: path data is ${Math.round(size / 1024)} KB, left out (the node keeps its box and fills)`);
      return;
    }
    if (fillG.length) out.fillGeometry = fillG;
    if (strokeG.length) out.strokeGeometry = strokeG;
  }
  async function textFields(n, out, ctx) {
    var _a, _b;
    const chars = (_a = n.characters) != null ? _a : "";
    out.characters = chars;
    let segs = [];
    try {
      segs = n.getStyledTextSegments(["fontName", "fontSize", "fontWeight", "textCase", "textDecoration", "letterSpacing", "lineHeight", "fills", "hyperlink", "paragraphIndent", "paragraphSpacing", "listSpacing", "openTypeFeatures"]);
    } catch (e) {
      ctx.warnings.push(`\xAB${n.name}\xBB: text runs unreadable (${e instanceof Error ? e.message : "error"})`);
    }
    const base = segs.length ? typeStyleOf(segs[0], ctx.images) : {};
    const style = __spreadValues({}, base);
    const node = (k) => safe(() => n[k]);
    const setIf = (k, v) => {
      if (v !== void 0 && v !== ctx.mixed) style[k] = v;
    };
    setIf("textAlignHorizontal", node("textAlignHorizontal"));
    setIf("textAlignVertical", node("textAlignVertical"));
    setIf("textAutoResize", node("textAutoResize"));
    setIf("textTruncation", node("textTruncation"));
    setIf("maxLines", (_b = node("maxLines")) != null ? _b : void 0);
    setIf("hangingPunctuation", node("hangingPunctuation") || void 0);
    setIf("hangingList", node("hangingList") || void 0);
    out.style = style;
    if (Array.isArray(base.fills)) out.fills = base.fills;
    const overrides = new Array(chars.length).fill(0);
    const table = {};
    const seen = /* @__PURE__ */ new Map();
    if (segs.length > 1) {
      for (const seg of segs.slice(1)) {
        const diff = diffStyle(base, typeStyleOf(seg, ctx.images));
        if (!Object.keys(diff).length) continue;
        const key = JSON.stringify(diff);
        let id = seen.get(key);
        if (!id) {
          id = seen.size + 1;
          seen.set(key, id);
          table[String(id)] = diff;
        }
        for (let i = seg.start; i < seg.end && i < overrides.length; i++) overrides[i] = id;
      }
    }
    if (seen.size) {
      out.characterStyleOverrides = overrides;
      out.styleOverrideTable = table;
    } else out.characterStyleOverrides = [];
    try {
      const lineTypes = [], lineIndentations = [];
      let start = 0;
      let any = false;
      for (const line of chars.split("\n")) {
        const end = start + line.length;
        const probe = line.length ? [start, Math.min(start + 1, end)] : [Math.max(0, start - 1), start];
        const o = line.length ? n.getRangeListOptions(probe[0], probe[1]) : { type: "NONE" };
        const type = o && o !== ctx.mixed && o.type ? o.type : "NONE";
        const ind = line.length ? n.getRangeIndentation(probe[0], probe[1]) : 0;
        lineTypes.push(type);
        lineIndentations.push(typeof ind === "number" ? ind : 0);
        if (type !== "NONE" || typeof ind === "number" && ind) any = true;
        start = end + 1;
      }
      if (any) {
        out.lineTypes = lineTypes;
        out.lineIndentations = lineIndentations;
      }
    } catch (e) {
    }
  }
  function noteComponent(c, ctx) {
    var _a, _b, _c, _d, _e;
    const known = ctx.components.get(c.id);
    if (known) return known;
    const set = c.parent && c.parent.type === "COMPONENT_SET" ? c.parent : null;
    const info = __spreadProps(__spreadValues({
      id: c.id,
      key: (_a = safe(() => c.key)) != null ? _a : "",
      name: c.name,
      description: (_b = safe(() => c.description)) != null ? _b : "",
      remote: !!safe(() => c.remote)
    }, set ? { componentSetId: set.id, setName: set.name } : {}), {
      documentationLinks: ((_c = safe(() => c.documentationLinks)) != null ? _c : []).map((l) => ({ uri: l.uri }))
    });
    ctx.components.set(c.id, info);
    if (set && !ctx.componentSets.has(set.id)) ctx.componentSets.set(set.id, { id: set.id, key: (_d = safe(() => set.key)) != null ? _d : "", name: set.name, description: (_e = safe(() => set.description)) != null ? _e : "", remote: !!safe(() => set.remote) });
    return info;
  }
  async function serializeNode(n, ctx, depth = 0) {
    var _a, _b;
    if (ctx.isCancelled()) return null;
    if (FIGJAM.has(n.type)) {
      skip(ctx, `FigJam object ${n.type}`);
      return null;
    }
    if (ctx.nodes >= LIMITS.maxNodes) {
      if (!ctx.truncated) {
        ctx.truncated = true;
        ctx.warnings.push(`More than ${LIMITS.maxNodes} nodes: the export stops there. Export part of the file (a selection or one page).`);
      }
      return null;
    }
    await tick(ctx);
    ctx.exportedIds.add(n.id);
    const out = { id: n.id, name: n.name, type: n.type };
    if (n.visible === false) out.visible = false;
    if (n.locked === true) out.locked = true;
    if (n.type === "COMPONENT") noteComponent(n, ctx);
    if (n.type === "COMPONENT_SET") {
      if (!ctx.componentSets.has(n.id)) ctx.componentSets.set(n.id, { id: n.id, key: (_a = safe(() => n.key)) != null ? _a : "", name: n.name, description: (_b = safe(() => n.description)) != null ? _b : "", remote: !!safe(() => n.remote) });
    }
    for (const k of VALUE_PROPS) {
      const v = safe(() => n[k]);
      if (v === void 0 || v === null || v === ctx.mixed) continue;
      if (k === "blendMode" && v === "PASS_THROUGH" && n.type !== "GROUP" && !CONTAINERS.has(n.type)) {
        out.blendMode = v;
        continue;
      }
      if (k === "layoutAlign" && v === "INHERIT") continue;
      if (k === "layoutGrow" && v === 0) continue;
      if (k === "layoutPositioning" && v === "AUTO") continue;
      out[k] = clean(v);
    }
    if (typeof n.opacity === "number" && n.opacity !== 1) out.opacity = clean(n.opacity);
    if (n.isMask === true) {
      out.isMask = true;
      put(out, "maskType", safe(() => n.maskType), ctx);
    }
    const bb = box(safe(() => n.absoluteBoundingBox));
    if (bb) out.absoluteBoundingBox = bb;
    const rb = box(safe(() => n.absoluteRenderBounds));
    if (rb) out.absoluteRenderBounds = rb;
    const rt = safe(() => n.relativeTransform);
    if (rt) out.relativeTransform = rt.map((r) => r.map((v) => clean(v)));
    if (typeof n.width === "number") out.size = { x: clean(n.width), y: clean(n.height) };
    const constraints = safe(() => n.constraints);
    if (constraints && constraints !== ctx.mixed) out.constraints = { horizontal: constraints.horizontal, vertical: constraints.vertical };
    const effects = safe(() => n.effects);
    if (Array.isArray(effects) && effects.length) out.effects = effects.map(convertEffect);
    const exp = safe(() => n.exportSettings);
    if (Array.isArray(exp) && exp.length) out.exportSettings = exp.map((e) => ({ suffix: e.suffix, format: e.format, constraint: e.constraint }));
    const dev = safe(() => n.devStatus);
    if (dev) out.devStatus = __spreadValues({ type: dev.type }, dev.description ? { description: dev.description } : {});
    const bv = safe(() => n.boundVariables);
    if (bv && Object.keys(bv).length) out.boundVariables = bv;
    const ev = safe(() => n.explicitVariableModes);
    if (ev && Object.keys(ev).length) out.explicitVariableModes = ev;
    const refs = safe(() => n.componentPropertyReferences);
    if (refs && Object.keys(refs).length) out.componentPropertyReferences = refs;
    const st = styleRefs(n, ctx);
    if (st) out.styles = st;
    const reactions = safe(() => n.reactions);
    if (Array.isArray(reactions) && reactions.length) out.interactions = reactions.map(convertReaction).filter(Boolean);
    if (n.type !== "TEXT" && n.type !== "SLICE" && n.type !== "GROUP") await paintFields(n, out, ctx);
    else if (n.type === "TEXT") {
      await textFields(n, out, ctx);
      strokeFields(n, out, ctx);
    } else if (n.type === "GROUP") {
    }
    geometryFields(n, out, ctx);
    if (n.type === "ELLIPSE") {
      const a = safe(() => n.arcData);
      if (a && (a.startingAngle !== 0 || a.endingAngle !== Math.PI * 2 || a.innerRadius)) out.arcData = { startingAngle: a.startingAngle, endingAngle: a.endingAngle, innerRadius: a.innerRadius };
    }
    if (n.type === "BOOLEAN_OPERATION") out.booleanOperation = n.booleanOperation;
    if (n.type === "STAR") {
      put(out, "pointCount", n.pointCount, ctx);
      put(out, "innerRadius", n.innerRadius, ctx);
    }
    if (n.type === "POLYGON") put(out, "pointCount", n.pointCount, ctx);
    if (FRAMELIKE.has(n.type) || n.type === "SECTION") {
      if (n.type !== "SECTION") out.clipsContent = n.clipsContent !== false;
      if (n.type === "SECTION" && n.sectionContentsHidden) out.sectionContentsHidden = true;
      if (FRAMELIKE.has(n.type)) {
        const mode = safe(() => n.layoutMode);
        if (mode && mode !== "NONE") for (const k of LAYOUT_PROPS) {
          const v = safe(() => n[k]);
          if (v !== void 0 && v !== null && v !== ctx.mixed && v !== false) out[k] = clean(v);
        }
        const grids = safe(() => n.layoutGrids);
        if (Array.isArray(grids) && grids.length) out.layoutGrids = grids.map((g) => {
          var _a2;
          return __spreadValues(__spreadValues({}, g), g.color ? { color: { r: g.color.r, g: g.color.g, b: g.color.b, a: (_a2 = g.color.a) != null ? _a2 : 1 } } : {});
        });
        const ov = safe(() => n.overflowDirection);
        if (ov && ov !== "NONE") out.overflowDirection = ov;
        const fixed = safe(() => n.numberOfFixedChildren);
        if (fixed) out.numberOfFixedChildren = fixed;
      }
    }
    if (n.type === "COMPONENT_SET" || n.type === "COMPONENT" && !(n.parent && n.parent.type === "COMPONENT_SET")) {
      const defs = safe(() => n.componentPropertyDefinitions);
      if (defs && Object.keys(defs).length) out.componentPropertyDefinitions = defs;
    }
    if (n.type === "INSTANCE") {
      const main = await (async () => {
        try {
          return await n.getMainComponentAsync();
        } catch (e) {
          return null;
        }
      })();
      if (main) {
        out.componentId = main.id;
        noteComponent(main, ctx);
        ctx.externalComponents.set(main.id, main);
      } else {
        skip(ctx, "instance without a main component");
      }
      const props = safe(() => n.componentProperties);
      if (props && Object.keys(props).length) out.componentProperties = props;
      if (n.isExposedInstance) out.isExposedInstance = true;
      const exposed = safe(() => n.exposedInstances);
      if (Array.isArray(exposed) && exposed.length) out.exposedInstances = exposed.map((e) => e.id);
      const overrides = safe(() => n.overrides);
      if (Array.isArray(overrides) && overrides.length) out.overrides = overrides.map((o) => ({ id: o.id, overriddenFields: o.overriddenFields }));
    }
    if (CONTAINERS.has(n.type) && Array.isArray(n.children)) {
      const kids = [];
      for (const child of n.children) {
        const k = await serializeNode(child, ctx, depth + 1);
        if (k) kids.push(k);
      }
      out.children = kids;
    }
    return out;
  }

  // src/exporter.ts
  var yieldToFigma2 = () => new Promise((resolve) => setTimeout(resolve, 0));
  var FRAME_TYPES = /* @__PURE__ */ new Set(["FRAME", "COMPONENT", "COMPONENT_SET"]);
  async function scopePages(figma2, scope) {
    if (scope === "selection") {
      const page = figma2.currentPage;
      return [{ page, nodes: page.selection }];
    }
    if (scope === "page") return [{ page: figma2.currentPage, nodes: figma2.currentPage.children }];
    await figma2.loadAllPagesAsync();
    return figma2.root.children.map((page) => ({ page, nodes: page.children }));
  }
  function variableToRest(v) {
    var _a, _b, _c, _d;
    const values = {};
    for (const [mode, val] of Object.entries((_a = v.valuesByMode) != null ? _a : {})) {
      const x = val;
      values[mode] = x && typeof x === "object" && "r" in x && "g" in x ? rgba(x) : x;
    }
    return {
      id: v.id,
      name: v.name,
      key: v.key,
      variableCollectionId: v.variableCollectionId,
      resolvedType: v.resolvedType,
      valuesByMode: values,
      remote: !!v.remote,
      description: (_b = v.description) != null ? _b : "",
      hiddenFromPublishing: !!v.hiddenFromPublishing,
      scopes: (_c = v.scopes) != null ? _c : ["ALL_SCOPES"],
      codeSyntax: (_d = v.codeSyntax) != null ? _d : {}
    };
  }
  async function readVariables(figma2) {
    const variableCollections = {}, variables = {};
    try {
      const cols = await figma2.variables.getLocalVariableCollectionsAsync();
      const vars = await figma2.variables.getLocalVariablesAsync();
      for (const c of cols) variableCollections[c.id] = { id: c.id, name: c.name, key: c.key, modes: c.modes.map((m) => ({ modeId: m.modeId, name: m.name })), defaultModeId: c.defaultModeId, remote: !!c.remote, hiddenFromPublishing: !!c.hiddenFromPublishing, variableIds: [...c.variableIds] };
      for (const v of vars) variables[v.id] = variableToRest(v);
    } catch (e) {
    }
    return { variableCollections, variables, count: Object.keys(variables).length };
  }
  async function styleDefinition(figma2, id, images) {
    var _a, _b;
    const s = await figma2.getStyleByIdAsync(id);
    if (!s) return null;
    const base = { key: s.key, name: s.name, styleType: s.type, description: (_a = s.description) != null ? _a : "", remote: !!s.remote };
    const def = __spreadValues({}, base);
    if (s.type === "PAINT") {
      def.styleType = "FILL";
      def.fills = convertPaints(s.paints, images);
    } else if (s.type === "TEXT") def.style = typeStyleOf({ fontName: s.fontName, fontSize: s.fontSize, textCase: s.textCase, textDecoration: s.textDecoration, letterSpacing: s.letterSpacing, lineHeight: s.lineHeight, paragraphIndent: s.paragraphIndent, paragraphSpacing: s.paragraphSpacing, listSpacing: s.listSpacing });
    else if (s.type === "EFFECT") def.effects = ((_b = s.effects) != null ? _b : []).map(convertEffect);
    else if (s.type === "GRID") def.layoutGrids = s.layoutGrids;
    return { ref: { key: s.key, name: s.name, styleType: def.styleType, description: base.description, remote: base.remote }, def };
  }
  async function countScope(figma2, scope, cancelled = () => false) {
    const pages = await scopePages(figma2, scope);
    const hashes = /* @__PURE__ */ new Set();
    const counts = { nodes: 0, frames: 0, components: 0, images: 0, variables: 0, truncated: false };
    let step = 0;
    const stack = [];
    for (const p of pages) for (const n of p.nodes) stack.push({ n, top: true });
    while (stack.length) {
      if (cancelled()) break;
      const { n, top } = stack.pop();
      counts.nodes++;
      if (counts.nodes > LIMITS.maxNodes) {
        counts.truncated = true;
        break;
      }
      if (top && (n.type === "FRAME" || n.type === "COMPONENT" || n.type === "COMPONENT_SET")) counts.frames++;
      if (n.type === "COMPONENT" || n.type === "COMPONENT_SET") counts.components++;
      try {
        const f = n.fills;
        if (Array.isArray(f)) {
          for (const p of f) if (p.type === "IMAGE" && p.imageHash) hashes.add(p.imageHash);
        }
      } catch (e) {
      }
      if (Array.isArray(n.children)) for (const c of n.children) stack.push({ n: c, top: top && n.type === "SECTION" });
      if (++step % LIMITS.yieldEvery === 0) await yieldToFigma2();
    }
    counts.images = hashes.size;
    try {
      counts.variables = (await figma2.variables.getLocalVariablesAsync()).length;
    } catch (e) {
      counts.variables = 0;
    }
    return counts;
  }
  async function runExport(figma2, options, progress, runner = { cancelled: false }) {
    var _a, _b, _c;
    const stopped = () => runner.cancelled;
    const ctx = newCtx(figma2.mixed, stopped);
    progress("variables", 0, 1);
    const vars = await readVariables(figma2);
    progress("variables", 1, 1);
    const pages = await scopePages(figma2, options.scope);
    ctx.onProgress = (n) => progress("nodes", n, 0);
    const canvases = [];
    const topFrames = [];
    for (const { page, nodes } of pages) {
      const children = [];
      for (const n of nodes) {
        const r = await serializeNode(n, ctx);
        if (r) children.push(r);
        if (FRAME_TYPES.has(n.type)) topFrames.push(n);
        if (n.type === "SECTION") {
          for (const c of n.children) if (FRAME_TYPES.has(c.type)) topFrames.push(c);
        }
      }
      const bg = (_a = page.backgrounds) == null ? void 0 : _a.find((b) => b.type === "SOLID");
      const canvas = { id: page.id, name: page.name, type: "CANVAS", children, backgroundColor: bg ? rgba(bg.color, (_b = bg.opacity) != null ? _b : 1) : { r: 0.96, g: 0.96, b: 0.96, a: 1 }, flowStartingPoints: page.flowStartingPoints.map((f) => ({ nodeId: f.nodeId, name: f.name })) };
      const dev = page.prototypeDevice;
      if (dev) canvas.prototypeDevice = dev;
      canvases.push(canvas);
    }
    progress("nodes", ctx.nodes, ctx.nodes);
    const usedComponents = {};
    const wanted = [...ctx.externalComponents.entries()].filter(([id]) => !ctx.exportedIds.has(id));
    progress("components", 0, wanted.length);
    let ci = 0;
    for (const [id, main] of wanted) {
      if (ci >= LIMITS.maxUsedComponents) {
        ctx.warnings.push(`More than ${LIMITS.maxUsedComponents} outside components: the rest keep only their instances' content`);
        break;
      }
      const own = newCtx(figma2.mixed, stopped);
      own.exportedIds = ctx.exportedIds;
      own.components = ctx.components;
      own.componentSets = ctx.componentSets;
      const node = await serializeNode(main, own);
      if (node) {
        usedComponents[id] = node;
        for (const h of own.images) ctx.images.add(h);
        for (const s of own.styleIds) ctx.styleIds.add(s);
      }
      progress("components", ++ci, wanted.length);
      if (stopped()) break;
    }
    const styles = {}, styleDefinitions = {};
    progress("styles", 0, ctx.styleIds.size);
    let si = 0;
    for (const id of ctx.styleIds) {
      try {
        const s = await styleDefinition(figma2, id, ctx.images);
        if (s) {
          styles[id] = s.ref;
          styleDefinitions[id] = s.def;
        }
      } catch (e) {
        skip(ctx, "style unreadable");
      }
      progress("styles", ++si, ctx.styleIds.size);
    }
    const images = [];
    const imageMeta = {};
    let imageBytes = 0;
    const hashes = [...ctx.images];
    progress("images", 0, hashes.length);
    for (const [i, hash] of hashes.entries()) {
      if (stopped()) break;
      try {
        const img = figma2.getImageByHash(hash);
        if (!img) {
          skip(ctx, "image missing");
          continue;
        }
        const bytes = await img.getBytesAsync();
        if (bytes.length > LIMITS.maxImageBytes || imageBytes + bytes.length > LIMITS.maxImagesTotalBytes) {
          skip(ctx, "image over the size cap");
          ctx.warnings.push(`Image ${hash.slice(0, 8)} (${Math.round(bytes.length / 1048576)} MB) was not included: over the size cap`);
          continue;
        }
        let size;
        try {
          size = await img.getSizeAsync();
        } catch (e) {
        }
        const { mime, ext } = sniffMime(bytes);
        imageBytes += bytes.length;
        images.push(__spreadValues({ hash, mime, ext, bytes }, size != null ? size : {}));
        imageMeta[hash] = __spreadProps(__spreadValues({ mimeType: mime, size: bytes.length }, size != null ? size : {}), { base64: `${B64_MARK}img:${hash}` });
      } catch (e) {
        skip(ctx, "image unreadable");
        ctx.warnings.push(`Image ${hash.slice(0, 8)}: ${e instanceof Error ? e.message : "unreadable"}`);
      }
      progress("images", i + 1, hashes.length);
      await yieldToFigma2();
    }
    const renders = [];
    const renderMeta = {};
    if (options.renders) {
      const list = topFrames.slice(0, LIMITS.maxRenders);
      if (topFrames.length > list.length) ctx.warnings.push(`PNG renders for the first ${LIMITS.maxRenders} of ${topFrames.length} frames`);
      let total = 0;
      progress("renders", 0, list.length);
      for (const [i, f] of list.entries()) {
        if (stopped()) break;
        try {
          if (f.width > LIMITS.maxRenderSide || f.height > LIMITS.maxRenderSide) {
            skip(ctx, "render over the side cap");
            continue;
          }
          const bytes = await f.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: 1 } });
          if (total + bytes.length > LIMITS.maxRendersTotalBytes) {
            skip(ctx, "render over the size cap");
            break;
          }
          total += bytes.length;
          renders.push({ id: f.id, name: f.name, bytes, width: f.width, height: f.height });
          renderMeta[f.id] = { name: f.name, scale: 1, width: f.width, height: f.height, mimeType: "image/png", size: bytes.length, base64: `${B64_MARK}render:${f.id}` };
        } catch (e) {
          skip(ctx, "render failed");
          ctx.warnings.push(`Render \xAB${f.name}\xBB: ${e instanceof Error ? e.message : "failed"}`);
        }
        progress("renders", i + 1, list.length);
        await yieldToFigma2();
      }
    }
    const components = {}, componentSets = {};
    for (const c of ctx.components.values()) components[c.id] = __spreadProps(__spreadValues({ key: c.key, name: c.name, description: c.description, remote: c.remote }, c.componentSetId ? { componentSetId: c.componentSetId } : {}), { documentationLinks: c.documentationLinks });
    for (const s of ctx.componentSets.values()) componentSets[s.id] = { key: s.key, name: s.name, description: s.description, remote: s.remote };
    const counts = await countFromCtx(ctx, vars.count, images.length, canvases);
    const summary = { counts, images: images.length, imageBytes, renders: renders.length, skipped: ctx.skipped, warnings: ctx.warnings, truncated: ctx.truncated };
    progress("pack", 1, 1);
    const doc = {
      name: figma2.root.name,
      role: "owner",
      lastModified: (/* @__PURE__ */ new Date()).toISOString(),
      editorType: "figma",
      version: "plugin",
      schemaVersion: 0,
      document: { id: figma2.root.id, name: figma2.root.name, type: "DOCUMENT", children: canvases },
      components,
      componentSets,
      styles,
      gora: {
        format: FORMAT,
        formatVersion: FORMAT_VERSION,
        plugin: { name: "Gora Export", version: "0.1.0" },
        exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
        scope: options.scope,
        fileKey: (_c = figma2.fileKey) != null ? _c : null,
        variables: { variableCollections: vars.variableCollections, variables: vars.variables },
        styleDefinitions,
        usedComponents,
        images: imageMeta,
        renders: renderMeta,
        report: summary
      }
    };
    return { doc, images, renders, summary };
  }
  function countFromCtx(ctx, variables, images, canvases) {
    var _a;
    let frames = 0;
    for (const c of canvases) for (const k of c.children) {
      if (FRAME_TYPES.has(k.type)) frames++;
      else if (k.type === "SECTION") {
        for (const kk of (_a = k.children) != null ? _a : []) if (FRAME_TYPES.has(kk.type)) frames++;
      }
    }
    const components = [...ctx.components.values()].length;
    return { nodes: ctx.nodes, frames, components, images: Math.max(images, ctx.images.size), variables, truncated: ctx.truncated };
  }

  // src/code.ts
  figma.showUI(__html__, { width: 360, height: 560, themeColors: true, title: "Gora Export" });
  var send = (m) => figma.ui.postMessage(m);
  var state = { cancelled: false, busy: false, countRun: 0 };
  function announceSelection() {
    send({ type: "selection", names: figma.currentPage.selection.slice(0, 5).map((n) => n.name), page: figma.currentPage.name });
  }
  async function recount(scope) {
    const run = ++state.countRun;
    try {
      const counts = await countScope(figma, scope, () => run !== state.countRun);
      if (run === state.countRun) send({ type: "counts", scope, counts });
    } catch (e) {
      send({ type: "error", message: plain(e) });
    }
  }
  function plain(e) {
    const text = e instanceof Error ? e.message : String(e);
    return /memory|too large|allocation/i.test(text) ? "Figma \u043D\u0435 \u0445\u0432\u0430\u0442\u0438\u043B\u043E \u043F\u0430\u043C\u044F\u0442\u0438. \u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u043C\u0435\u043D\u044C\u0448\u0435: \u043E\u0434\u0438\u043D \u043A\u0430\u0434\u0440 \u0438\u043B\u0438 \u043E\u0434\u043D\u0443 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443." : `\u041D\u0435 \u043F\u043E\u043B\u0443\u0447\u0438\u043B\u043E\u0441\u044C: ${text}`;
  }
  async function doExport(options, delivery) {
    if (state.busy) return;
    state.busy = true;
    state.cancelled = false;
    try {
      const result = await runExport(figma, options, (phase, done, total) => send({ type: "progress", phase, done, total }), state);
      if (state.cancelled) {
        send({ type: "error", message: "\u041E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E." });
        return;
      }
      send({ type: "progress", phase: "pack", done: 0, total: 1 });
      send({ type: "result-begin", delivery, name: figma.root.name });
      const json = JSON.stringify(result.doc);
      for (let i = 0; i < json.length; i += LIMITS.chunkChars) send({ type: "result-doc", json: json.slice(i, i + LIMITS.chunkChars) });
      for (const img of result.images) send({ type: "result-blob", key: `img:${img.hash}`, mime: img.mime, bytes: img.bytes });
      for (const r of result.renders) send({ type: "result-blob", key: `render:${r.id}`, mime: "image/png", bytes: r.bytes });
      send({ type: "result-end", summary: result.summary });
    } catch (e) {
      send({ type: "error", message: plain(e) });
    } finally {
      state.busy = false;
    }
  }
  figma.ui.onmessage = (raw) => {
    if (raw.type === "ready") {
      send({ type: "init", fileName: figma.root.name, editorType: figma.editorType });
      announceSelection();
      void recount(figma.currentPage.selection.length ? "selection" : "page");
    } else if (raw.type === "count") void recount(raw.scope);
    else if (raw.type === "export") void doExport(raw.options, raw.delivery);
    else if (raw.type === "cancel") {
      state.cancelled = true;
      state.countRun++;
    }
  };
  figma.on("selectionchange", announceSelection);
  figma.on("currentpagechange", announceSelection);
  figma.on("close", () => {
    state.cancelled = true;
  });
})();
