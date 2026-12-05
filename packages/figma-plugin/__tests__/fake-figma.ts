/** A small fake of the `figma` global: just enough document to export (typed against @figma/plugin-typings where it crosses into the code under test). */
export const MIXED = Symbol("mixed")
type N = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9])
export const IMG_HASH = "a".repeat(40)

const T = (tx = 0, ty = 0) => [[1, 0, tx], [0, 1, ty]]
const solid = (r: number, g: number, b: number, opacity = 1): N => ({ type: "SOLID", color: { r, g, b }, opacity, visible: true, blendMode: "NORMAL" })

function base(id: string, type: string, name: string, x: number, y: number, w: number, h: number, extra: N = {}): N {
  return {
    id, type, name, visible: true, locked: false, opacity: 1, blendMode: "PASS_THROUGH", x, y, width: w, height: h,
    relativeTransform: T(x, y), absoluteBoundingBox: { x, y, width: w, height: h }, absoluteRenderBounds: { x, y, width: w, height: h },
    fills: [], strokes: [], effects: [], reactions: [], constraints: { horizontal: "MIN", vertical: "MIN" }, exportSettings: [],
    boundVariables: {}, explicitVariableModes: {}, componentPropertyReferences: {}, ...extra,
  }
}

export function makeDocument() {
  // page 1: a 390x844 screen with auto-layout, text with runs, an image, a vector, an instance and a prototype link
  const title = base("1:10", "TEXT", "Title", 16, 60, 200, 30, {
    characters: "Hello world", fontName: { family: "Inter", style: "Regular" }, fontSize: 24, textAlignHorizontal: "LEFT", textAlignVertical: "TOP",
    textAutoResize: "WIDTH_AND_HEIGHT", textTruncation: "DISABLED", maxLines: null, fills: [solid(0, 0, 0)],
    getStyledTextSegments: () => [
      { characters: "Hello ", start: 0, end: 6, fontName: { family: "Inter", style: "Regular" }, fontSize: 24, fontWeight: 400, textCase: "ORIGINAL", textDecoration: "NONE", letterSpacing: { unit: "PERCENT", value: 10 }, lineHeight: { unit: "AUTO" }, fills: [solid(0, 0, 0)], hyperlink: null, paragraphIndent: 0, paragraphSpacing: 0, listSpacing: 0, openTypeFeatures: {} },
      { characters: "world", start: 6, end: 11, fontName: { family: "Inter", style: "Bold" }, fontSize: 24, fontWeight: 700, textCase: "ORIGINAL", textDecoration: "UNDERLINE", letterSpacing: { unit: "PERCENT", value: 10 }, lineHeight: { unit: "AUTO" }, fills: [solid(1, 0, 0)], hyperlink: { type: "URL", value: "https://gora.example" }, paragraphIndent: 0, paragraphSpacing: 0, listSpacing: 0, openTypeFeatures: {} },
    ],
    getRangeListOptions: () => ({ type: "NONE" }), getRangeIndentation: () => 0,
  })
  const photo = base("1:11", "RECTANGLE", "Photo", 16, 100, 358, 200, {
    cornerRadius: 12, fills: [{ type: "IMAGE", imageHash: IMG_HASH, scaleMode: "FILL", visible: true, opacity: 1, blendMode: "NORMAL", filters: {}, rotation: 0 }],
    effects: [{ type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 4 }, radius: 8, spread: 0, visible: true, blendMode: "NORMAL", showShadowBehindNode: false }],
    fillGeometry: [{ windingRule: "NONZERO", data: "M0 0L358 0L358 200L0 200Z" }], strokeGeometry: [],
  })
  const icon = base("1:12", "VECTOR", "Icon", 330, 60, 24, 24, {
    fills: [{ type: "GRADIENT_LINEAR", gradientTransform: [[0, 1, 0], [-1, 0, 1]], gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }], visible: true, opacity: 1, blendMode: "NORMAL" }],
    strokes: [solid(0, 0, 0)], strokeWeight: 2, strokeAlign: "CENTER", strokeCap: "ROUND", strokeJoin: "ROUND", dashPattern: [], strokeMiterLimit: 4,
    fillGeometry: [{ windingRule: "EVENODD", data: "M0 0L24 24" }], strokeGeometry: [{ windingRule: "NONZERO", data: "M0 0L24 24L0 24Z" }],
  })
  const btnMain = base("2:1", "COMPONENT", "Size=L, State=Default", 0, 0, 120, 40, {
    key: "comp-key-1", description: "Primary button", remote: false, documentationLinks: [], parent: { id: "2:2", type: "COMPONENT_SET", name: "Button" },
    layoutMode: "HORIZONTAL", itemSpacing: 8, paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: 8, primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "CENTER", primaryAxisSizingMode: "AUTO", counterAxisSizingMode: "AUTO",
    clipsContent: false, cornerRadius: 8, fills: [solid(0, 0.2, 1)], children: [],
  })
  const btnLabel = base("2:3", "TEXT", "Label", 16, 8, 40, 24, { characters: "Go", fontName: { family: "Inter", style: "Medium" }, fontSize: 14, fills: [solid(1, 1, 1)], textAlignHorizontal: "CENTER", textAlignVertical: "CENTER", textAutoResize: "WIDTH_AND_HEIGHT", textTruncation: "DISABLED", maxLines: null,
    getStyledTextSegments: () => [{ characters: "Go", start: 0, end: 2, fontName: { family: "Inter", style: "Medium" }, fontSize: 14, fontWeight: 500, textCase: "ORIGINAL", textDecoration: "NONE", letterSpacing: { unit: "PIXELS", value: 0 }, lineHeight: { unit: "PIXELS", value: 20 }, fills: [solid(1, 1, 1)] }], getRangeListOptions: () => ({ type: "NONE" }), getRangeIndentation: () => 0 })
  btnMain.children = [btnLabel]
  const buttonSet = base("2:2", "COMPONENT_SET", "Button", 500, 0, 120, 40, { key: "set-key-1", description: "", remote: false, children: [btnMain], componentPropertyDefinitions: { "Size": { type: "VARIANT", defaultValue: "L", variantOptions: ["L"] } }, layoutMode: "NONE" })
  btnMain.parent = buttonSet

  const instLabel = base("I3:1;2:3", "TEXT", "Label", 16, 8, 60, 24, { characters: "Continue", fontName: { family: "Inter", style: "Medium" }, fontSize: 14, fills: [solid(1, 1, 1)], textAlignHorizontal: "CENTER", textAlignVertical: "CENTER", textAutoResize: "WIDTH_AND_HEIGHT", textTruncation: "DISABLED", maxLines: null,
    getStyledTextSegments: () => [{ characters: "Continue", start: 0, end: 8, fontName: { family: "Inter", style: "Medium" }, fontSize: 14, fontWeight: 500, textCase: "ORIGINAL", textDecoration: "NONE", letterSpacing: { unit: "PIXELS", value: 0 }, lineHeight: { unit: "PIXELS", value: 20 }, fills: [solid(1, 1, 1)] }], getRangeListOptions: () => ({ type: "NONE" }), getRangeIndentation: () => 0 })
  const instance = base("3:1", "INSTANCE", "Button", 16, 320, 140, 40, {
    layoutMode: "HORIZONTAL", itemSpacing: 8, paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: 8, clipsContent: false, children: [instLabel], fills: [solid(0, 0.2, 1)],
    getMainComponentAsync: async () => btnMain, componentProperties: { "Size": { type: "VARIANT", value: "L" } }, overrides: [{ id: "I3:1;2:3", overriddenFields: ["characters"] }], isExposedInstance: false, exposedInstances: [],
    reactions: [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "1:2", navigation: "NAVIGATE", transition: { type: "SMART_ANIMATE", duration: 0.3, easing: { type: "EASE_OUT" } }, preserveScrollPosition: false }] }],
    boundVariables: { fills: [{ type: "VARIABLE_ALIAS", id: "VariableID:1:1" }] },
  })
  const remoteMain = base("9:1", "COMPONENT", "Avatar", 0, 0, 32, 32, { key: "remote-key", description: "From the library", remote: true, documentationLinks: [], parent: null, fills: [solid(0.5, 0.5, 0.5)], children: [], cornerRadius: 16 })
  const remoteInstance = base("3:2", "INSTANCE", "Avatar", 16, 380, 32, 32, { children: [], fills: [solid(0.5, 0.5, 0.5)], getMainComponentAsync: async () => remoteMain, componentProperties: {}, overrides: [], clipsContent: true })

  const screen = base("1:1", "FRAME", "Home", 0, 0, 390, 844, {
    clipsContent: true, layoutMode: "VERTICAL", itemSpacing: 12, paddingLeft: 16, paddingRight: 16, paddingTop: 60, paddingBottom: 24, primaryAxisAlignItems: "MIN", counterAxisAlignItems: "MIN", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "FIXED", layoutWrap: "NO_WRAP",
    fills: [solid(1, 1, 1)], children: [title, photo, icon, instance, remoteInstance], layoutGrids: [], fillStyleId: "S:paint1,", overflowDirection: "NONE", numberOfFixedChildren: 0, cornerRadius: 0,
  })
  const screen2 = base("1:2", "FRAME", "Details", 450, 0, 390, 844, { clipsContent: true, layoutMode: "NONE", fills: [solid(0.98, 0.98, 0.98)], children: [], cornerRadius: 0, layoutGrids: [] })
  const page1 = { id: "0:1", type: "PAGE", name: "App", children: [screen, screen2, buttonSet], selection: [screen], backgrounds: [solid(0.9, 0.9, 0.9)], flowStartingPoints: [{ nodeId: "1:1", name: "Main flow" }], loadAsync: async () => undefined }
  const page2 = { id: "0:2", type: "PAGE", name: "Empty", children: [], selection: [], backgrounds: [solid(1, 1, 1)], flowStartingPoints: [] }

  const modes = [{ modeId: "1:0", name: "Light" }, { modeId: "1:1", name: "Dark" }]
  const collection = { id: "VariableCollectionId:1:0", name: "Colors", key: "ck", modes, defaultModeId: "1:0", remote: false, hiddenFromPublishing: false, variableIds: ["VariableID:1:1", "VariableID:1:2"] }
  const variables = [
    { id: "VariableID:1:1", name: "bg/primary", key: "vk1", variableCollectionId: collection.id, resolvedType: "COLOR", valuesByMode: { "1:0": { r: 1, g: 1, b: 1, a: 1 }, "1:1": { r: 0.1, g: 0.1, b: 0.1, a: 1 } }, remote: false, description: "", hiddenFromPublishing: false, scopes: ["ALL_SCOPES"], codeSyntax: {} },
    { id: "VariableID:1:2", name: "bg/alias", key: "vk2", variableCollectionId: collection.id, resolvedType: "COLOR", valuesByMode: { "1:0": { type: "VARIABLE_ALIAS", id: "VariableID:1:1" }, "1:1": { type: "VARIABLE_ALIAS", id: "VariableID:1:1" } }, remote: false, description: "alias", hiddenFromPublishing: false, scopes: ["ALL_SCOPES"], codeSyntax: {} },
  ]
  for (const n of [page1, page2]) (n as N).parent = null
  const root = { id: "0:0", type: "DOCUMENT", name: "Test file", children: [page1, page2] }

  const imageObjects: Record<string, N> = {
    [IMG_HASH]: { getBytesAsync: async () => PNG, getSizeAsync: async () => ({ width: 800, height: 600 }) },
    ["b".repeat(40)]: { getBytesAsync: async () => JPG, getSizeAsync: async () => ({ width: 10, height: 10 }) },
  }
  for (const f of [screen, screen2]) f.exportAsync = async () => PNG

  const figma = {
    mixed: MIXED, root, currentPage: page1, editorType: "figma", fileKey: "FILEKEY123",
    loadAllPagesAsync: async () => undefined,
    variables: { getLocalVariablesAsync: async () => variables, getLocalVariableCollectionsAsync: async () => [collection] },
    getImageByHash: (h: string) => imageObjects[h] ?? null,
    getStyleByIdAsync: async (id: string) => (id === "S:paint1," ? { type: "PAINT", key: "sk1", name: "Surface", description: "", remote: false, paints: [solid(1, 1, 1)] } : null),
  }
  return { figma: figma as unknown as PluginAPI, nodes: { screen, screen2, title, instance, remoteMain, btnMain, buttonSet, page1 }, imageObjects }
}
