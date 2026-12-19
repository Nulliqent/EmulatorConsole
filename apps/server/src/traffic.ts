import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { loadEmulatorCa, validatePath } from './proxy.js';

export const DEFAULT_TAP_PORT = 9299;
export const DEFAULT_MAX_ENTRIES = 500;
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
export const MAX_COLLECT_BYTES = 16 * 1024 * 1024;

export type TrafficFilter = 'all' | 'errors' | '501';

export interface TrafficEntry {
  id: number;
  timestamp: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  requestBody: string;
  responseBody: string;
  requestBodyTruncated: boolean;
  responseBodyTruncated: boolean;
  serviceHint?: string;
  operationHint?: string;
  error?: string;
}

export interface TrafficTapStatus {
  running: boolean;
  tapPort: number;
  targetPort: number | null;
  targetProtocol: 'http' | 'https';
  count: number;
  maxEntries: number;
  listenUrl: string;
}

export interface TrafficTapStartOptions {
  tapPort?: number;
  targetPort: number;
  targetProtocol?: 'http' | 'https';
  maxEntries?: number;
}

export interface TrafficQueryOptions {
  filter?: TrafficFilter;
  sinceId?: number;
  limit?: number;
}

export type TrafficEventListener = (entry: TrafficEntry) => void;

const REDACTED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-amz-security-token',
  'x-amz-signature',
  'cookie',
  'set-cookie',
]);

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/**
 * Redacts sensitive authentication and SigV4 signature material from HTTP headers.
 */
export function redactHeaders(headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    if (rawValue === undefined) continue;
    const key = rawKey.toLowerCase();
    const value = Array.isArray(rawValue) ? rawValue.join(', ') : String(rawValue);

    if (key === 'authorization' && value.startsWith('AWS4-HMAC-SHA256')) {
      result[key] = value
        .replace(/Credential=[^/,\s]+\//i, 'Credential=[REDACTED]/')
        .replace(/Signature=[0-9a-fA-F]+/i, 'Signature=[REDACTED]');
      continue;
    }

    if (REDACTED_HEADERS.has(key)) {
      result[key] = '[REDACTED]';
      continue;
    }

    result[key] = value;
  }
  return result;
}

/**
 * Extracts a best-effort AWS service and operation hint from request headers.
 */
export function extractOperationHints(headers: IncomingHttpHeaders): {
  serviceHint?: string;
  operationHint?: string;
} {
  let serviceHint: string | undefined;
  let operationHint: string | undefined;

  const auth = typeof headers.authorization === 'string' ? headers.authorization : undefined;
  if (auth) {
    const match = auth.match(/Credential=[^/]+\/[^/]+\/[^/]+\/([^/]+)\/aws4_request/i);
    if (match) serviceHint = match[1];
  }

  const target = typeof headers['x-amz-target'] === 'string' ? headers['x-amz-target'] : undefined;
  if (target) {
    const dotIdx = target.indexOf('.');
    if (dotIdx !== -1) {
      operationHint = target.slice(dotIdx + 1);
      if (!serviceHint) {
        serviceHint = target.slice(0, dotIdx);
      }
    } else {
      operationHint = target;
    }
  }

  return { serviceHint, operationHint };
}

/**
 * Formats an SSE frame for streaming traffic entries or control events.
 */
export function formatSseEvent(event: string, data: unknown, id?: number): string {
  const lines: string[] = [];
  if (id !== undefined) lines.push(`id: ${id}`);
  lines.push(`event: ${event}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  return `${lines.join('\n')}\n\n`;
}

export function matchesTrafficFilter(entry: TrafficEntry, filter: TrafficFilter = 'all'): boolean {
  if (filter === 'errors') return entry.status >= 400 || Boolean(entry.error);
  if (filter === '501') return entry.status === 501;
  return true;
}

function collectBodyWithLimit(
  stream: NodeJS.ReadableStream,
  maxPreviewBytes: number,
  hardMaxBytes = MAX_COLLECT_BYTES,
): Promise<{ raw: Buffer; preview: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const previewChunks: Buffer[] = [];
    let totalBytes = 0;
    let previewBytes = 0;
    let truncated = false;
    let settled = false;

    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > hardMaxBytes) {
        settled = true;
        reject(new Error(`Body exceeds maximum allowed size of ${hardMaxBytes} bytes`));
        return;
      }
      chunks.push(buf);
      if (previewBytes < maxPreviewBytes) {
        const remaining = maxPreviewBytes - previewBytes;
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
        previewChunks.push(slice);
        previewBytes += slice.length;
        if (buf.length > remaining) truncated = true;
      } else {
        truncated = true;
      }
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve({
        raw: Buffer.concat(chunks),
        preview: Buffer.concat(previewChunks).toString('utf8'),
        truncated,
      });
    });

    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sanitizeLoopbackPort(port: number, label: string): number {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid ${label}: ${port}. Expected integer 0-65535.`);
  }
  return port;
}

/**
 * Loopback-only HTTP traffic tap that forwards requests verbatim to the local
 * aws-emulator instance and records redacted request/response pairs in a ring buffer.
 */
export class TrafficTapManager {
  private server: http.Server | null = null;
  private tapPort = DEFAULT_TAP_PORT;
  private targetPort: number | null = null;
  private targetProtocol: 'http' | 'https' = 'https';
  private maxEntries = DEFAULT_MAX_ENTRIES;
  private entries: TrafficEntry[] = [];
  private nextId = 1;
  private emitter = new EventEmitter();

  constructor(options?: { tapPort?: number; maxEntries?: number }) {
    if (options?.tapPort !== undefined) {
      this.tapPort = sanitizeLoopbackPort(options.tapPort, 'tapPort');
    }
    if (options?.maxEntries !== undefined && options.maxEntries > 0) {
      this.maxEntries = options.maxEntries;
    }
  }

  getStatus(): TrafficTapStatus {
    return {
      running: this.server !== null && this.server.listening,
      tapPort: this.tapPort,
      targetPort: this.targetPort,
      targetProtocol: this.targetProtocol,
      count: this.entries.length,
      maxEntries: this.maxEntries,
      listenUrl: `http://127.0.0.1:${this.tapPort}`,
    };
  }

  getEntries(options: TrafficQueryOptions = {}): TrafficEntry[] {
    const filter = options.filter ?? 'all';
    const sinceId = options.sinceId ?? 0;
    let filtered = this.entries.filter(
      (entry) => entry.id > sinceId && matchesTrafficFilter(entry, filter),
    );
    if (options.limit !== undefined && options.limit > 0 && filtered.length > options.limit) {
      filtered = filtered.slice(filtered.length - options.limit);
    }
    return filtered;
  }

  clear(): void {
    this.entries = [];
    this.emitter.emit('clear');
  }

  recordEntry(partial: Omit<TrafficEntry, 'id'>): TrafficEntry {
    const entry: TrafficEntry = {
      ...partial,
      id: this.nextId++,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    this.emitter.emit('entry', entry);
    return entry;
  }

  subscribe(listener: TrafficEventListener): () => void {
    this.emitter.on('entry', listener);
    return () => {
      this.emitter.off('entry', listener);
    };
  }

  subscribeClear(listener: () => void): () => void {
    this.emitter.on('clear', listener);
    return () => {
      this.emitter.off('clear', listener);
    };
  }

  /**
   * Attaches a Node ServerResponse as an SSE stream for live traffic entries.
   */
  attachSseStream(res: ServerResponse, filter: TrafficFilter = 'all'): () => void {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });

    res.write(formatSseEvent('status', this.getStatus()));
    for (const entry of this.getEntries({ filter })) {
      res.write(formatSseEvent('entry', entry, entry.id));
    }

    const unsubEntry = this.subscribe((entry) => {
      if (matchesTrafficFilter(entry, filter)) {
        res.write(formatSseEvent('entry', entry, entry.id));
      }
    });

    const unsubClear = this.subscribeClear(() => {
      res.write(formatSseEvent('clear', { cleared: true }));
    });

    const cleanup = () => {
      unsubEntry();
      unsubClear();
    };

    res.on('close', cleanup);
    return cleanup;
  }

  async start(options: TrafficTapStartOptions): Promise<TrafficTapStatus> {
    const targetPort = sanitizeLoopbackPort(options.targetPort, 'targetPort');
    const tapPort = sanitizeLoopbackPort(options.tapPort ?? this.tapPort, 'tapPort');
    const targetProtocol = options.targetProtocol ?? 'https';

    if (options.maxEntries !== undefined && options.maxEntries > 0) {
      this.maxEntries = options.maxEntries;
    }

    if (this.server) {
      await this.stop();
    }

    this.tapPort = tapPort;
    this.targetPort = targetPort;
    this.targetProtocol = targetProtocol;

    const server = http.createServer((req, res) => {
      void this.handleProxyRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.tapPort, '127.0.0.1', () => {
        server.off('error', reject);
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          this.tapPort = addr.port;
        }
        resolve();
      });
    });

    this.server = server;
    return this.getStatus();
  }

  async stop(): Promise<TrafficTapStatus> {
    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
    return this.getStatus();
  }

  private async handleProxyRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startedAt = Date.now();
    const targetPort = this.targetPort;
    if (!targetPort) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Traffic tap target port is not configured.' }));
      return;
    }

    let path: string;
    try {
      path = validatePath(req.url ?? '/');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message }));
      return;
    }

    let reqBody: { raw: Buffer; preview: string; truncated: boolean };
    try {
      reqBody = await collectBodyWithLimit(req, DEFAULT_MAX_BODY_BYTES);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message }));
      return;
    }

    const { serviceHint, operationHint } = extractOperationHints(req.headers);
    const redactedReqHeaders = redactHeaders(req.headers);
    const method = req.method ?? 'GET';

    const forwardHeaders: http.OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
      forwardHeaders[key] = value;
    }
    forwardHeaders.host = `127.0.0.1:${targetPort}`;
    forwardHeaders['content-length'] = String(reqBody.raw.length);

    const agent =
      this.targetProtocol === 'https'
        ? new https.Agent({
            ca: loadEmulatorCa(targetPort),
            rejectUnauthorized: true,
          })
        : undefined;

    const requestOptions: https.RequestOptions = {
      hostname: '127.0.0.1',
      port: targetPort,
      path,
      method,
      headers: forwardHeaders,
      ...(agent ? { agent } : {}),
    };

    const transport = this.targetProtocol === 'https' ? https : http;

    const upstreamReq = transport.request(requestOptions, async (upstreamRes) => {
      try {
        const resBody = await collectBodyWithLimit(upstreamRes, DEFAULT_MAX_BODY_BYTES);
        const status = upstreamRes.statusCode ?? 502;
        const durationMs = Date.now() - startedAt;

        res.writeHead(status, upstreamRes.headers);
        res.end(resBody.raw);

        this.recordEntry({
          timestamp: new Date(startedAt).toISOString(),
          method,
          path,
          status,
          durationMs,
          requestHeaders: redactedReqHeaders,
          responseHeaders: redactHeaders(upstreamRes.headers),
          requestBody: reqBody.preview,
          responseBody: resBody.preview,
          requestBodyTruncated: reqBody.truncated,
          responseBodyTruncated: resBody.truncated,
          serviceHint,
          operationHint,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message }));
        }
        this.recordEntry({
          timestamp: new Date(startedAt).toISOString(),
          method,
          path,
          status: 502,
          durationMs: Date.now() - startedAt,
          requestHeaders: redactedReqHeaders,
          responseHeaders: {},
          requestBody: reqBody.preview,
          responseBody: '',
          requestBodyTruncated: reqBody.truncated,
          responseBodyTruncated: false,
          serviceHint,
          operationHint,
          error: message,
        });
      }
    });

    upstreamReq.on('error', (err) => {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: `Traffic tap upstream error: ${message}` }));
      }
      this.recordEntry({
        timestamp: new Date(startedAt).toISOString(),
        method,
        path,
        status: 502,
        durationMs: Date.now() - startedAt,
        requestHeaders: redactedReqHeaders,
        responseHeaders: {},
        requestBody: reqBody.preview,
        responseBody: '',
        requestBodyTruncated: reqBody.truncated,
        responseBodyTruncated: false,
        serviceHint,
        operationHint,
        error: message,
      });
    });

    if (reqBody.raw.length > 0) {
      upstreamReq.write(reqBody.raw);
    }
    upstreamReq.end();
  }
}

export const defaultTrafficTap = new TrafficTapManager();
