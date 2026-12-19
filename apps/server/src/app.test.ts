import { mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { MAX_MODEL_BUNDLE_BYTES, resolveModelBundle } from './models.js';

async function withMockDockerSocket<T>(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  fn: (socketPath: string) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'ec-app-docker-'));
  const socketPath = join(dir, 'docker.sock');
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  try {
    return await fn(socketPath);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('@emulator-console/server', () => {
  it('returns healthy status from GET /api/health', async () => {
    const app = buildApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/health',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        status: 'ok',
        service: 'emulator-console-server',
        smithyCoreVersion: '0.1.0',
      });
    } finally {
      await app.close();
    }
  });

  it('returns fallback catalog when catalog file does not exist', async () => {
    const app = buildApp({ catalogPath: '/nonexistent/catalog.json' });
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/catalog',
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.source).toBe('fallback');
      expect(body.services.length).toBeGreaterThan(0);
      expect(body.totalCount).toBe(body.services.length);
    } finally {
      await app.close();
    }
  });

  it('filters catalog via GET /api/catalog?q=', async () => {
    const app = buildApp({ catalogPath: '/nonexistent/catalog.json' });
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/catalog?q=dynamodb',
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.services.map((s: { id: string }) => s.id)).toContain('dynamodb');
      expect(body.services.length).toBeLessThan(body.totalCount);
    } finally {
      await app.close();
    }
  });

  it('loads catalog from cache file when present', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ec-catalog-'));
    const catalogPath = join(dir, 'catalog.json');
    writeFileSync(
      catalogPath,
      JSON.stringify({
        version: '1.0.0',
        generatedAt: '2026-01-01T00:00:00.000Z',
        refs: { apiModelsAws: 'main', awsEmulator: 'main' },
        services: [
          {
            id: 's3',
            serviceId: 'S3',
            displayName: 'Amazon S3',
            cliPrefix: 's3',
            endpointPrefix: 's3',
            category: 'Storage',
            protocol: 'restXml',
            emulationMode: 'Interactive',
            operationCount: 98,
            modelFile: 'bundle/s3.json',
          },
        ],
      }),
    );

    const app = buildApp({ catalogPath });
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/catalog',
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.source).toBe('cache');
      expect(body.services).toHaveLength(1);
      expect(body.services[0].id).toBe('s3');
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sets X-Content-Type-Options and Cache-Control headers on /api/* responses', async () => {
    const app = buildApp({ catalogPath: '/nonexistent/catalog.json' });
    try {
      const healthRes = await app.inject({
        method: 'GET',
        url: '/api/health',
      });
      expect(healthRes.headers['x-content-type-options']).toBe('nosniff');
      expect(healthRes.headers['cache-control']).toBe('no-store');

      const catalogRes = await app.inject({
        method: 'GET',
        url: '/api/catalog',
      });
      expect(catalogRes.headers['x-content-type-options']).toBe('nosniff');
      expect(catalogRes.headers['cache-control']).toBe('no-store');
    } finally {
      await app.close();
    }
  });

  it('rejects invalid and path-traversal serviceId values with 400 on GET /api/models/:serviceId', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ec-models-'));
    const app = buildApp({ modelsDir: dir });
    try {
      expect(resolveModelBundle('..', dir).kind).toBe('invalid');
      expect(resolveModelBundle('../secret', dir).kind).toBe('invalid');
      expect(resolveModelBundle('a'.repeat(101), dir).kind).toBe('invalid');

      const invalidIds = [
        '..%2Fsecret',
        '..%5Csecret',
        's3%2F..%2Fsecret',
        'foo.bar',
        '-invalid',
        's3%00json',
        'bad$id',
      ];

      for (const id of invalidIds) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/models/${id}`,
        });
        expect(res.statusCode, `expected 400 for serviceId=${id}`).toBe(400);
        expect(res.json()).toMatchObject({ error: 'BadRequest' });
      }
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns 404 when model bundle is missing from cache directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ec-models-'));
    const app = buildApp({ modelsDir: dir });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/models/athena',
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: 'ModelNotFound' });
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['cache-control']).toBe('no-store');
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads and returns compiled model bundle on GET /api/models/:serviceId', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ec-models-'));
    const bundle = {
      serviceShapeId: 'com.amazonaws.s3#AmazonS3',
      serviceId: 'S3',
      endpointPrefix: 's3',
      protocol: 'restXml',
      protocols: ['restXml'],
      operations: [
        {
          name: 'ListBuckets',
          shapeId: 'com.amazonaws.s3#ListBuckets',
          errors: [],
          http: { method: 'GET', uri: '/' },
          documentation: 'Lists all buckets.',
          readonly: true,
          idempotent: true,
        },
      ],
      shapes: {},
    };
    writeFileSync(join(dir, 's3.json'), JSON.stringify(bundle));

    const app = buildApp({ modelsDir: dir });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/models/S3',
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(bundle);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['cache-control']).toBe('no-store');
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects symlinks that escape the model cache directory with 400', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ec-models-'));
    const outsideDir = mkdtempSync(join(tmpdir(), 'ec-outside-'));
    const secretFile = join(outsideDir, 'secret.json');
    writeFileSync(secretFile, JSON.stringify({ serviceId: 'X', protocol: 'restJson1', operations: [] }));
    symlinkSync(secretFile, join(dir, 'escaped.json'));

    const app = buildApp({ modelsDir: dir });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/models/escaped',
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'BadRequest' });
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('returns 500 when a cached model bundle contains invalid JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ec-models-'));
    writeFileSync(join(dir, 'broken.json'), '{not-json');

    const app = buildApp({ modelsDir: dir });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/models/broken',
      });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toMatchObject({ error: 'ModelLoadError' });
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects oversized model bundles exceeding MAX_MODEL_BUNDLE_BYTES', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ec-models-'));
    const hugePath = join(dir, 'huge.json');
    writeFileSync(hugePath, '{}');
    truncateSync(hugePath, MAX_MODEL_BUNDLE_BYTES + 1);

    const app = buildApp({ modelsDir: dir });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/models/huge',
      });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toMatchObject({
        error: 'ModelLoadError',
        message: expect.stringContaining('exceeds maximum allowed size'),
      });
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns 503 from Docker lifecycle endpoints when socket is unavailable', async () => {
    const app = buildApp({ dockerSocketPath: '/nonexistent/docker.sock' });
    try {
      const listRes = await app.inject({
        method: 'GET',
        url: '/api/instances/docker/containers',
      });
      expect(listRes.statusCode).toBe(503);

      const stopRes = await app.inject({
        method: 'POST',
        url: '/api/instances/docker/containers/aaaa1111bbbb2222cccc3333dddd4444/stop',
      });
      expect(stopRes.statusCode).toBe(503);
    } finally {
      await app.close();
    }
  });

  it('returns 400 for invalid container IDs on Docker lifecycle routes', async () => {
    const app = buildApp({ dockerSocketPath: '/nonexistent/docker.sock' });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/instances/docker/containers/not-a-hex-id/restart',
      });
      expect(res.statusCode).toBe(400);

      const logsRes = await app.inject({
        method: 'GET',
        url: '/api/instances/docker/containers/aaaa1111bbbb/logs?tail=abc',
      });
      expect(logsRes.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('returns 403 for unrelated host containers and serves bounded logs for aws-emulator', async () => {
    const EMULATOR_ID = 'aaaa1111bbbb2222cccc3333dddd4444';
    const OTHER_ID = 'eeee5555ffff6666aaaa7777bbbb8888';

    await withMockDockerSocket(
      (req, res) => {
        if (req.url === `/containers/${OTHER_ID}/json`) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: OTHER_ID,
              Config: { Image: 'postgres:16', Labels: {} },
              State: { Running: true },
            }),
          );
          return;
        }
        if (req.url === `/containers/${EMULATOR_ID}/json`) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: EMULATOR_ID,
              Config: { Image: 'ghcr.io/aws/aws-emulator:latest', Labels: {}, Tty: true },
              State: { Running: true },
            }),
          );
          return;
        }
        if (req.url?.startsWith(`/containers/${EMULATOR_ID}/logs`)) {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('emulator ready\n');
          return;
        }
        res.writeHead(204);
        res.end();
      },
      async (socketPath) => {
        const app = buildApp({ dockerSocketPath: socketPath });
        try {
          const forbidden = await app.inject({
            method: 'DELETE',
            url: `/api/instances/docker/containers/${OTHER_ID}`,
          });
          expect(forbidden.statusCode).toBe(403);

          const logsRes = await app.inject({
            method: 'GET',
            url: `/api/instances/docker/containers/${EMULATOR_ID}/logs?tail=25`,
          });
          expect(logsRes.statusCode).toBe(200);
          expect(logsRes.json()).toEqual({
            id: EMULATOR_ID,
            tail: 25,
            logs: 'emulator ready\n',
            truncated: false,
          });
        } finally {
          await app.close();
        }
      },
    );
  });
});
