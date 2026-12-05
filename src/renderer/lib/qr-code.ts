// Byte-mode QR encoder. Picks the smallest version (1-40) that fits the
// payload at ECC level L, then raises the ECC level while it still fits that
// version, so a pairing string stays as sparse (and scannable) as possible.

type MutableMatrix<T> = T[][]
type EccLevel = "L" | "M" | "Q" | "H"

const ECC_LEVELS: readonly EccLevel[] = ["L", "M", "Q", "H"]
const ECC_FORMAT_BITS: Record<EccLevel, number> = { L: 1, M: 0, Q: 3, H: 2 }

// Index = version (index 0 unused). Tables from ISO/IEC 18004.
const ECC_CODEWORDS_PER_BLOCK: Record<EccLevel, readonly number[]> = {
  L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  Q: [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  H: [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
}
const NUM_ECC_BLOCKS: Record<EccLevel, readonly number[]> = {
  L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  Q: [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  H: [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
}

interface QrSpec {
  version: number
  ecc: EccLevel
  size: number
}

function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64
  if (version >= 2) {
    const alignmentCount = Math.floor(version / 7) + 2
    result -= (25 * alignmentCount - 10) * alignmentCount - 55
    if (version >= 7) result -= 36
  }
  return result
}

function dataCodewordCount(version: number, ecc: EccLevel): number {
  return (
    Math.floor(rawDataModules(version) / 8) -
    (ECC_CODEWORDS_PER_BLOCK[ecc][version] as number) *
      (NUM_ECC_BLOCKS[ecc][version] as number)
  )
}

function byteModeBits(version: number, byteLength: number): number {
  return 4 + (version <= 9 ? 8 : 16) + byteLength * 8
}

function alignmentPositions(version: number): number[] {
  if (version === 1) return []
  const count = Math.floor(version / 7) + 2
  const size = version * 4 + 17
  const step =
    version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2
  const result = [6]
  for (let position = size - 7; result.length < count; position -= step) {
    result.splice(1, 0, position)
  }
  return result
}

export function chooseQrSpec(byteLength: number): QrSpec {
  for (let version = 1; version <= 40; version += 1) {
    const needed = byteModeBits(version, byteLength)
    if (needed > dataCodewordCount(version, "L") * 8) continue
    let ecc: EccLevel = "L"
    for (const level of ECC_LEVELS) {
      if (needed <= dataCodewordCount(version, level) * 8) ecc = level
    }
    return { version, ecc, size: version * 4 + 17 }
  }
  throw new Error("Pairing payload is too large for the local QR code")
}

function appendBits(
  target: number[],
  value: number,
  length: number,
): void {
  for (let bit = length - 1; bit >= 0; bit -= 1) {
    target.push((value >>> bit) & 1)
  }
}

function dataCodewords(bytes: readonly number[], spec: QrSpec): number[] {
  const bits: number[] = []
  appendBits(bits, 0b0100, 4)
  appendBits(bits, bytes.length, spec.version <= 9 ? 8 : 16)
  for (const byte of bytes) appendBits(bits, byte, 8)
  const totalCodewords = dataCodewordCount(spec.version, spec.ecc)
  const capacity = totalCodewords * 8
  for (let index = 0; index < Math.min(4, capacity - bits.length); index += 1) {
    bits.push(0)
  }
  while (bits.length % 8 !== 0) bits.push(0)
  const codewords: number[] = []
  for (let offset = 0; offset < bits.length; offset += 8) {
    let codeword = 0
    for (let bit = 0; bit < 8; bit += 1) {
      codeword = (codeword << 1) | (bits[offset + bit] ?? 0)
    }
    codewords.push(codeword)
  }
  for (let pad = 0xec; codewords.length < totalCodewords; pad ^= 0xfd) {
    codewords.push(pad)
  }
  return codewords
}

function gfMultiply(left: number, right: number): number {
  let result = 0
  for (let bit = 7; bit >= 0; bit -= 1) {
    result = (result << 1) ^ ((result >>> 7) * 0x11d)
    result ^= ((right >>> bit) & 1) * left
  }
  return result
}

function reedSolomonDivisor(degree: number): number[] {
  const result = Array<number>(degree).fill(0)
  result[degree - 1] = 1
  let root = 1
  for (let index = 0; index < degree; index += 1) {
    for (let coefficient = 0; coefficient < degree; coefficient += 1) {
      result[coefficient] = gfMultiply(result[coefficient] ?? 0, root)
      if (coefficient + 1 < degree) {
        result[coefficient] =
          (result[coefficient] ?? 0) ^ (result[coefficient + 1] ?? 0)
      }
    }
    root = gfMultiply(root, 0x02)
  }
  return result
}

function reedSolomonRemainder(
  data: readonly number[],
  divisor: readonly number[],
): number[] {
  const result = Array<number>(divisor.length).fill(0)
  for (const codeword of data) {
    const factor = codeword ^ (result.shift() ?? 0)
    result.push(0)
    for (let index = 0; index < divisor.length; index += 1) {
      result[index] =
        (result[index] ?? 0) ^ gfMultiply(divisor[index] ?? 0, factor)
    }
  }
  return result
}

function interleavedCodewords(bytes: readonly number[], spec: QrSpec): number[] {
  const data = dataCodewords(bytes, spec)
  const blockCount = NUM_ECC_BLOCKS[spec.ecc][spec.version] as number
  const eccLength = ECC_CODEWORDS_PER_BLOCK[spec.ecc][spec.version] as number
  const rawCodewords = Math.floor(rawDataModules(spec.version) / 8)
  const shortBlockCount = blockCount - (rawCodewords % blockCount)
  const shortDataLength = Math.floor(rawCodewords / blockCount) - eccLength
  const divisor = reedSolomonDivisor(eccLength)
  const blocks: Array<{ data: number[]; ecc: number[] }> = []
  let offset = 0
  for (let index = 0; index < blockCount; index += 1) {
    const length = shortDataLength + (index < shortBlockCount ? 0 : 1)
    const block = data.slice(offset, offset + length)
    offset += length
    blocks.push({ data: block, ecc: reedSolomonRemainder(block, divisor) })
  }
  const result: number[] = []
  for (let index = 0; index <= shortDataLength; index += 1) {
    for (const block of blocks) {
      if (index < block.data.length) result.push(block.data[index] as number)
    }
  }
  for (let index = 0; index < eccLength; index += 1) {
    for (const block of blocks) result.push(block.ecc[index] as number)
  }
  return result
}

function emptyMatrix<T>(size: number, value: T): MutableMatrix<T> {
  return Array.from({ length: size }, () => Array<T>(size).fill(value))
}

function drawFunctionPatterns(
  modules: MutableMatrix<boolean>,
  functions: MutableMatrix<boolean>,
  spec: QrSpec,
): void {
  const SIZE = spec.size
  const set = (x: number, y: number, dark: boolean) => {
    if (x < 0 || x >= SIZE || y < 0 || y >= SIZE) return
    modules[y]![x] = dark
    functions[y]![x] = true
  }
  const finder = (centerX: number, centerY: number) => {
    for (let deltaY = -4; deltaY <= 4; deltaY += 1) {
      for (let deltaX = -4; deltaX <= 4; deltaX += 1) {
        const distance = Math.max(Math.abs(deltaX), Math.abs(deltaY))
        set(
          centerX + deltaX,
          centerY + deltaY,
          distance !== 2 && distance !== 4,
        )
      }
    }
  }
  const alignment = (centerX: number, centerY: number) => {
    for (let deltaY = -2; deltaY <= 2; deltaY += 1) {
      for (let deltaX = -2; deltaX <= 2; deltaX += 1) {
        set(
          centerX + deltaX,
          centerY + deltaY,
          Math.max(Math.abs(deltaX), Math.abs(deltaY)) !== 1,
        )
      }
    }
  }

  for (let index = 0; index < SIZE; index += 1) {
    set(6, index, index % 2 === 0)
    set(index, 6, index % 2 === 0)
  }
  finder(3, 3)
  finder(SIZE - 4, 3)
  finder(3, SIZE - 4)
  const positions = alignmentPositions(spec.version)
  const last = positions.length - 1
  for (let row = 0; row <= last; row += 1) {
    for (let column = 0; column <= last; column += 1) {
      if (
        (row === 0 && column === 0) ||
        (row === 0 && column === last) ||
        (row === last && column === 0)
      ) {
        continue
      }
      alignment(
        positions[column] as number,
        positions[row] as number,
      )
    }
  }
  drawFormatBits(modules, functions, spec, 0)
  if (spec.version >= 7) drawVersionBits(modules, functions, spec)
}

function drawFormatBits(
  modules: MutableMatrix<boolean>,
  functions: MutableMatrix<boolean>,
  spec: QrSpec,
  mask: number,
): void {
  const SIZE = spec.size
  const data = (ECC_FORMAT_BITS[spec.ecc] << 3) | mask
  let remainder = data
  for (let index = 0; index < 10; index += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537)
  }
  const bits = ((data << 10) | remainder) ^ 0x5412
  const set = (x: number, y: number, bit: number) => {
    modules[y]![x] = ((bits >>> bit) & 1) !== 0
    functions[y]![x] = true
  }
  for (let index = 0; index <= 5; index += 1) set(8, index, index)
  set(8, 7, 6)
  set(8, 8, 7)
  set(7, 8, 8)
  for (let index = 9; index < 15; index += 1) {
    set(14 - index, 8, index)
  }
  for (let index = 0; index < 8; index += 1) {
    set(SIZE - 1 - index, 8, index)
  }
  for (let index = 8; index < 15; index += 1) {
    set(8, SIZE - 15 + index, index)
  }
  modules[SIZE - 8]![8] = true
  functions[SIZE - 8]![8] = true
}

function drawVersionBits(
  modules: MutableMatrix<boolean>,
  functions: MutableMatrix<boolean>,
  spec: QrSpec,
): void {
  const SIZE = spec.size
  let remainder = spec.version
  for (let index = 0; index < 12; index += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25)
  }
  const bits = (spec.version << 12) | remainder
  for (let index = 0; index < 18; index += 1) {
    const dark = ((bits >>> index) & 1) !== 0
    const first = SIZE - 11 + (index % 3)
    const second = Math.floor(index / 3)
    modules[second]![first] = dark
    functions[second]![first] = true
    modules[first]![second] = dark
    functions[first]![second] = true
  }
}

function drawCodewords(
  modules: MutableMatrix<boolean>,
  functions: MutableMatrix<boolean>,
  codewords: readonly number[],
): void {
  const SIZE = modules.length
  const totalBits = codewords.length * 8
  let bitIndex = 0
  for (let right = SIZE - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vertical = 0; vertical < SIZE; vertical += 1) {
      const upward = ((right + 1) & 2) === 0
      const y = upward ? SIZE - 1 - vertical : vertical
      for (let column = 0; column < 2; column += 1) {
        const x = right - column
        // Remainder bits past the last codeword stay light (zero).
        if (functions[y]![x] || bitIndex >= totalBits) continue
        const codeword = codewords[bitIndex >>> 3] ?? 0
        modules[y]![x] = ((codeword >>> (7 - (bitIndex & 7))) & 1) !== 0
        bitIndex += 1
      }
    }
  }
  if (bitIndex !== totalBits) {
    throw new Error("Local QR layout did not consume every codeword")
  }
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0
    case 1:
      return y % 2 === 0
    case 2:
      return x % 3 === 0
    case 3:
      return (x + y) % 3 === 0
    case 4:
      return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
  }
}

function applyMask(
  modules: MutableMatrix<boolean>,
  functions: MutableMatrix<boolean>,
  mask: number,
): void {
  const SIZE = modules.length
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      if (!functions[y]![x] && maskBit(mask, x, y)) {
        modules[y]![x] = !modules[y]![x]
      }
    }
  }
}

function penaltyScore(modules: MutableMatrix<boolean>): number {
  const SIZE = modules.length
  let score = 0
  const lines: boolean[][] = [
    ...modules,
    ...Array.from({ length: SIZE }, (_, x) =>
      Array.from({ length: SIZE }, (_, y) => modules[y]![x] as boolean),
    ),
  ]
  for (const line of lines) {
    let run = 1
    for (let index = 1; index < line.length; index += 1) {
      if (line[index] === line[index - 1]) {
        run += 1
        if (run === 5) score += 3
        else if (run > 5) score += 1
      } else {
        run = 1
      }
    }
    for (let index = 0; index <= line.length - 11; index += 1) {
      const pattern = line
        .slice(index, index + 11)
        .map((dark) => (dark ? "1" : "0"))
        .join("")
      if (pattern === "00001011101" || pattern === "10111010000") {
        score += 40
      }
    }
  }
  for (let y = 0; y < SIZE - 1; y += 1) {
    for (let x = 0; x < SIZE - 1; x += 1) {
      const color = modules[y]![x]
      if (
        modules[y]![x + 1] === color &&
        modules[y + 1]![x] === color &&
        modules[y + 1]![x + 1] === color
      ) {
        score += 3
      }
    }
  }
  const dark = modules.reduce(
    (total, row) => total + row.filter(Boolean).length,
    0,
  )
  score +=
    Math.floor(Math.abs(dark * 20 - SIZE * SIZE * 10) / (SIZE * SIZE)) * 10
  return score
}

export function createQrMatrix(value: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(value)]
  const spec = chooseQrSpec(bytes.length)
  const modules = emptyMatrix(spec.size, false)
  const functions = emptyMatrix(spec.size, false)
  drawFunctionPatterns(modules, functions, spec)
  drawCodewords(modules, functions, interleavedCodewords(bytes, spec))
  let best: boolean[][] | null = null
  let bestPenalty = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = modules.map((row) => [...row])
    applyMask(candidate, functions, mask)
    drawFormatBits(candidate, functions, spec, mask)
    const penalty = penaltyScore(candidate)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      best = candidate
    }
  }
  return best as boolean[][]
}

export function qrCodeSvgDataUrl(value: string): string {
  const matrix = createQrMatrix(value)
  const quietZone = 4
  const viewSize = matrix.length + quietZone * 2
  const modules = matrix.flatMap((row, y) =>
    row.flatMap((dark, x) =>
      dark
        ? [`M${x + quietZone} ${y + quietZone}h1v1h-1z`]
        : [],
    ),
  )
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="${modules.join("")}" fill="black"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
