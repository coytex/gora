/**
 * `src/shared/phone-pairing.ts` is a byte-identical copy of the desktop module and uses `atob` and `TextDecoder`.
 * Hermes may lack `TextDecoder` (and older engines `atob`); install minimal UTF-8 / base64 versions only when missing.
 */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function atobPolyfill(input: string): string {
  const clean = input.replace(/[=]+$/, '');
  if (/[^A-Za-z0-9+/]/.test(clean) || clean.length % 4 === 1) {
    throw new Error('Invalid base64');
  }
  let out = '';
  let bits = 0;
  let acc = 0;
  for (const ch of clean) {
    acc = acc * 64 + B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      const unit = 2 ** bits;
      out += String.fromCharCode(Math.floor(acc / unit) % 256);
      acc %= unit;
    }
  }
  return out;
}

class Utf8Decoder {
  /** Strict like `TextDecoder('utf-8', { fatal: true })` would be: malformed input throws (→ «QR не распознан»). */
  decode(bytes: Uint8Array): string {
    let encoded = '';
    for (let i = 0; i < bytes.length; i += 1) {
      encoded += `%${bytes[i].toString(16).padStart(2, '0')}`;
    }
    return decodeURIComponent(encoded);
  }
}

export function ensurePairingCodecs(): void {
  const g = globalThis as {
    atob?: (value: string) => string;
    TextDecoder?: unknown;
  };
  if (typeof g.atob !== 'function') {
    g.atob = atobPolyfill;
  }
  if (typeof g.TextDecoder !== 'function') {
    g.TextDecoder = Utf8Decoder;
  }
}

export const testing = { atobPolyfill, Utf8Decoder };
