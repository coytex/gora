import { createHash } from "node:crypto"
import { fail } from "./errors"
import type { RootProof } from "./types"
export const ZERO_HASH = "00".repeat(32)
export const SEGMENT_SIZE = 2 ** 20
export const MAX_FILE_SIZE = 2 ** 36
export const ID = /^[0-9a-f]{32}$/
export const HASH = /^[0-9a-f]{64}$/
export function assertId(id: string): void {
  if (!ID.test(id)) fail("VAULT_E_BAD_HEADER")
}
export function assertHash(id: string): void {
  if (!HASH.test(id)) fail("VAULT_E_BAD_HEADER")
}
export function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex")
}
export function unhex(value: string, length?: number): Uint8Array {
  if (
    !/^(?:[0-9a-f]{2})*$/.test(value) ||
    (length !== undefined && value.length !== length * 2)
  )
    fail("VAULT_E_BAD_HEADER")
  return new Uint8Array(Buffer.from(value, "hex"))
}
export function concat(...parts: Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))))
}
export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}
export function u64(
  buffer: Uint8Array,
  offset: number,
  value?: number,
): number {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  if (value !== undefined) {
    if (!Number.isSafeInteger(value) || value < 0) fail("VAULT_E_BAD_HEADER")
    view.setBigUint64(offset, BigInt(value), false)
    return value
  }
  const n = Number(view.getBigUint64(offset, false))
  if (!Number.isSafeInteger(n)) fail("VAULT_E_BAD_HEADER")
  return n
}
export function u32(
  buffer: Uint8Array,
  offset: number,
  value?: number,
): number {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  if (value !== undefined) {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
      fail("VAULT_E_BAD_HEADER")
    view.setUint32(offset, value, false)
    return value
  }
  return view.getUint32(offset, false)
}
export function header(magic: string, size: number): Uint8Array {
  const b = new Uint8Array(size)
  b.set(new TextEncoder().encode(magic))
  b[4] = 1
  return b
}
export function checkHeader(
  bytes: Uint8Array,
  magic: string,
  minimum: number,
  reserved: number[] = [5, 6, 7],
): void {
  if (
    bytes.length < minimum ||
    Buffer.from(bytes.subarray(0, 4)).toString("ascii") !== magic ||
    bytes[4] !== 1 ||
    reserved.some((i) => bytes[i] !== 0)
  )
    fail("VAULT_E_BAD_HEADER")
}
export function putId(bytes: Uint8Array, offset: number, id: string): void {
  assertId(id)
  bytes.set(unhex(id, 16), offset)
}
export function checkId(bytes: Uint8Array, offset: number, id: string): void {
  assertId(id)
  if (hex(bytes.subarray(offset, offset + 16)) !== id) fail("VAULT_E_AUTH_FAIL")
}
export function parseManifestHeader(
  bytes: Uint8Array,
  magic?: "GVR1" | "GVD1" | "GVM1",
) {
  const actual = Buffer.from(bytes.subarray(0, 4)).toString("ascii")
  if (!["GVR1", "GVD1", "GVM1"].includes(actual) || (magic && magic !== actual))
    fail("VAULT_E_BAD_HEADER")
  checkHeader(bytes, actual, 96)
  const ctLength = u64(bytes, 88)
  if (ctLength < 16) fail("VAULT_E_BAD_HEADER")
  return {
    magic: actual,
    vaultId: hex(bytes.subarray(8, 24)),
    revision: u64(bytes, 24),
    prevHash: hex(bytes.subarray(32, 64)),
    ctLength,
  }
}
export function rootHead(proof: RootProof): string {
  parseManifestHeader(proof.header, "GVR1")
  if (proof.header.length !== 96) fail("VAULT_E_BAD_HEADER")
  assertHash(proof.ct_sha256)
  return sha256(concat(proof.header, unhex(proof.ct_sha256, 32)))
}
export function proofOf(root: Uint8Array): RootProof {
  const parsed = parseManifestHeader(root, "GVR1")
  if (root.length !== 96 + parsed.ctLength) fail("VAULT_E_LENGTH_MISMATCH")
  return { header: root.slice(0, 96), ct_sha256: sha256(root.subarray(96)) }
}
