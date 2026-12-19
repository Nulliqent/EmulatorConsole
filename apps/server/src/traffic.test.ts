import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_TAP_PORT,
  MAX_COLLECT_BYTES,
  TrafficTapManager,
  extractOperationHints,
  formatSseEvent,
  redactHeaders,
  redactPath,
  redactPayload,
} from './traffic.js';

describe('DEFAULT_TAP_PORT', () => {
  it('defaults to 9298 matching docker-compose.yml', () => {
    expect(DEFAULT_TAP_PORT).toBe(9298);
    expect(new TrafficTapManager().getStatus().tapPort).toBe(9298);
  });
});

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

  it('falls back to [REDACTED] for malformed AWS4-HMAC-SHA256 Authorization headers', () => {
    const redacted = redactHeaders({
      Authorization: 'AWS4-HMAC-SHA256 malformed-header-without-credential-slash',
    });
    expect(redacted.authorization).toBe('[REDACTED]');
  });
});

describe('redactPath', () => {
  it('redacts sensitive query parameters case-insensitively while preserving safe params', () => {
    const raw =
      '/?list-type=2&X-Amz-Credential=AKIAEXAMPLE%2F20261219%2Fus-east-1%2Fs3%2Faws4_request&x-amz-security-token=tok&X-Amz-Signature=deadbeef&AWSAccessKeyId=AKIA2&signature=sig2&SessionToken=sess2';
    const redacted = redactPath(raw);
    expect(redacted).toContain('list-type=2');
    expect(redacted).toContain('X-Amz-Credential=[REDACTED]');
    expect(redacted).toContain('x-amz-security-token=[REDACTED]');
    expect(redacted).toContain('X-Amz-Signature=[REDACTED]');
    expect(redacted).toContain('AWSAccessKeyId=[REDACTED]');
    expect(redacted).toContain('signature=[REDACTED]');
    expect(redacted).toContain('SessionToken=[REDACTED]');
    expect(redacted).not.toContain('AKIAEXAMPLE');
    expect(redacted).not.toContain('deadbeef');
    expect(redacted).not.toContain('AKIA2');
    expect(redacted).not.toContain('sig2');
    expect(redacted).not.toContain('sess2');
    expect(redactPath('/plain/path')).toBe('/plain/path');
  });
});

describe('redactPayload', () => {
  it('redacts Secrets Manager SecretString and SecretBinary across create/put/update/get JSON payloads', () => {
    for (const operationHint of ['CreateSecret', 'PutSecretValue', 'UpdateSecret', 'GetSecretValue']) {
      const payload = JSON.stringify({
        Name: 'prod/db',
        SecretString: '{"password":"super-secret-value"}',
        SecretBinary: 'c2VjcmV0LWJpbmFyeQ==',
        VersionId: 'v1',
      });
      const redacted = redactPayload(payload, { serviceHint: 'secretsmanager', operationHint });
      const parsed = JSON.parse(redacted) as Record<string, unknown>;
      expect(parsed.Name).toBe('prod/db');
      expect(parsed.VersionId).toBe('v1');
      expect(parsed.SecretString).toBe('[REDACTED]');
      expect(parsed.SecretBinary).toBe('[REDACTED]');
      expect(redacted).not.toContain('super-secret-value');
      expect(redacted).not.toContain('c2VjcmV0LWJpbmFyeQ==');
    }
  });

  it('redacts SecretAccessKey and SessionToken in credential JSON responses', () => {
    const payload = JSON.stringify({
      Credentials: {
        AccessKeyId: 'ASIAEXAMPLEKEYID',
        SecretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        SessionToken: 'FwoGZXIvYXdzEBYaDExampleSessionToken',
      },
    });
    const redacted = redactPayload(payload, { serviceHint: 'sts', operationHint: 'AssumeRole' });
    const parsed = JSON.parse(redacted) as { Credentials: Record<string, string> };
    expect(parsed.Credentials.AccessKeyId).toBe('ASIAEXAMPLEKEYID');
    expect(parsed.Credentials.SecretAccessKey).toBe('[REDACTED]');
    expect(parsed.Credentials.SessionToken).toBe('[REDACTED]');
    expect(redacted).not.toContain('wJalrXUtnFEMI');
    expect(redacted).not.toContain('FwoGZXIvYXdzEBYaDExampleSessionToken');
  });

  it('redacts SSM Value and nested Parameters[].Value across PutParameter/GetParameter/GetParameters/GetParametersByPath', () => {
    const putReq = JSON.stringify({ Name: '/app/db-pass', Value: 'ssm-secret-1', Type: 'SecureString' });
    const redactedPut = redactPayload(putReq, { serviceHint: 'ssm', operationHint: 'PutParameter' });
    expect(JSON.parse(redactedPut)).toEqual({
      Name: '/app/db-pass',
      Value: '[REDACTED]',
      Type: 'SecureString',
    });

    const getRes = JSON.stringify({
      Parameter: { Name: '/app/db-pass', Type: 'SecureString', Value: 'ssm-secret-2' },
    });
    const redactedGet = redactPayload(getRes, { serviceHint: 'AmazonSSM', operationHint: 'GetParameter' });
    expect(JSON.parse(redactedGet)).toEqual({
      Parameter: { Name: '/app/db-pass', Type: 'SecureString', Value: '[REDACTED]' },
    });

    for (const operationHint of ['GetParameters', 'GetParametersByPath']) {
      const listRes = JSON.stringify({
        Parameters: [
          { Name: '/app/a', Value: 'secret-a', Type: 'SecureString' },
          { Name: '/app/b', Value: 'secret-b', Type: 'String' },
        ],
        InvalidParameters: ['/app/missing'],
      });
      const redactedList = redactPayload(listRes, { serviceHint: 'ssm', operationHint });
      const parsed = JSON.parse(redactedList) as {
        Parameters: Array<{ Name: string; Value: string; Type: string }>;
        InvalidParameters: string[];
      };
      expect(parsed.Parameters).toEqual([
        { Name: '/app/a', Value: '[REDACTED]', Type: 'SecureString' },
        { Name: '/app/b', Value: '[REDACTED]', Type: 'String' },
      ]);
      expect(parsed.InvalidParameters).toEqual(['/app/missing']);
      expect(redactedList).not.toContain('secret-a');
      expect(redactedList).not.toContain('secret-b');
    }
  });

  it('preserves non-SSM Value fields such as DynamoDB tags', () => {
    const raw = JSON.stringify({ Tags: [{ Key: 'env', Value: 'prod' }] });
    expect(redactPayload(raw, { serviceHint: 'dynamodb', operationHint: 'TagResource' })).toBe(raw);
  });

  it('falls back to field-pattern masking for malformed and truncated JSON payloads', () => {
    const malformed = '{"Name":"db","SecretString":"raw-secret-with-\\\"quote","broken":';
    const redactedMalformed = redactPayload(malformed, {
      serviceHint: 'secretsmanager',
      operationHint: 'CreateSecret',
    });
    expect(redactedMalformed).not.toContain('raw-secret-with');
    expect(redactedMalformed).toContain('"SecretString":"[REDACTED]"');

    const truncated = '{"Name":"db","SecretString":"unterminated-truncated-secret';
    const redactedTruncated = redactPayload(truncated, {
      serviceHint: 'secretsmanager',
      operationHint: 'GetSecretValue',
    });
    expect(redactedTruncated).not.toContain('unterminated-truncated-secret');
    expect(redactedTruncated).toContain('[REDACTED]');

    const truncatedSsm = '{"Parameters":[{"Name":"/p","Value":"ssm-truncated-val';
    const redactedSsm = redactPayload(truncatedSsm, {
      serviceHint: 'ssm',
      operationHint: 'GetParameters',
    });
    expect(redactedSsm).not.toContain('ssm-truncated-val');
    expect(redactedSsm).toContain('[REDACTED]');
  });

  it('masks XML credential responses and truncated XML tags', () => {
    const stsXml =
      '<AssumeRoleResponse><AssumeRoleResult><Credentials>' +
      '<AccessKeyId>ASIAKEY</AccessKeyId>' +
      '<SecretAccessKey>xml-secret-access-key</SecretAccessKey>' +
      '<SessionToken>xml-session-token</SessionToken>' +
      '</Credentials></AssumeRoleResult></AssumeRoleResponse>';
    const redactedSts = redactPayload(stsXml, { serviceHint: 'sts', operationHint: 'AssumeRole' });
    expect(redactedSts).toContain('<AccessKeyId>ASIAKEY</AccessKeyId>');
    expect(redactedSts).toContain('<SecretAccessKey>[REDACTED]</SecretAccessKey>');
    expect(redactedSts).toContain('<SessionToken>[REDACTED]</SessionToken>');
    expect(redactedSts).not.toContain('xml-secret-access-key');
    expect(redactedSts).not.toContain('xml-session-token');

    const truncatedIamXml =
      '<CreateAccessKeyResponse><AccessKey><AccessKeyId>AKIAKEY</AccessKeyId>' +
      '<SecretAccessKey>truncated-iam-secret';
    const redactedIam = redactPayload(truncatedIamXml, {
      serviceHint: 'iam',
      operationHint: 'CreateAccessKey',
    });
    expect(redactedIam).not.toContain('truncated-iam-secret');
    expect(redactedIam).toContain('<SecretAccessKey>[REDACTED]');
  });

  it('masks form-urlencoded SSM PutParameter Value fields', () => {
    const form = 'Action=PutParameter&Name=%2Fapp%2Fsecret&Value=form-secret-val&Type=SecureString';
    const redacted = redactPayload(form, { serviceHint: 'ssm', operationHint: 'PutParameter' });
    expect(redacted).not.toContain('form-secret-val');
    expect(redacted).toContain('Value=[REDACTED]');
    expect(redacted).toContain('Name=%2Fapp%2Fsecret');
  });

  it('returns non-secret payloads unchanged', () => {
    const raw = '{"TableNames":["orders"]}';
    expect(redactPayload(raw, { serviceHint: 'dynamodb', operationHint: 'ListTables' })).toBe(raw);
    expect(redactPayload('')).toBe('');
  });

  it('masks XML CDATA secret values and expanded sensitive keys', () => {
    const xml =
      '<GetSecretValueResponse><SecretString><![CDATA[cdata<secret>value]]></SecretString></GetSecretValueResponse>';
    const redactedXml = redactPayload(xml);
    expect(redactedXml).toContain('<SecretString>[REDACTED]</SecretString>');
    expect(redactedXml).not.toContain('cdata<secret>value');

    const json = JSON.stringify({
      SecurityToken: 'sec-tok',
      Password: 'pw',
      ClientSecret: 'cs',
      PrivateKey: 'pk',
      Plaintext: 'pt',
      SafeField: 'visible',
    });
    const parsed = JSON.parse(redactPayload(json)) as Record<string, string>;
    expect(parsed).toEqual({
      SecurityToken: '[REDACTED]',
      Password: '[REDACTED]',
      ClientSecret: '[REDACTED]',
      PrivateKey: '[REDACTED]',
      Plaintext: '[REDACTED]',
      SafeField: 'visible',
    });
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

  it('does not throw on malformed percent-encoding in Action hint', () => {
    expect(() =>
      extractOperationHints({}, '/?Action=%E0%A4%A'),
    ).not.toThrow();
    expect(extractOperationHints({}, '/?Action=%E0%A4%A').operationHint).toBe('%E0%A4%A');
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

  it('redacts secret payloads before truncation, storage, and SSE broadcast while forwarding verbatim', async () => {
    let upstreamReceivedBody = '';
    const hugeSecretValue = `top-secret-${'X'.repeat(DEFAULT_MAX_BODY_BYTES + 1024)}`;
    const reqJson = JSON.stringify({
      Name: 'app/huge',
      SecretString: hugeSecretValue,
      Description: 'pre-truncation-test',
    });
    const stsXml =
      '<AssumeRoleResponse><AssumeRoleResult><Credentials>' +
      '<AccessKeyId>ASIAEXAMPLE</AccessKeyId>' +
      '<SecretAccessKey>live-xml-secret-key</SecretAccessKey>' +
      '<SessionToken>live-xml-session-token</SessionToken>' +
      '</Credentials></AssumeRoleResult></AssumeRoleResponse>';

    const target = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        upstreamReceivedBody = Buffer.concat(chunks).toString('utf8');
        if (req.headers['x-amz-target'] === 'secretsmanager.CreateSecret') {
          res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' });
          res.end(
            JSON.stringify({
              ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:app/huge',
              Name: 'app/huge',
              SecretString: hugeSecretValue,
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end(stsXml);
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
    serversToClose.push(() => tap.stop());

    const streamedEntries: Array<{ requestBody: string; responseBody: string }> = [];
    const unsubscribe = tap.subscribe((entry) => {
      streamedEntries.push({
        requestBody: entry.requestBody,
        responseBody: entry.responseBody,
      });
    });

    const smRes = await fetch(`http://127.0.0.1:${status.tapPort}/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        'x-amz-target': 'secretsmanager.CreateSecret',
      },
      body: reqJson,
    });
    const smBody = (await smRes.json()) as { SecretString: string };
    expect(upstreamReceivedBody).toBe(reqJson);
    expect(smBody.SecretString).toBe(hugeSecretValue);

    const stsRes = await fetch(`http://127.0.0.1:${status.tapPort}/?Action=AssumeRole`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'Action=AssumeRole&RoleArn=arn:aws:iam::123:role/demo',
    });
    const stsBody = await stsRes.text();
    expect(stsBody).toContain('live-xml-secret-key');
    unsubscribe();

    const entries = tap.getEntries();
    expect(entries).toHaveLength(2);

    // Entry 1: Secrets Manager huge body redacted BEFORE truncation (so no raw secret bytes remain)
    expect(entries[0].requestBody).toContain('"SecretString":"[REDACTED]"');
    expect(entries[0].requestBody).not.toContain('top-secret-');
    expect(entries[0].responseBody).toContain('"SecretString":"[REDACTED]"');
    expect(entries[0].responseBody).not.toContain('top-secret-');

    // Entry 2: STS XML response redacted in stored entry and SSE broadcast listener
    expect(entries[1].responseBody).toContain('<SecretAccessKey>[REDACTED]</SecretAccessKey>');
    expect(entries[1].responseBody).toContain('<SessionToken>[REDACTED]</SessionToken>');
    expect(entries[1].responseBody).not.toContain('live-xml-secret-key');
    expect(entries[1].responseBody).not.toContain('live-xml-session-token');

    // Same redacted values emitted to subscribers / SSE
    expect(streamedEntries[0].requestBody).not.toContain('top-secret-');
    expect(streamedEntries[1].responseBody).not.toContain('live-xml-secret-key');
  });

  it('forwards raw query string upstream while storing redacted path and stripping response hop-by-hop headers', async () => {
    let upstreamUrl = '';
    const target = http.createServer((req, res) => {
      upstreamUrl = req.url ?? '';
      res.writeHead(200, {
        'content-type': 'application/json',
        'transfer-encoding': 'chunked',
        'keep-alive': 'timeout=999',
        te: 'trailers',
        trailer: 'x-checksum',
      });
      res.end('{"ok":true}');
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

    const rawPath = '/?X-Amz-Signature=deadbeef1234&Action=ListBuckets&%E0%A4%A';
    const res = await new Promise<{ statusCode?: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port: status.tapPort, path: rawPath, method: 'GET' },
        (incoming) => {
          incoming.resume();
          incoming.on('end', () => resolve({ statusCode: incoming.statusCode, headers: incoming.headers }));
        },
      );
      req.on('error', reject);
      req.end();
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['keep-alive']).not.toBe('timeout=999');
    expect(res.headers.te).toBeUndefined();
    expect(res.headers.trailer).toBeUndefined();
    expect(res.headers['transfer-encoding']).toBeUndefined();
    expect(res.headers['content-length']).toBe(String('{"ok":true}'.length));
    expect(upstreamUrl).toBe(rawPath);
    expect(tap.getEntries()[0].path).toContain('X-Amz-Signature=[REDACTED]');
    expect(tap.getEntries()[0].path).not.toContain('deadbeef1234');
  });

  it('returns 504 when upstream request times out', async () => {
    const target = http.createServer((_req, _res) => {
      // Intentionally never respond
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
      upstreamTimeoutMs: 50,
    });
    serversToClose.push(() => tap.stop());

    const res = await fetch(`http://127.0.0.1:${status.tapPort}/slow`);
    expect(res.status).toBe(504);
    expect(tap.getEntries()[0].status).toBe(504);
  });

  it('skips SSE writes when response is destroyed or ended', () => {
    const tap = new TrafficTapManager();
    const writes: string[] = [];
    const mockRes = {
      destroyed: false,
      writableEnded: false,
      writeHead: vi.fn(),
      write: vi.fn((chunk: string) => {
        writes.push(chunk);
        return true;
      }),
      on: vi.fn(),
    } as unknown as http.ServerResponse;

    const cleanup = tap.attachSseStream(mockRes);
    const initialCount = writes.length;
    (mockRes as unknown as { destroyed: boolean }).destroyed = true;
    tap.clear();
    expect(writes.length).toBe(initialCount);
    cleanup();
  });
});
