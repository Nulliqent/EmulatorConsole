import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { resolveModelBundle } from './models.js';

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
});
