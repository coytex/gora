import jsQR from "jsqr"
import { describe, expect, it } from "vitest"
import { chooseQrSpec, createQrMatrix, qrCodeSvgDataUrl } from "../qr-code"

function decode(matrix: boolean[][]): string | null {
  const scale = 4
  const quietZone = 4
  const side = (matrix.length + quietZone * 2) * scale
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255)
  matrix.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (!dark) return
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const px = (x + quietZone) * scale + dx
          const py = (y + quietZone) * scale + dy
          const offset = (py * side + px) * 4
          pixels[offset] = 0
          pixels[offset + 1] = 0
          pixels[offset + 2] = 0
        }
      }
    }),
  )
  return jsQR(pixels, side, side, { inversionAttempts: "dontInvert" })?.data ?? null
}

describe("local QR generation", () => {
  it("renders pairing payloads locally without embedding them in a remote URL", () => {
    const matrix = createQrMatrix(
      JSON.stringify({ kind: "pairing", secret: "local-only" }),
    )
    expect(matrix[0]?.slice(0, 7)).toEqual(Array(7).fill(true))
    const image = qrCodeSvgDataUrl("pairing payload")
    expect(image).toMatch(/^data:image\/svg\+xml,/u)
    // The only URL allowed is the SVG namespace, which <img> needs to draw the picture.
    const decoded = decodeURIComponent(image).replace('xmlns="http://www.w3.org/2000/svg"', "")
    expect(decoded).not.toContain("http")
  })

  it("picks the smallest version that fits instead of always version 40", () => {
    const pairing = `gora-pair:${"A".repeat(418)}`
    expect(pairing).toHaveLength(428)
    const spec = chooseQrSpec(pairing.length)
    expect(spec.version).toBe(14)
    expect(spec.size).toBe(73)
    expect(createQrMatrix(pairing)).toHaveLength(73)
    expect(createQrMatrix("hi")).toHaveLength(21)
  })

  it("raises the error-correction level when the chosen version has room", () => {
    expect(chooseQrSpec(2).ecc).toBe("H")
  })

  it("decodes back to the input across versions", () => {
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    const sample = (length: number) =>
      Array.from({ length }, (_, i) => alphabet[(i * 7 + length) % 64]).join("")
    const inputs = [
      "x",
      "gora-pair:short",
      sample(40),
      sample(100),
      sample(230),
      `gora-pair:${sample(418)}`,
      sample(900),
      JSON.stringify({ kind: "invite", host: "привет", token: sample(120) }),
    ]
    for (const input of inputs) {
      expect(decode(createQrMatrix(input))).toBe(input)
    }
  })
})

describe("qrCodeSvgDataUrl as an <img> source", () => {
  it("declares the SVG namespace, without which browsers refuse to draw the image", async () => {
    const { qrCodeSvgDataUrl } = await import("../qr-code")
    const svg = decodeURIComponent(qrCodeSvgDataUrl("gora-pair:test").replace("data:image/svg+xml,", ""))
    expect(svg.startsWith("<svg xmlns=\"http://www.w3.org/2000/svg\"")).toBe(true)
  })
})
