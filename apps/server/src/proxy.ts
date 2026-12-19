import { readFileSync, existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { signRequestSigV4, type SigV4Credentials } from '@emulator-console/smithy-core';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Extracts hostname from a Host header value (handling IPv6 brackets and ports).
 */
export function extractHostname(hostHeader: string): string | null {
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.startsWith('[')) {
    const closeBracket = trimmed.indexOf(']');
    if (closeBracket < 0) return null;
    return trimmed.slice(0, closeBracket + 1);
  }
  const colonCount = (trimmed.match(/:/g) ?? []).length;
  if (colonCount === 1) {
    return trimmed.split(':')[0];
  }
  return trimmed;
}

/**
 * Verifies that an HTTP Host header refers exclusively to a loopback address.
 */
export function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const hostname = extractHostname(hostHeader);
  return hostname !== null && LOOPBACK_HOSTNAMES.has(hostname);
}

/**
 * Verifies that an optional HTTP Origin header refers exclusively to a loopback address.
 */
export function isAllowedOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    return LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Validates that a target port is an integer between 1 and 65535.
 */
export function validatePort(port: unknown): number {
  const num = typeof port === 'number' ? port : Number(port);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`Invalid port: ${String(port)}. Must be an integer between 1 and 65535.`);
  }
  return num;
}

/**
 * Validates a request path to prevent SSRF, open redirects, and header injection.
 */
export function validatePath(path: string): string {
  if (typeof path !== 'string' || !path.startsWith('/')) {
    throw new Error('Invalid path: must start with "/"');
  }
  if (path.startsWith('//')) {
    throw new Error('Invalid path: protocol-relative paths are not allowed');
  }
  if (path.includes('\r') || path.includes('\n')) {
    throw new Error('Invalid path: control characters are not allowed');
  }
  if (path.includes('..') || /%2e%2e/i.test(path)) {
    throw new Error('Invalid path: path traversal segments are not allowed');
  }
  if (/%0[ad]/i.test(path)) {
    throw new Error('Invalid path: control characters are not allowed');
  }
  return path;
}

/**
 * Loads the per-instance emulator CA certificate from `~/.aws/emulator/<validated-port>/ca.pem`.
 */
export function loadEmulatorCa(port: number, emulatorHomeDir?: string): Buffer | undefined {
  const validPort = validatePort(port);
  const baseDir = emulatorHomeDir ?? join(homedir(), '.aws', 'emulator');
  const caPath = join(baseDir, String(validPort), 'ca.pem');
  if (!existsSync(caPath)) {
    return undefined;
  }
  return readFileSync(caPath);
}

export interface ProxyExecutionOptions {
  port: number;
  method: string;
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  useTls?: boolean;
  emulatorHomeDir?: string;
  sigv4?: {
    service: string;
    region: string;
    credentials: SigV4Credentials;
    now?: Date;
  };
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface ProxyExecutionResult {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);

/**
 * Executes an HTTP or HTTPS request strictly pinned to `127.0.0.1:<validated-port>`.
 * Uses a per-request `https.Agent({ ca })` when TLS is enabled and a CA cert exists.
 */
export async function executeProxyRequest(
  opts: ProxyExecutionOptions,
): Promise<ProxyExecutionResult> {
  const validPort = validatePort(opts.port);
  const validPath = validatePath(opts.path);
  if (typeof opts.method !== 'string') {
    throw new Error(`Invalid HTTP method: ${String(opts.method)}`);
  }
  const method = opts.method.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    throw new Error(`Invalid HTTP method: ${opts.method}`);
  }

  const useTls = opts.useTls ?? true;
  const scheme = useTls ? 'https' : 'http';
  const url = new URL(`${scheme}://127.0.0.1:${validPort}${validPath}`);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      url.searchParams.set(k, v);
    }
  }

  const outHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    const lower = k.toLowerCase();
    // Never allow callers to override Host or connection framing headers
    if (lower === 'host' || lower === 'connection' || lower === 'content-length') continue;
    outHeaders[lower] = v;
  }
  outHeaders.host = `127.0.0.1:${validPort}`;

  let finalHeaders = outHeaders;
  if (opts.sigv4) {
    const signed = signRequestSigV4({
      method,
      url: url.toString(),
      headers: outHeaders,
      body: opts.body,
      service: opts.sigv4.service,
      region: opts.sigv4.region,
      credentials: opts.sigv4.credentials,
      now: opts.sigv4.now,
    });
    finalHeaders = signed.headers;
  }

  const bodyBuf =
    opts.body === undefined
      ? undefined
      : typeof opts.body === 'string'
        ? Buffer.from(opts.body, 'utf8')
        : Buffer.from(opts.body);

  if (bodyBuf && bodyBuf.byteLength > 0) {
    finalHeaders['content-length'] = String(bodyBuf.byteLength);
  }

  const ca = useTls ? loadEmulatorCa(validPort, opts.emulatorHomeDir) : undefined;
  const agent = useTls
    ? new HttpsAgent({
        ca,
        rejectUnauthorized: true,
      })
    : undefined;

  return new Promise<ProxyExecutionResult>((resolve, reject) => {
    const requester = useTls ? httpsRequest : httpRequest;
    const req = requester(
      {
        hostname: '127.0.0.1',
        port: validPort,
        method,
        path: `${url.pathname}${url.search}`,
        headers: finalHeaders,
        agent,
        timeout: opts.timeoutMs ?? 15000,
      },
      (res) => {
        const maxBytes = opts.maxResponseBytes ?? MAX_RESPONSE_BYTES;
        let totalBytes = 0;
        let exceeded = false;
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          if (exceeded) return;
          totalBytes += chunk.byteLength;
          if (totalBytes > maxBytes) {
            exceeded = true;
            const err = new Error(`Proxy response exceeds maximum size of ${maxBytes} bytes`);
            res.destroy(err);
            req.destroy(err);
            reject(err);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (exceeded) return;
          const respHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              respHeaders[k.toLowerCase()] = v.join(', ');
            } else if (typeof v === 'string') {
              respHeaders[k.toLowerCase()] = v;
            }
          }
          resolve({
            status: res.statusCode ?? 500,
            headers: respHeaders,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', (err) => {
          if (exceeded) return;
          exceeded = true;
          reject(err);
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Proxy request timed out after ${opts.timeoutMs ?? 15000}ms`));
    });
    req.on('error', reject);

    if (bodyBuf && bodyBuf.byteLength > 0) {
      req.write(bodyBuf);
    }
    req.end();
  });
}
