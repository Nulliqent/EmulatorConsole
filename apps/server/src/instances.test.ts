import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkDockerSocket,
  computeCaFingerprint,
  discoverInstancePorts,
  formatColonHex,
  isValidPort,
  listEmulatorInstances,
  probeInstanceHealth,
} from './instances.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'emulator-instances-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('formatColonHex', () => {
  it('formats lowercase hex into uppercase colon-separated pairs', () => {
    expect(formatColonHex('a1b2c3d4')).toBe('A1:B2:C3:D4');
    expect(formatColonHex('')).toBe('');
  });
});

describe('isValidPort', () => {
  it('accepts valid TCP ports and rejects out-of-range values', () => {
    expect(isValidPort(4566)).toBe(true);
    expect(isValidPort(1)).toBe(true);
    expect(isValidPort(65535)).toBe(true);
    expect(isValidPort(0)).toBe(false);
    expect(isValidPort(65536)).toBe(false);
    expect(isValidPort(-1)).toBe(false);
    expect(isValidPort(4566.5)).toBe(false);
  });
});

describe('discoverInstancePorts', () => {
  it('returns sorted numeric port directories and ignores non-port entries', async () => {
    const base = await makeTempDir();
    await mkdir(join(base, '4567'));
    await mkdir(join(base, '4566'));
    await mkdir(join(base, 'not-a-port'));
    await mkdir(join(base, '99999'));
    await writeFile(join(base, '4568'), 'not a dir');

    const ports = await discoverInstancePorts(base);
    expect(ports).toEqual([4566, 4567]);
  });

  it('returns an empty array when baseDir does not exist', async () => {
    const ports = await discoverInstancePorts('/nonexistent/emulator/home/dir');
    expect(ports).toEqual([]);
  });
});

describe('computeCaFingerprint', () => {
  it('computes SHA-256 hex and colonHex for an existing ca.pem', async () => {
    const base = await makeTempDir();
    const caPath = join(base, 'ca.pem');
    const content = '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n';
    await writeFile(caPath, content, 'utf8');

    const expected = createHash('sha256').update(content).digest('hex');
    const fp = await computeCaFingerprint(caPath);

    expect(fp.exists).toBe(true);
    expect(fp.path).toBe(caPath);
    expect(fp.sha256).toBe(expected);
    expect(fp.colonHex).toBe(formatColonHex(expected));
  });

  it('returns exists=false without throwing when ca.pem is missing', async () => {
    const fp = await computeCaFingerprint('/nonexistent/ca.pem');
    expect(fp.exists).toBe(false);
    expect(fp.sha256).toBeNull();
    expect(fp.colonHex).toBeNull();
  });
});

describe('probeInstanceHealth', () => {
  it('parses healthy JSON responses from loopback /__admin/health', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok', memoryMb: 42.5, version: '1.2.3' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const health = await probeInstanceHealth(4566, { fetchFn });
    expect(fetchFn).toHaveBeenCalledWith('http://127.0.0.1:4566/__admin/health', expect.any(Object));
    expect(health.reachable).toBe(true);
    expect(health.status).toBe('healthy');
    expect(health.httpStatus).toBe(200);
    expect(health.memoryMb).toBe(42.5);
    expect(health.version).toBe('1.2.3');
    expect(health.error).toBeNull();
  });

  it('reports unhealthy when server returns non-2xx', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('fail', { status: 503 }));
    const health = await probeInstanceHealth(4566, { fetchFn });
    expect(health.reachable).toBe(true);
    expect(health.status).toBe('unhealthy');
    expect(health.httpStatus).toBe(503);
    expect(health.error).toBe('HTTP 503');
  });

  it('reports unreachable on network error', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new Error('ECONNREFUSED'));
    const health = await probeInstanceHealth(4566, { fetchFn });
    expect(health.reachable).toBe(false);
    expect(health.status).toBe('unreachable');
    expect(health.error).toBe('ECONNREFUSED');
  });
});

describe('checkDockerSocket', () => {
  it('returns available=false cleanly when socket is absent', async () => {
    const status = await checkDockerSocket('/nonexistent/docker.sock');
    expect(status.available).toBe(false);
    expect(status.socketPath).toBe('/nonexistent/docker.sock');
    expect(status.reason).toBe('Docker socket not mounted');
  });

  it('returns available=false when path exists but is a regular file', async () => {
    const base = await makeTempDir();
    const fakeSocket = join(base, 'docker.sock');
    await writeFile(fakeSocket, 'not a socket');
    const status = await checkDockerSocket(fakeSocket);
    expect(status.available).toBe(false);
    expect(status.reason).toBe('Path exists but is not a Unix socket');
  });
});

describe('listEmulatorInstances', () => {
  it('combines discovered ports, extra ports, health, ca fingerprint, and docker status', async () => {
    const base = await makeTempDir();
    await mkdir(join(base, '4566'));
    await writeFile(join(base, '4566', 'ca.pem'), 'dummy-pem', 'utf8');

    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    const result = await listEmulatorInstances({
      baseDir: base,
      ports: [4570],
      dockerSocketPath: '/nonexistent/docker.sock',
      fetchFn,
    });

    expect(result.instances.map((i) => i.port)).toEqual([4566, 4570]);
    expect(result.instances[0]?.ca.exists).toBe(true);
    expect(result.instances[1]?.ca.exists).toBe(false);
    expect(result.docker.available).toBe(false);
  });
});
