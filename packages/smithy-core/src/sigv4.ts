import { createHash, createHmac } from 'node:crypto';

export interface SigV4Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface SignRequestInput {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  service: string;
  region: string;
  credentials: SigV4Credentials;
  now?: Date;
}

export interface SignedRequest {
  headers: Record<string, string>;
  amzDate: string;
  credentialScope: string;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
}

const ALGORITHM = 'AWS4-HMAC-SHA256';
const EMPTY_PAYLOAD_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: Uint8Array | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function hmacHex(key: Uint8Array | string, data: string): string {
  return createHmac('sha256', key).update(data, 'utf8').digest('hex');
}

/**
 * Formats a Date into AWS SigV4 basic ISO-8601 format (`YYYYMMDDTHHMMSSZ`).
 */
export function formatAmzDate(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

/**
 * RFC 3986 URI encoding required by AWS SigV4.
 */
export function uriEncode(value: string, encodeSlash = true): string {
  let encoded = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (
      (ch >= 'A' && ch <= 'Z') ||
      (ch >= 'a' && ch <= 'z') ||
      (ch >= '0' && ch <= '9') ||
      ch === '_' ||
      ch === '-' ||
      ch === '~' ||
      ch === '.'
    ) {
      encoded += ch;
    } else if (ch === '/' && !encodeSlash) {
      encoded += '/';
    } else {
      const bytes = Buffer.from(ch, 'utf8');
      for (const byte of bytes) {
        encoded += '%' + byte.toString(16).toUpperCase().padStart(2, '0');
      }
    }
  }
  return encoded;
}

function buildCanonicalUri(pathname: string, service: string): string {
  const normalized = pathname || '/';
  // S3 uses single-encoding of the path segments as-is without double encoding
  if (service === 's3') {
    return normalized
      .split('/')
      .map((segment) => {
        try {
          return uriEncode(decodeURIComponent(segment), true);
        } catch {
          return uriEncode(segment, true);
        }
      })
      .join('/');
  }
  const encoded = normalized
    .split('/')
    .map((segment) => uriEncode(segment, true))
    .join('/');
  return encoded.startsWith('/') ? encoded : `/${encoded}`;
}

function buildCanonicalQueryString(searchParams: URLSearchParams): string {
  const pairs: Array<[string, string]> = [];
  searchParams.forEach((value, key) => {
    pairs.push([uriEncode(key, true), uriEncode(value, true)]);
  });
  pairs.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

function normalizeHeaderValue(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string,
): Buffer {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

/**
 * Signs an HTTP request using AWS Signature Version 4 (SigV4).
 */
export function signRequestSigV4(input: SignRequestInput): SignedRequest {
  const parsedUrl = new URL(input.url);
  const now = input.now ?? new Date();
  const amzDate = formatAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;

  const payloadHash =
    input.body === undefined ||
    (typeof input.body === 'string' && input.body.length === 0) ||
    (input.body instanceof Uint8Array && input.body.byteLength === 0)
      ? EMPTY_PAYLOAD_HASH
      : sha256Hex(input.body);

  const normalizedHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    const lower = k.toLowerCase();
    if (lower === 'authorization') continue;
    normalizedHeaders[lower] = normalizeHeaderValue(v);
  }

  if (!normalizedHeaders.host) {
    normalizedHeaders.host = parsedUrl.host;
  }
  normalizedHeaders['x-amz-date'] = amzDate;
  normalizedHeaders['x-amz-content-sha256'] = payloadHash;
  if (input.credentials.sessionToken) {
    normalizedHeaders['x-amz-security-token'] = input.credentials.sessionToken;
  }

  const sortedHeaderKeys = Object.keys(normalizedHeaders).sort();
  const canonicalHeaders = sortedHeaderKeys
    .map((key) => `${key}:${normalizedHeaders[key]}\n`)
    .join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalUri = buildCanonicalUri(parsedUrl.pathname, input.service);
  const canonicalQueryString = buildCanonicalQueryString(parsedUrl.searchParams);

  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = [
    ALGORITHM,
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(
    input.credentials.secretAccessKey,
    dateStamp,
    input.region,
    input.service,
  );
  const signature = hmacHex(signingKey, stringToSign);

  const authorization = `${ALGORITHM} Credential=${input.credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    headers: {
      ...normalizedHeaders,
      authorization,
    },
    amzDate,
    credentialScope,
    canonicalRequest,
    stringToSign,
    signature,
  };
}
