/**
 * Minimal RFC 8949 CBOR encoder/decoder for Smithy rpcv2Cbor protocol.
 * Zero external dependencies.
 */

function writeHeader(out: number[], majorType: number, value: number | bigint): void {
  const mt = majorType << 5;
  const n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 24n) {
    out.push(mt | Number(n));
  } else if (n <= 0xffn) {
    out.push(mt | 24, Number(n));
  } else if (n <= 0xffffn) {
    out.push(mt | 25, Number((n >> 8n) & 0xffn), Number(n & 0xffn));
  } else if (n <= 0xffffffffn) {
    out.push(
      mt | 26,
      Number((n >> 24n) & 0xffn),
      Number((n >> 16n) & 0xffn),
      Number((n >> 8n) & 0xffn),
      Number(n & 0xffn),
    );
  } else {
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(n);
    out.push(mt | 27, ...buf);
  }
}

function encodeValue(out: number[], value: unknown): void {
  if (value === null) {
    out.push(0xf6);
    return;
  }
  if (value === undefined) {
    out.push(0xf7);
    return;
  }
  if (typeof value === 'boolean') {
    out.push(value ? 0xf5 : 0xf4);
    return;
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
      if (value >= 0) {
        writeHeader(out, 0, value);
      } else {
        writeHeader(out, 1, -1 - value);
      }
    } else {
      const buf = Buffer.alloc(8);
      buf.writeDoubleBE(value);
      out.push(0xfb, ...buf);
    }
    return;
  }
  if (typeof value === 'bigint') {
    if (value >= 0n) {
      writeHeader(out, 0, value);
    } else {
      writeHeader(out, 1, -1n - value);
    }
    return;
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    writeHeader(out, 3, bytes.length);
    for (const b of bytes) out.push(b);
    return;
  }
  if (value instanceof Uint8Array) {
    writeHeader(out, 2, value.byteLength);
    for (const b of value) out.push(b);
    return;
  }
  if (value instanceof Date) {
    // CBOR tag 1: epoch-based date/time
    writeHeader(out, 6, 1);
    encodeValue(out, value.getTime() / 1000);
    return;
  }
  if (Array.isArray(value)) {
    writeHeader(out, 4, value.length);
    for (const item of value) {
      encodeValue(out, item);
    }
    return;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    writeHeader(out, 5, entries.length);
    for (const [k, v] of entries) {
      encodeValue(out, k);
      encodeValue(out, v);
    }
    return;
  }
  throw new Error(`Unsupported CBOR value type: ${typeof value}`);
}

export function encodeCbor(value: unknown): Uint8Array {
  const out: number[] = [];
  encodeValue(out, value);
  return new Uint8Array(out);
}

const MAX_DECODE_DEPTH = 64;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

class CborDecoder {
  private offset = 0;
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  private assertAvailable(length: number): void {
    if (!Number.isSafeInteger(length) || length < 0 || this.offset + length > this.data.length) {
      throw new Error(`CBOR length ${length} exceeds remaining buffer size`);
    }
  }

  private readUint8(): number {
    this.assertAvailable(1);
    return this.data[this.offset++];
  }

  private readLength(additional: number): number {
    if (additional < 24) return additional;
    if (additional === 24) return this.readUint8();
    if (additional === 25) {
      this.assertAvailable(2);
      const val = this.view.getUint16(this.offset, false);
      this.offset += 2;
      return val;
    }
    if (additional === 26) {
      this.assertAvailable(4);
      const val = this.view.getUint32(this.offset, false);
      this.offset += 4;
      return val;
    }
    if (additional === 27) {
      this.assertAvailable(8);
      const big = this.view.getBigUint64(this.offset, false);
      this.offset += 8;
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error('CBOR length exceeds MAX_SAFE_INTEGER');
      }
      return Number(big);
    }
    throw new Error(`Unsupported CBOR additional info: ${additional}`);
  }

  private decodeArray(additional: number, depth: number): unknown[] {
    const len = this.readLength(additional);
    this.assertAvailable(len);
    const arr: unknown[] = [];
    for (let i = 0; i < len; i++) arr.push(this.decode(depth + 1));
    return arr;
  }

  private decodeMap(additional: number, depth: number): Record<string, unknown> {
    const len = this.readLength(additional);
    this.assertAvailable(len * 2);
    const obj: Record<string, unknown> = Object.create(null);
    for (let i = 0; i < len; i++) {
      const key = String(this.decode(depth + 1));
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Forbidden CBOR map key: ${key}`);
      }
      obj[key] = this.decode(depth + 1);
    }
    return obj;
  }

  private decodeSimple(additional: number): unknown {
    if (additional === 20) return false;
    if (additional === 21) return true;
    if (additional === 22) return null;
    if (additional === 23) return undefined;
    if (additional === 27) {
      this.assertAvailable(8);
      const val = this.view.getFloat64(this.offset, false);
      this.offset += 8;
      return val;
    }
    if (additional === 26) {
      this.assertAvailable(4);
      const val = this.view.getFloat32(this.offset, false);
      this.offset += 4;
      return val;
    }
    throw new Error(`Unsupported CBOR simple value: ${additional}`);
  }

  decode(depth = 0): unknown {
    if (depth > MAX_DECODE_DEPTH) {
      throw new Error(`CBOR nesting exceeds max depth of ${MAX_DECODE_DEPTH}`);
    }
    const initial = this.readUint8();
    const major = initial >> 5;
    const additional = initial & 0x1f;

    switch (major) {
      case 0:
        return this.readLength(additional);
      case 1:
        return -1 - this.readLength(additional);
      case 2: {
        const len = this.readLength(additional);
        this.assertAvailable(len);
        const bytes = this.data.slice(this.offset, this.offset + len);
        this.offset += len;
        return bytes;
      }
      case 3: {
        const len = this.readLength(additional);
        this.assertAvailable(len);
        const bytes = this.data.subarray(this.offset, this.offset + len);
        this.offset += len;
        return Buffer.from(bytes).toString('utf8');
      }
      case 4:
        return this.decodeArray(additional, depth);
      case 5:
        return this.decodeMap(additional, depth);
      case 6: {
        const tag = this.readLength(additional);
        const tagged = this.decode(depth + 1);
        if (tag === 1 && typeof tagged === 'number') {
          return new Date(tagged * 1000).toISOString();
        }
        return tagged;
      }
      case 7:
        return this.decodeSimple(additional);
      default:
        throw new Error(`Unsupported CBOR major type: ${major}`);
    }
  }
}

export function decodeCbor(bytes: Uint8Array): unknown {
  if (bytes.byteLength === 0) return {};
  return new CborDecoder(bytes).decode();
}
