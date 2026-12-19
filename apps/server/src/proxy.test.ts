import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ParsedServiceModel } from '@emulator-console/smithy-core';
import { buildApp } from './app.js';
import {
  executeProxyRequest,
  isAllowedOrigin,
  isLoopbackHost,
  validatePath,
  validatePort,
} from './proxy.js';

describe('proxy security validators', () => {
  it('accepts only loopback Host headers', () => {
    expect(isLoopbackHost('127.0.0.1:3000')).toBe(true);
    expect(isLoopbackHost('localhost:5173')).toBe(true);
    expect(isLoopbackHost('[::1]:3000')).toBe(true);
    expect(isLoopbackHost('evil.example.com')).toBe(false);
    expect(isLoopbackHost('169.254.169.254')).toBe(false);
    expect(isLoopbackHost(undefined)).toBe(false);
  });

  it('accepts omitted or loopback Origin headers', () => {
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedOrigin('https://127.0.0.1:4566')).toBe(true);
    expect(isAllowedOrigin('https://attacker.example.com')).toBe(false);
    expect(isAllowedOrigin('not-a-url')).toBe(false);
  });

  it('validates target ports and paths', () => {
    expect(validatePort(4566)).toBe(4566);
    expect(() => validatePort(0)).toThrow(/Invalid port/);
    expect(() => validatePort(70000)).toThrow(/Invalid port/);
    expect(() => validatePort('abc')).toThrow(/Invalid port/);

    expect(validatePath('/')).toBe('/');
    expect(validatePath('/my-bucket/key')).toBe('/my-bucket/key');
    expect(() => validatePath('http://evil.com')).toThrow(/Invalid path/);
    expect(() => validatePath('//evil.com')).toThrow(/Invalid path/);
    expect(() => validatePath('/../etc/passwd')).toThrow(/Invalid path/);
    expect(() => validatePath('/%2e%2e/etc/passwd')).toThrow(/Invalid path/);
    expect(() => validatePath('/%2E%2E/etc/passwd')).toThrow(/Invalid path/);
    expect(() => validatePath('/foo%0d%0abar')).toThrow(/Invalid path/);
    expect(() => validatePath('/foo%0abar')).toThrow(/Invalid path/);
  });

  it('throws Invalid HTTP method when executeProxyRequest receives a non-string method', async () => {
    await expect(
      executeProxyRequest({
        port: 4566,
        useTls: false,
        method: 123 as unknown as string,
        path: '/',
        headers: {},
      }),
    ).rejects.toThrow(/Invalid HTTP method/);
  });
});

describe('Fastify proxy endpoints', () => {
  let mockServer: Server;
  let mockPort: number;
  let lastAuthHeader: string | undefined;

  beforeAll(async () => {
    mockServer = createServer((req, res) => {
      lastAuthHeader = req.headers.authorization;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/x-amz-json-1.0' });
        res.end(JSON.stringify({ TableNames: ['users', 'orders'] }));
      });
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => {
        mockPort = (mockServer.address() as AddressInfo).port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  });

  it('rejects non-loopback Host and Origin headers with 403', async () => {
    const app = buildApp();

    const badHost = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { host: 'evil.example.com' },
    });
    expect(badHost.statusCode).toBe(403);

    const badOrigin = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { host: '127.0.0.1:3000', origin: 'https://evil.example.com' },
    });
    expect(badOrigin.statusCode).toBe(403);

    await app.close();
  });

  it('executes /api/proxy/invoke with SigV4 signing against loopback emulator', async () => {
    const app = buildApp();
    const service: ParsedServiceModel = {
      serviceShapeId: 'com.amazonaws.dynamodb#DynamoDB_20120810',
      serviceId: 'DynamoDB',
      endpointPrefix: 'dynamodb',
      protocol: 'awsJson1_0',
      protocols: ['awsJson1_0'],
      operations: [
        {
          name: 'ListTables',
          shapeId: 'com.amazonaws.dynamodb#ListTables',
          errors: [],
          readonly: true,
          idempotent: true,
        },
      ],
      shapes: {},
    };

    const response = await app.inject({
      method: 'POST',
      url: '/api/proxy/invoke',
      headers: { host: '127.0.0.1:3000' },
      payload: {
        port: mockPort,
        useTls: false,
        service,
        operationName: 'ListTables',
        input: {},
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      ok: true,
      status: 200,
      data: { TableNames: ['users', 'orders'] },
    });
    expect(lastAuthHeader).toMatch(/^AWS4-HMAC-SHA256 /);

    await app.close();
  });

  it('rejects invalid port and path on /api/proxy/raw', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/proxy/raw',
      headers: { host: '127.0.0.1:3000' },
      payload: {
        port: 99999,
        method: 'GET',
        path: '/',
        useTls: false,
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('returns 400 on /api/proxy/invoke when service lacks operations array or method is non-string', async () => {
    const app = buildApp();

    const missingOps = await app.inject({
      method: 'POST',
      url: '/api/proxy/invoke',
      headers: { host: '127.0.0.1:3000' },
      payload: {
        port: mockPort,
        useTls: false,
        service: { serviceId: 'DynamoDB' },
        operationName: 'ListTables',
      },
    });
    expect(missingOps.statusCode).toBe(400);

    const badMethod = await app.inject({
      method: 'POST',
      url: '/api/proxy/raw',
      headers: { host: '127.0.0.1:3000' },
      payload: {
        port: mockPort,
        method: 123,
        path: '/',
        useTls: false,
      },
    });
    expect(badMethod.statusCode).toBe(400);

    await app.close();
  });

  it('rejects upstream responses exceeding maxResponseBytes', async () => {
    await expect(
      executeProxyRequest({
        port: mockPort,
        useTls: false,
        method: 'GET',
        path: '/',
        maxResponseBytes: 8,
      }),
    ).rejects.toThrow(/Proxy response exceeds maximum size/);
  });

  it('rejects when upstream response stream errors mid-transfer', async () => {
    const abortServer = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '100' });
      res.write('partial');
      res.destroy();
    });
    await new Promise<void>((resolve) => abortServer.listen(0, '127.0.0.1', resolve));
    const abortPort = (abortServer.address() as AddressInfo).port;
    try {
      await expect(
        executeProxyRequest({
          port: abortPort,
          useTls: false,
          method: 'GET',
          path: '/',
        }),
      ).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => abortServer.close(() => resolve()));
    }
  });
});
