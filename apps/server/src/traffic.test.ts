import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_COLLECT_BYTES,
  TrafficTapManager,
  extractOperationHints,
  formatSseEvent,
  redactHeaders,
} from './traffic.js';

describe('redactHeaders', () => {
  it('redacts SigV4 signature, access key ID, and sensitive headers while preserving safe headers', () => {
    const redacted = redactHeaders({
      Authorization:
        'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261219/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=abcdef0123456789',
      'X-Amz-Security-Token': 'secret-session-token',
      'X-Amz-Signature': 'raw-signature',
      Cookie: 'session=abc',
      'Content-Type': 'application/x-amz-json-1.0',
      'X-Amz-Target': 'DynamoDB_20120810.ListTables',
    });

    expect(redacted.authorization).toContain('Credential=[REDACTED]/');
    expect(redacted.authorization).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(redacted.authorization).toContain('Signature=[REDACTED]');
    expect(redacted.authorization).not.toContain('abcdef0123456789');
    expect(redacted['x-amz-security-token']).toBe('[REDACTED]');
    expect(redacted['x-amz-signature']).toBe('[REDACTED]');
    expect(redacted.cookie).toBe('[REDACTED]');
    expect(redacted['content-type']).toBe('application/x-amz-json-1.0');
    expect(redacted['x-amz-target']).toBe('DynamoDB_20120810.ListTables');
  });
});

describe('extractOperationHints & formatSseEvent', () => {
  it('extracts service and operation hints from AWS headers', () => {
    const hints = extractOperationHints({
      authorization:
        'AWS4-HMAC-SHA256 Credential=test/20261219/us-east-1/dynamodb/aws4_request, SignedHeaders=host, Signature=1234',
      'x-amz-target': 'DynamoDB_20120810.ListTables',
    });
    expect(hints).toEqual({ serviceHint: 'dynamodb', operationHint: 'ListTables' });
  });

  it('formats SSE events cleanly', () => {
    const frame = formatSseEvent('entry', { id: 7, status: 200 }, 7);
    expect(frame).toBe('id: 7\nevent: entry\ndata: {"id":7,"status":200}\n\n');
  });
});

describe('TrafficTapManager', () => {
  const serversToClose: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      const close = serversToClose.pop();
      if (close) await close();
    }
  });

  it('enforces ring buffer capacity, supports filtering, clear, and subscriptions', () => {
    const manager = new TrafficTapManager({ maxEntries: 3 });
    const received: number[] = [];
    const unsubscribe = manager.subscribe((entry) => received.push(entry.id));

    for (const status of [200, 404, 501, 201]) {
      manager.recordEntry({
        timestamp: new Date().toISOString(),
        method: 'POST',
        path: '/',
        status,
        durationMs: 12,
        requestHeaders: {},
        responseHeaders: {},
        requestBody: '',
        responseBody: '',
        requestBodyTruncated: false,
        responseBodyTruncated: false,
      });
    }

    unsubscribe();
    expect(received).toEqual([1, 2, 3, 4]);
    expect(manager.getEntries().map((e) => e.status)).toEqual([404, 501, 201]);
    expect(manager.getEntries({ filter: 'errors' }).map((e) => e.status)).toEqual([404, 501]);
    expect(manager.getEntries({ filter: '501' }).map((e) => e.status)).toEqual([501]);
    expect(manager.getEntries({ sinceId: 2 }).map((e) => e.id)).toEqual([3, 4]);

    const onClear = vi.fn();
    manager.subscribeClear(onClear);
    manager.clear();
    expect(manager.getEntries()).toEqual([]);
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('forwards loopback HTTP traffic verbatim and records redacted entries', async () => {
    const target = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            method: req.method,
            url: req.url,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      });
    });

    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetAddr = target.address();
    if (!targetAddr || typeof targetAddr === 'string') throw new Error('Expected TCP address');
    serversToClose.push(() => new Promise<void>((resolve) => target.close(() => resolve())));

    const tap = new TrafficTapManager();
    const status = await tap.start({
      tapPort: 0,
      targetPort: targetAddr.port,
      targetProtocol: 'http',
    });
    serversToClose.push(async () => {
      await tap.stop();
    });

    expect(status.running).toBe(true);

    const response = await fetch(`http://127.0.0.1:${status.tapPort}/?list-type=2`, {
      method: 'POST',
      headers: {
        authorization:
          'AWS4-HMAC-SHA256 Credential=test/20261219/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=deadbeef',
        'content-type': 'text/plain',
      },
      body: 'hello-tap',
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { method: string; url: string; body: string };
    expect(body).toEqual({
      method: 'POST',
      url: '/?list-type=2',
      body: 'hello-tap',
    });

    const entries = tap.getEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].status).toBe(200);
    expect(entries[0].serviceHint).toBe('s3');
    expect(entries[0].requestHeaders.authorization).toContain('Signature=[REDACTED]');
    expect(entries[0].requestHeaders.authorization).not.toContain('deadbeef');
    expect(entries[0].requestBody).toBe('hello-tap');
  });

  it('rejects invalid traversal paths with 400 (M-1)', async () => {
    const target = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('should not reach');
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetAddr = target.address();
    if (!targetAddr || typeof targetAddr === 'string') throw new Error('Expected TCP address');
    serversToClose.push(() => new Promise<void>((resolve) => target.close(() => resolve())));

    const tap = new TrafficTapManager();
    const status = await tap.start({
      tapPort: 0,
      targetPort: targetAddr.port,
      targetProtocol: 'http',
    });
    serversToClose.push(() => tap.stop());

    for (const badPath of ['/../secret', '/%2e%2e/secret']) {
      const res = await new Promise<{ statusCode?: number; body: string }>((resolve, reject) => {
        const req = http.request(
          { hostname: '127.0.0.1', port: status.tapPort, path: badPath, method: 'GET' },
          (incoming) => {
            const chunks: Buffer[] = [];
            incoming.on('data', (c: Buffer) => chunks.push(c));
            incoming.on('end', () =>
              resolve({ statusCode: incoming.statusCode, body: Buffer.concat(chunks).toString('utf8') }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain('Invalid path');
    }
  });

  it('strips hop-by-hop headers before forwarding upstream (M-1)', async () => {
    let receivedHeaders: http.IncomingHttpHeaders = {};
    const target = http.createServer((req, res) => {
      receivedHeaders = req.headers;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetAddr = target.address();
    if (!targetAddr || typeof targetAddr === 'string') throw new Error('Expected TCP address');
    serversToClose.push(() => new Promise<void>((resolve) => target.close(() => resolve())));

    const tap = new TrafficTapManager();
    const status = await tap.start({
      tapPort: 0,
      targetPort: targetAddr.port,
      targetProtocol: 'http',
    });
    serversToClose.push(() => tap.stop());

    const res = await new Promise<number | undefined>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: status.tapPort,
          path: '/check',
          method: 'GET',
          headers: {
            connection: 'keep-alive',
            'keep-alive': 'timeout=5',
            te: 'trailers',
            upgrade: 'h2c',
            'x-safe': 'preserved',
          },
        },
        (incoming) => {
          incoming.resume();
          incoming.on('end', () => resolve(incoming.statusCode));
        },
      );
      req.on('error', reject);
      req.end();
    });

    expect(res).toBe(200);
    expect(receivedHeaders['x-safe']).toBe('preserved');
    expect(receivedHeaders['keep-alive']).toBeUndefined();
    expect(receivedHeaders.te).toBeUndefined();
    expect(receivedHeaders.trailer).toBeUndefined();
    expect(receivedHeaders.upgrade).toBeUndefined();
    expect(receivedHeaders['transfer-encoding']).toBeUndefined();
  });

  it('returns 413 when request body exceeds MAX_COLLECT_BYTES (H-2)', async () => {
    const target = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetAddr = target.address();
    if (!targetAddr || typeof targetAddr === 'string') throw new Error('Expected TCP address');
    serversToClose.push(() => new Promise<void>((resolve) => target.close(() => resolve())));

    const tap = new TrafficTapManager();
    const status = await tap.start({
      tapPort: 0,
      targetPort: targetAddr.port,
      targetProtocol: 'http',
    });
    serversToClose.push(() => tap.stop());

    const oversized = Buffer.alloc(MAX_COLLECT_BYTES + 1, 0x61);
    const res = await new Promise<{ statusCode?: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: status.tapPort,
          path: '/upload',
          method: 'POST',
          headers: { 'content-length': String(oversized.length) },
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on('data', (c: Buffer) => chunks.push(c));
          incoming.on('end', () =>
            resolve({ statusCode: incoming.statusCode, body: Buffer.concat(chunks).toString('utf8') }),
          );
        },
      );
      req.on('error', reject);
      req.end(oversized);
    });

    expect(res.statusCode).toBe(413);
    expect(res.body).toContain('exceeds maximum allowed size');
  });

  it('refuses untrusted self-signed HTTPS upstream certificates (H-1)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emulator-console-tls-'));
    serversToClose.push(async () => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const keyPath = path.join(tmpDir, 'key.pem');
    const certPath = path.join(tmpDir, 'cert.pem');
    execFileSync('openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
    ]);

    const target = https.createServer(
      { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
      (_req, res) => {
        res.writeHead(200);
        res.end('should not trust');
      },
    );
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetAddr = target.address();
    if (!targetAddr || typeof targetAddr === 'string') throw new Error('Expected TCP address');
    serversToClose.push(() => new Promise<void>((resolve) => target.close(() => resolve())));

    const tap = new TrafficTapManager();
    const status = await tap.start({
      tapPort: 0,
      targetPort: targetAddr.port,
      targetProtocol: 'https',
    });
    serversToClose.push(() => tap.stop());

    const res = await fetch(`http://127.0.0.1:${status.tapPort}/`);
    expect(res.status).toBe(502);
  });
});
