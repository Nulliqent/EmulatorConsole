import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TrafficTapManager,
  extractOperationHints,
  formatSseEvent,
  redactHeaders,
} from './traffic.js';

describe('redactHeaders', () => {
  it('redacts SigV4 signature and sensitive headers while preserving safe headers', () => {
    const redacted = redactHeaders({
      Authorization:
        'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261219/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=abcdef0123456789',
      'X-Amz-Security-Token': 'secret-session-token',
      'X-Amz-Signature': 'raw-signature',
      Cookie: 'session=abc',
      'Content-Type': 'application/x-amz-json-1.0',
      'X-Amz-Target': 'DynamoDB_20120810.ListTables',
    });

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
});
