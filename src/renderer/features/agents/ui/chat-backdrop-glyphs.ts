/**
 * Draws the «Двоичный код» digits: a two-glyph atlas ("0", "1") drawn as
 * instanced quads with WebGL2, or with drawImage on a 2D canvas when WebGL2
 * is not there. Both take the same instance list: x, y (CSS px), glyph, alpha.
 */
import { GLYPH_H, GLYPH_W } from "./chat-backdrop-binary"

export interface GlyphRenderer {
  readonly kind: "webgl2" | "canvas2d"
  /** Most instances it draws per frame. */
  readonly capacity: number
  resize(width: number, height: number, dpr: number): void
  setColor(rgb: readonly [number, number, number]): void
  /** Glyph size relative to 8 × 12 px. */
  setGlyphScale(scale: number): void
  /** `data` holds count × [x, y, glyph, alpha]. */
  draw(data: Float32Array, count: number): void
  dispose(): void
}

function makeAtlas(dpr: number, rgb: readonly [number, number, number] | null): HTMLCanvasElement {
  const scale = Math.max(2, Math.ceil(dpr * 2)) // crisp at any zoom
  const atlas = document.createElement("canvas")
  atlas.width = GLYPH_W * 2 * scale; atlas.height = GLYPH_H * scale
  const ctx = atlas.getContext("2d")
  if (ctx) {
    ctx.clearRect(0, 0, atlas.width, atlas.height)
    ctx.fillStyle = rgb ? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})` : "#fff"
    ctx.font = `${Math.round(GLYPH_H * 0.92 * scale)}px ui-monospace, SFMono-Regular, Menlo, monospace`
    ctx.textAlign = "center"; ctx.textBaseline = "middle"
    ctx.fillText("0", GLYPH_W * scale * 0.5, GLYPH_H * scale * 0.54)
    ctx.fillText("1", GLYPH_W * scale * 1.5, GLYPH_H * scale * 0.54)
  }
  return atlas
}

const VS = `#version 300 es
in vec2 a_corner;
in vec4 a_inst;
uniform vec2 u_view;
uniform vec2 u_size;
out vec2 v_uv;
out float v_alpha;
void main() {
  vec2 p = a_inst.xy + (a_corner - 0.5) * u_size;
  vec2 clip = p / u_view * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_uv = vec2((a_inst.z + a_corner.x) * 0.5, a_corner.y);
  v_alpha = a_inst.w;
}`
const FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
in float v_alpha;
uniform sampler2D u_atlas;
uniform vec3 u_color;
out vec4 o;
void main() {
  float a = texture(u_atlas, v_uv).a * v_alpha;
  o = vec4(u_color * a, a);
}`

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source); gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { gl.deleteShader(shader); return null }
  return shader
}

function webglRenderer(canvas: HTMLCanvasElement, capacity: number): GlyphRenderer | null {
  let gl: WebGL2RenderingContext | null = null
  try { gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" }) } catch { gl = null }
  if (!gl) return null
  const vs = compile(gl, gl.VERTEX_SHADER, VS), fs = compile(gl, gl.FRAGMENT_SHADER, FS)
  const program = gl.createProgram()
  if (!vs || !fs || !program) return null
  gl.attachShader(program, vs); gl.attachShader(program, fs); gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
  const vao = gl.createVertexArray()
  gl.bindVertexArray(vao)
  const corners = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, corners)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW)
  const aCorner = gl.getAttribLocation(program, "a_corner")
  gl.enableVertexAttribArray(aCorner); gl.vertexAttribPointer(aCorner, 2, gl.FLOAT, false, 0, 0)
  const instances = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, instances)
  gl.bufferData(gl.ARRAY_BUFFER, capacity * 4 * 4, gl.DYNAMIC_DRAW)
  const aInst = gl.getAttribLocation(program, "a_inst")
  gl.enableVertexAttribArray(aInst); gl.vertexAttribPointer(aInst, 4, gl.FLOAT, false, 16, 0); gl.vertexAttribDivisor(aInst, 1)
  const texture = gl.createTexture()
  const uView = gl.getUniformLocation(program, "u_view"), uSize = gl.getUniformLocation(program, "u_size")
  const uColor = gl.getUniformLocation(program, "u_color"), uAtlas = gl.getUniformLocation(program, "u_atlas")
  let width = 1, height = 1, color: readonly [number, number, number] = [128, 128, 128], glyphScale = 1
  const upload = (dpr: number) => {
    gl!.bindTexture(gl!.TEXTURE_2D, texture)
    gl!.pixelStorei(gl!.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, makeAtlas(dpr, null))
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE)
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE)
  }
  let atlasDpr = 0
  return {
    kind: "webgl2",
    capacity,
    resize(w, h, dpr) {
      width = Math.max(1, w); height = Math.max(1, h)
      gl!.viewport(0, 0, canvas.width, canvas.height)
      if (dpr !== atlasDpr) { atlasDpr = dpr; upload(dpr) }
    },
    setColor(rgb) { color = rgb },
    setGlyphScale(scale) { glyphScale = scale },
    draw(data, count) {
      const g = gl!
      g.clearColor(0, 0, 0, 0); g.clear(g.COLOR_BUFFER_BIT)
      if (!count) return
      g.useProgram(program); g.bindVertexArray(vao)
      g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA)
      g.bindBuffer(g.ARRAY_BUFFER, instances)
      g.bufferSubData(g.ARRAY_BUFFER, 0, data, 0, Math.min(count, capacity) * 4)
      g.uniform2f(uView, width, height); g.uniform2f(uSize, GLYPH_W * glyphScale, GLYPH_H * glyphScale)
      g.uniform3f(uColor, color[0] / 255, color[1] / 255, color[2] / 255)
      g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, texture); g.uniform1i(uAtlas, 0)
      g.drawArraysInstanced(g.TRIANGLES, 0, 6, Math.min(count, capacity))
    },
    dispose() {
      gl!.deleteBuffer(corners); gl!.deleteBuffer(instances); gl!.deleteTexture(texture)
      gl!.deleteVertexArray(vao); gl!.deleteProgram(program); gl!.deleteShader(vs); gl!.deleteShader(fs)
    },
  }
}

function canvasRenderer(canvas: HTMLCanvasElement, capacity: number): GlyphRenderer | null {
  const ctx = canvas.getContext("2d")
  if (!ctx) return null
  let dpr = 1, atlas: HTMLCanvasElement | null = null, color: readonly [number, number, number] = [128, 128, 128], glyphScale = 1
  const rebuild = () => { atlas = makeAtlas(dpr, color) }
  return {
    kind: "canvas2d",
    capacity,
    resize(_w, _h, nextDpr) { dpr = nextDpr; rebuild() },
    setColor(rgb) { color = rgb; rebuild() },
    setGlyphScale(scale) { glyphScale = scale },
    draw(data, count) {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      if (!atlas || !count) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const sw = atlas.width / 2, sh = atlas.height
      for (let i = 0, k = 0; i < Math.min(count, capacity); i += 1, k += 4) {
        const alpha = data[k + 3]!
        if (alpha < 0.004) continue
        ctx.globalAlpha = alpha
        const gw = GLYPH_W * glyphScale, gh = GLYPH_H * glyphScale
        ctx.drawImage(atlas, data[k + 2]! * sw, 0, sw, sh, data[k]! - gw / 2, data[k + 1]! - gh / 2, gw, gh)
      }
      ctx.globalAlpha = 1
    },
    dispose() { atlas = null },
  }
}

/** WebGL2 when it works (up to `glCapacity` digits), else a 2D canvas (up to `canvasCapacity`), else nothing. */
export function createGlyphRenderer(canvas: HTMLCanvasElement, glCapacity = 6000, canvasCapacity = 1600): GlyphRenderer | null {
  return webglRenderer(canvas, glCapacity) ?? canvasRenderer(canvas, canvasCapacity)
}

