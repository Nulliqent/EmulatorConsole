import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { loadEmulatorCa, validatePath } from './proxy.js';

export const DEFAULT_TAP_PORT = 9298;
export const DEFAULT_MAX_ENTRIES = 500;
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
export const MAX_COLLECT_BYTES = 16 * 1024 * 1024;
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000;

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
  emulatorHomeDir?: string;
  upstreamTimeoutMs?: number;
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
      if (!/Credential=[^/,\s]+\//i.test(value)) {
        result[key] = '[REDACTED]';
        continue;
      }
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

export interface RedactPayloadOptions {
  serviceHint?: string;
  operationHint?: string;
  contentType?: string;
}

const ALWAYS_REDACTED_KEYS = new Set([
  'secretstring',
  'secretbinary',
  'secretaccesskey',
  'sessiontoken',
  'securitytoken',
  'password',
  'clientsecret',
  'privatekey',
  'plaintext',
]);

const REDACTED_QUERY_PARAMS = new Set([
  'x-amz-credential',
  'x-amz-security-token',
  'x-amz-signature',
  'awsaccesskeyid',
  'signature',
  'sessiontoken',
]);

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Redacts sensitive SigV4 and credential query parameters from a request path
 * before storing or broadcasting it in traffic entries.
 */
export function redactPath(rawPath: string): string {
  const qIdx = rawPath.indexOf('?');
  if (qIdx === -1) return rawPath;
  const pathname = rawPath.slice(0, qIdx);
  const queryPart = rawPath.slice(qIdx + 1);
  const hashIdx = queryPart.indexOf('#');
  const queryString = hashIdx === -1 ? queryPart : queryPart.slice(0, hashIdx);
  const hash = hashIdx === -1 ? '' : queryPart.slice(hashIdx);

  if (!queryString) return rawPath;

  const redactedPairs = queryString.split('&').map((pair) => {
    const eqIdx = pair.indexOf('=');
    const rawKey = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
    const decodedKey = safeDecodeURIComponent(rawKey).toLowerCase();
    if (REDACTED_QUERY_PARAMS.has(decodedKey)) {
      return `${rawKey}=[REDACTED]`;
    }
    return pair;
  });

  return `${pathname}?${redactedPairs.join('&')}${hash}`;
}

function stripHopByHopHeaders(headers: IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
    out[key] = value;
  }
  return out;
}

const SSM_OPERATIONS = new Set([
  'putparameter',
  'getparameter',
  'getparameters',
  'getparametersbypath',
]);

function isSsmContext(options: RedactPayloadOptions): boolean {
  const service = options.serviceHint?.toLowerCase() ?? '';
  const operation = options.operationHint?.toLowerCase() ?? '';
  return service === 'ssm' || service === 'amazonssm' || SSM_OPERATIONS.has(operation);
}

function getSensitiveKeys(options: RedactPayloadOptions): Set<string> {
  if (!isSsmContext(options)) return ALWAYS_REDACTED_KEYS;
  return new Set([...ALWAYS_REDACTED_KEYS, 'value']);
}

function redactJsonValue(
  node: unknown,
  sensitiveKeys: Set<string>,
): { value: unknown; changed: boolean } {
  if (Array.isArray(node)) {
    let changed = false;
    const next = node.map((item) => {
      const res = redactJsonValue(item, sensitiveKeys);
      if (res.changed) changed = true;
      return res.value;
    });
    return { value: changed ? next : node, changed };
  }

  if (node !== null && typeof node === 'object') {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (sensitiveKeys.has(key.toLowerCase())) {
        next[key] = '[REDACTED]';
        changed = true;
        continue;
      }
      const res = redactJsonValue(value, sensitiveKeys);
      next[key] = res.value;
      if (res.changed) changed = true;
    }
    return { value: changed ? next : node, changed };
  }

  return { value: node, changed: false };
}

function maskJsonLikeFields(text: string, keyPattern: string): string {
  const re = new RegExp(
    `("(?:${keyPattern})"\\s*:\\s*)(?:"(?:\\\\.|[^"\\\\])*(?:"|$)|[^,}\\]]*)`,
    'gi',
  );
  return text.replace(re, '$1"[REDACTED]"');
}

function maskXmlFields(text: string, keyPattern: string): string {
  const re = new RegExp(
    `(<(?:[\\w.-]+:)?(?:${keyPattern})(?:\\s[^>]*)?>)(<!\\[CDATA\\[[\\s\\S]*?(?:\\]\\]>|$)|[^<]*)(</(?:[\\w.-]+:)?(?:${keyPattern})>|$)`,
    'gi',
  );
  return text.replace(re, '$1[REDACTED]$3');
}

function maskFormFields(text: string, keyPattern: string): string {
  const re = new RegExp(`(^|[&?;])((?:${keyPattern})=)([^&#\\r\\n]*)`, 'gi');
  return text.replace(re, '$1$2[REDACTED]');
}

function maskTextFields(text: string, sensitiveKeys: Set<string>): string {
  const keyPattern = [...sensitiveKeys].join('|');
  return maskFormFields(
    maskXmlFields(maskJsonLikeFields(text, keyPattern), keyPattern),
    keyPattern,
  );
}

/**
 * Pure payload redactor that masks secret-bearing fields before truncation,
 * ring-buffer storage, or SSE broadcast.
 */
export function redactPayload(body: string, options: RedactPayloadOptions = {}): string {
  if (!body) return '';
  const sensitiveKeys = getSensitiveKeys(options);
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const { value, changed } = redactJsonValue(parsed, sensitiveKeys);
      return changed ? JSON.stringify(value) : body;
    } catch {
      return maskTextFields(body, sensitiveKeys);
    }
  }
  return maskTextFields(body, sensitiveKeys);
}

/**
 * Extracts a best-effort AWS service and operation hint from request headers,
 * URL query string, or form-urlencoded body.
 */
export function extractOperationHints(
  headers: IncomingHttpHeaders,
  requestPath?: string,
  formBody?: string,
): {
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

  if (!operationHint && requestPath) {
    const actionMatch = requestPath.match(/[?&]Action=([^&#]+)/i);
    if (actionMatch) operationHint = safeDecodeURIComponent(actionMatch[1]);
  }

  if (!operationHint && formBody) {
    const actionMatch = formBody.match(/(?:^|&)Action=([^&#]+)/i);
    if (actionMatch) operationHint = safeDecodeURIComponent(actionMatch[1]);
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

function prepareRedactedPreview(
  raw: Buffer,
  maxPreviewBytes: number,
  options: RedactPayloadOptions,
): { preview: string; truncated: boolean } {
  if (raw.length === 0) return { preview: '', truncated: false };
  const redacted = redactPayload(raw.toString('utf8'), options);
  const redactedBuf = Buffer.from(redacted, 'utf8');
  if (redactedBuf.length <= maxPreviewBytes) {
    return { preview: redacted, truncated: false };
  }
  return {
    preview: redactedBuf.subarray(0, maxPreviewBytes).toString('utf8'),
    truncated: true,
  };
}

function collectBodyWithLimit(
  stream: NodeJS.ReadableStream,
  hardMaxBytes = MAX_COLLECT_BYTES,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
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
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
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
  private upstreamTimeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS;
  private emulatorHomeDir: string | undefined;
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
    const redactOpts: RedactPayloadOptions = {
      serviceHint: partial.serviceHint,
      operationHint: partial.operationHint,
    };
    return this.pushEntry({
      ...partial,
      path: redactPath(partial.path),
      requestBody: redactPayload(partial.requestBody, redactOpts),
      responseBody: redactPayload(partial.responseBody, redactOpts),
    });
  }

  private pushEntry(partial: Omit<TrafficEntry, 'id'>): TrafficEntry {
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

    const safeWrite = (chunk: string) => {
      if (res.destroyed || res.writableEnded) return;
      res.write(chunk);
    };

    safeWrite(formatSseEvent('status', this.getStatus()));
    for (const entry of this.getEntries({ filter })) {
      safeWrite(formatSseEvent('entry', entry, entry.id));
    }

    const unsubEntry = this.subscribe((entry) => {
      if (matchesTrafficFilter(entry, filter)) {
        safeWrite(formatSseEvent('entry', entry, entry.id));
      }
    });

    const unsubClear = this.subscribeClear(() => {
      safeWrite(formatSseEvent('clear', { cleared: true }));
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
    this.emulatorHomeDir = options.emulatorHomeDir;
    this.upstreamTimeoutMs =
      options.upstreamTimeoutMs !== undefined && options.upstreamTimeoutMs > 0
        ? options.upstreamTimeoutMs
        : DEFAULT_UPSTREAM_TIMEOUT_MS;

    const server = http.createServer((req, res) => {
      void this.handleProxyRequest(req, res).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message }));
        }
      });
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

    let reqRaw: Buffer;
    try {
      reqRaw = await collectBodyWithLimit(req, MAX_COLLECT_BYTES);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message }));
      return;
    }

    const reqContentType =
      typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined;
    const reqFormHint =
      reqContentType?.includes('application/x-www-form-urlencoded') && reqRaw.length <= 64 * 1024
        ? reqRaw.toString('utf8')
        : undefined;
    const { serviceHint, operationHint } = extractOperationHints(req.headers, path, reqFormHint);
    const reqPreview = prepareRedactedPreview(reqRaw, DEFAULT_MAX_BODY_BYTES, {
      serviceHint,
      operationHint,
      contentType: reqContentType,
    });
    const redactedReqHeaders = redactHeaders(req.headers);
    const method = req.method ?? 'GET';

    const redactedPath = redactPath(path);
    const forwardHeaders = stripHopByHopHeaders(req.headers);
    forwardHeaders.host = `127.0.0.1:${targetPort}`;
    forwardHeaders['content-length'] = String(reqRaw.length);

    const agent =
      this.targetProtocol === 'https'
        ? new https.Agent({
            ca: loadEmulatorCa(targetPort, this.emulatorHomeDir),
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
    let timedOut = false;

    const upstreamReq = transport.request(requestOptions, async (upstreamRes) => {
      try {
        const resRaw = await collectBodyWithLimit(upstreamRes, MAX_COLLECT_BYTES);
        const status = upstreamRes.statusCode ?? 502;
        const durationMs = Date.now() - startedAt;

        const outResHeaders = stripHopByHopHeaders(upstreamRes.headers);
        outResHeaders['content-length'] = String(resRaw.length);
        res.writeHead(status, outResHeaders);
        res.end(resRaw);

        const resContentType =
          typeof upstreamRes.headers['content-type'] === 'string'
            ? upstreamRes.headers['content-type']
            : undefined;
        const resPreview = prepareRedactedPreview(resRaw, DEFAULT_MAX_BODY_BYTES, {
          serviceHint,
          operationHint,
          contentType: resContentType,
        });

        this.pushEntry({
          timestamp: new Date(startedAt).toISOString(),
          method,
          path: redactedPath,
          status,
          durationMs,
          requestHeaders: redactedReqHeaders,
          responseHeaders: redactHeaders(upstreamRes.headers),
          requestBody: reqPreview.preview,
          responseBody: resPreview.preview,
          requestBodyTruncated: reqPreview.truncated,
          responseBodyTruncated: resPreview.truncated,
          serviceHint,
          operationHint,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message }));
        }
        this.pushEntry({
          timestamp: new Date(startedAt).toISOString(),
          method,
          path: redactedPath,
          status: 502,
          durationMs: Date.now() - startedAt,
          requestHeaders: redactedReqHeaders,
          responseHeaders: {},
          requestBody: reqPreview.preview,
          responseBody: '',
          requestBodyTruncated: reqPreview.truncated,
          responseBodyTruncated: false,
          serviceHint,
          operationHint,
          error: message,
        });
      }
    });

    upstreamReq.setTimeout(this.upstreamTimeoutMs, () => {
      timedOut = true;
      const timeoutMsg = `Traffic tap upstream timeout after ${this.upstreamTimeoutMs}ms`;
      upstreamReq.destroy(new Error(timeoutMsg));
    });

    upstreamReq.on('error', (err) => {
      const message = err instanceof Error ? err.message : String(err);
      const status = timedOut ? 504 : 502;
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: timedOut ? message : `Traffic tap upstream error: ${message}` }));
      }
      this.pushEntry({
        timestamp: new Date(startedAt).toISOString(),
        method,
        path: redactedPath,
        status,
        durationMs: Date.now() - startedAt,
        requestHeaders: redactedReqHeaders,
        responseHeaders: {},
        requestBody: reqPreview.preview,
        responseBody: '',
        requestBodyTruncated: reqPreview.truncated,
        responseBodyTruncated: false,
        serviceHint,
        operationHint,
        error: message,
      });
    });

    if (reqRaw.length > 0) {
      upstreamReq.write(reqRaw);
    }
    upstreamReq.end();
  }
}

export const defaultTrafficTap = new TrafficTapManager();
