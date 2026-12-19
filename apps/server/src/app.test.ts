import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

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
});
