import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DockerError,
  getDockerContainerLogs,
  isAllowedEmulatorContainer,
  isValidContainerId,
  listDockerContainers,
  MAX_DOCKER_LOG_BYTES,
  runDockerContainerAction,
} from './docker.js';

const cleanupTasks: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanupTasks.splice(0).reverse()) {
    await fn();
  }
});

async function startMockDockerSocket(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ec-docker-'));
  const socketPath = join(dir, 'docker.sock');
  const server: Server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  cleanupTasks.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  return socketPath;
}

describe('isValidContainerId', () => {
  it('accepts valid 12-to-64 character hexadecimal container IDs', () => {
    expect(isValidContainerId('0123456789ab')).toBe(true);
    expect(isValidContainerId('abcdef0123456789'.repeat(4))).toBe(true);
    expect(isValidContainerId('ABCDEF012345')).toBe(true);
  });

  it('rejects empty, malformed, path-traversal, and shell-metacharacter IDs', () => {
    expect(isValidContainerId('')).toBe(false);
    expect(isValidContainerId('0123456789a')).toBe(false); // 11 chars
    expect(isValidContainerId('a'.repeat(65))).toBe(false);
    expect(isValidContainerId('../etc/passwd')).toBe(false);
    expect(isValidContainerId('0123456789ab; rm -rf /')).toBe(false);
    expect(isValidContainerId('0123456789ab/stop')).toBe(false);
    expect(isValidContainerId('my-container-name')).toBe(false);
    expect(isValidContainerId('zzzzzzzzzzzz')).toBe(false);
  });
});

describe('isAllowedEmulatorContainer', () => {
  it('allows containers matching explicit aws-emulator ownership labels', () => {
    expect(
      isAllowedEmulatorContainer({
        image: 'custom/runtime:1.0',
        labels: { 'com.emulator-console.service': 'aws-emulator' },
      }),
    ).toBe(true);
    expect(
      isAllowedEmulatorContainer({
        image: 'custom/runtime:1.0',
        labels: { 'org.aws-emulator.managed': 'true' },
      }),
    ).toBe(true);
  });

  it('allows containers matching exact aws-emulator image repositories', () => {
    expect(isAllowedEmulatorContainer({ image: 'aws-emulator:latest', labels: {} })).toBe(true);
    expect(isAllowedEmulatorContainer({ image: 'aws/aws-emulator:1.0.0', labels: {} })).toBe(true);
    expect(isAllowedEmulatorContainer({ image: 'ghcr.io/aws/aws-emulator:0.5.0', labels: {} })).toBe(true);
    expect(
      isAllowedEmulatorContainer({
        image: 'public.ecr.aws/aws-emulator/aws-emulator@sha256:abcdef012345',
        labels: {},
      }),
    ).toBe(true);
  });

  it('rejects generic app label, untrusted registry suffixes, and unrelated host containers', () => {
    expect(
      isAllowedEmulatorContainer({
        image: 'custom/runtime:1.0',
        labels: { app: 'aws-emulator' },
      }),
    ).toBe(false);
    expect(
      isAllowedEmulatorContainer({
        image: 'untrusted.registry/foo/aws-emulator:latest',
        labels: {},
      }),
    ).toBe(false);
    expect(isAllowedEmulatorContainer({ image: 'localhost:5000/aws-emulator:dev', labels: {} })).toBe(false);
    expect(isAllowedEmulatorContainer({ image: 'postgres:16', labels: {} })).toBe(false);
    expect(isAllowedEmulatorContainer({ image: 'redis:7', labels: { app: 'cache' } })).toBe(false);
    expect(isAllowedEmulatorContainer({ image: 'evil/aws-emulator-fake:latest', labels: {} })).toBe(false);
    expect(isAllowedEmulatorContainer({ image: 'not-aws-emulator:latest', labels: {} })).toBe(false);
    expect(
      isAllowedEmulatorContainer({
        image: 'nginx:latest',
        labels: { 'com.emulator-console.service': 'other' },
      }),
    ).toBe(false);
  });
});

describe('listDockerContainers', () => {
  it('throws DockerError(503) when the Docker socket is missing', async () => {
    await expect(listDockerContainers('/nonexistent/docker.sock')).rejects.toMatchObject({
      name: 'DockerError',
      statusCode: 503,
    } satisfies Partial<DockerError>);
  });

  it('returns only containers matching the aws-emulator allowlist', async () => {
    const socketPath = await startMockDockerSocket((req, res) => {
      expect(req.url).toBe('/containers/json?all=1');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            Id: 'aaaa1111bbbb2222cccc3333dddd4444',
            Names: ['/aws-emulator-4566'],
            Image: 'ghcr.io/aws/aws-emulator:latest',
            State: 'running',
            Status: 'Up 5 minutes',
            Labels: {},
            Ports: [{ PrivatePort: 4566, PublicPort: 4566, Type: 'tcp' }],
          },
          {
            Id: 'eeee5555ffff6666aaaa7777bbbb8888',
            Names: ['/host-postgres'],
            Image: 'postgres:16',
            State: 'running',
            Status: 'Up 2 days',
            Labels: { role: 'db' },
            Ports: [{ PrivatePort: 5432, PublicPort: 5432, Type: 'tcp' }],
          },
          {
            Id: 'cccc9999dddd0000eeee1111ffff2222',
            Names: ['/custom-emu'],
            Image: 'local/runtime:dev',
            State: 'exited',
            Status: 'Exited (0) 10 minutes ago',
            Labels: { 'com.emulator-console.service': 'aws-emulator' },
            Ports: [],
          },
        ]),
      );
    });

    const containers = await listDockerContainers(socketPath);
    expect(containers).toHaveLength(2);
    expect(containers[0]).toEqual({
      id: 'aaaa1111bbbb2222cccc3333dddd4444',
      shortId: 'aaaa1111bbbb',
      name: 'aws-emulator-4566',
      image: 'ghcr.io/aws/aws-emulator:latest',
      state: 'running',
      status: 'Up 5 minutes',
      ports: [4566],
    });
    expect(containers[1]?.id).toBe('cccc9999dddd0000eeee1111ffff2222');
    expect(containers[1]?.state).toBe('exited');
    expect(containers[1]?.name).toBe('custom-emu');
  });

  it('throws DockerError(502) when Docker Engine returns malformed JSON', async () => {
    const socketPath = await startMockDockerSocket((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{not-valid-json');
    });

    await expect(listDockerContainers(socketPath)).rejects.toMatchObject({
      name: 'DockerError',
      statusCode: 502,
      message: 'Invalid JSON response from Docker Engine API',
    } satisfies Partial<DockerError>);
  });
});

describe('runDockerContainerAction', () => {
  const VALID_ID = 'aaaa1111bbbb2222cccc3333dddd4444';

  it('throws DockerError(400) for invalid container IDs without touching Docker', async () => {
    await expect(
      runDockerContainerAction('../evil', 'stop', '/nonexistent/docker.sock'),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('throws DockerError(503) when socket is missing', async () => {
    await expect(
      runDockerContainerAction(VALID_ID, 'stop', '/nonexistent/docker.sock'),
    ).rejects.toMatchObject({ statusCode: 503 });
  });

  it('throws DockerError(403) and does not execute action on unrelated host containers', async () => {
    const called: string[] = [];
    const socketPath = await startMockDockerSocket((req, res) => {
      called.push(`${req.method} ${req.url}`);
      if (req.url === `/containers/${VALID_ID}/json`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            Id: VALID_ID,
            Config: { Image: 'postgres:16', Labels: {} },
            State: { Running: true, Status: 'running' },
          }),
        );
        return;
      }
      res.writeHead(204);
      res.end();
    });

    await expect(
      runDockerContainerAction(VALID_ID, 'stop', socketPath),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(called).toEqual([`GET /containers/${VALID_ID}/json`]);
  });

  it('throws DockerError(404) when container does not exist', async () => {
    const socketPath = await startMockDockerSocket((_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'No such container' }));
    });

    await expect(
      runDockerContainerAction(VALID_ID, 'restart', socketPath),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('rejects start on an already-running emulator container with 409', async () => {
    const called: string[] = [];
    const socketPath = await startMockDockerSocket((req, res) => {
      called.push(`${req.method} ${req.url}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          Id: VALID_ID,
          Config: { Image: 'ghcr.io/aws/aws-emulator:latest', Labels: {} },
          State: { Running: true, Status: 'running' },
        }),
      );
    });

    await expect(
      runDockerContainerAction(VALID_ID, 'start', socketPath),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(called).toEqual([`GET /containers/${VALID_ID}/json`]);
  });

  it('starts a stopped container and stops/restarts/removes allowed containers', async () => {
    const calls: string[] = [];
    let isRunning = false;
    const socketPath = await startMockDockerSocket((req, res) => {
      calls.push(`${req.method} ${req.url}`);
      if (req.method === 'GET' && req.url === `/containers/${VALID_ID}/json`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            Id: VALID_ID,
            Config: { Image: 'aws-emulator:latest', Labels: {} },
            State: { Running: isRunning, Status: isRunning ? 'running' : 'exited' },
          }),
        );
        return;
      }
      if (req.url?.endsWith('/start')) isRunning = true;
      if (req.url?.endsWith('/stop')) isRunning = false;
      res.writeHead(204);
      res.end();
    });

    const startRes = await runDockerContainerAction(VALID_ID, 'start', socketPath);
    expect(startRes).toEqual({ id: VALID_ID, action: 'start', ok: true });

    const stopRes = await runDockerContainerAction(VALID_ID, 'stop', socketPath);
    expect(stopRes).toEqual({ id: VALID_ID, action: 'stop', ok: true });

    const restartRes = await runDockerContainerAction(VALID_ID, 'restart', socketPath);
    expect(restartRes).toEqual({ id: VALID_ID, action: 'restart', ok: true });

    const removeRes = await runDockerContainerAction(VALID_ID, 'remove', socketPath);
    expect(removeRes).toEqual({ id: VALID_ID, action: 'remove', ok: true });

    expect(calls).toContain(`POST /containers/${VALID_ID}/start`);
    expect(calls).toContain(`POST /containers/${VALID_ID}/stop`);
    expect(calls).toContain(`POST /containers/${VALID_ID}/restart`);
    expect(calls).toContain(`DELETE /containers/${VALID_ID}`);
  });

  it('uses resolved 64-char inspected.Id for follow-up lifecycle calls', async () => {
    const SHORT_ID = 'aaaa1111bbbb';
    const FULL_ID = 'aaaa1111bbbb2222cccc3333dddd4444eeee5555ffff6666aaaa7777bbbb8888';
    const calls: string[] = [];
    const socketPath = await startMockDockerSocket((req, res) => {
      calls.push(`${req.method} ${req.url}`);
      if (req.method === 'GET' && req.url === `/containers/${SHORT_ID}/json`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            Id: FULL_ID,
            Config: { Image: 'ghcr.io/aws/aws-emulator:latest', Labels: {} },
            State: { Running: true, Status: 'running' },
          }),
        );
        return;
      }
      res.writeHead(204);
      res.end();
    });

    const result = await runDockerContainerAction(SHORT_ID, 'stop', socketPath);
    expect(result).toEqual({ id: FULL_ID, action: 'stop', ok: true });
    expect(calls).toEqual([`GET /containers/${SHORT_ID}/json`, `POST /containers/${FULL_ID}/stop`]);
  });
});

function encodeDockerFrame(streamType: 1 | 2, text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const header = Buffer.alloc(8);
  header[0] = streamType;
  header.writeUInt32BE(payload.byteLength, 4);
  return Buffer.concat([header, payload]);
}

describe('getDockerContainerLogs', () => {
  const VALID_ID = 'aaaa1111bbbb2222cccc3333dddd4444';

  it('defaults MAX_DOCKER_LOG_BYTES to 16 MiB', () => {
    expect(MAX_DOCKER_LOG_BYTES).toBe(16 * 1024 * 1024);
  });

  it('rejects invalid tail values with 400', async () => {
    await expect(
      getDockerContainerLogs(VALID_ID, { socketPath: '/nonexistent/docker.sock', tail: 0 }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      getDockerContainerLogs(VALID_ID, { socketPath: '/nonexistent/docker.sock', tail: 10001 }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      getDockerContainerLogs(VALID_ID, { socketPath: '/nonexistent/docker.sock', tail: Number.NaN }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('demuxes non-TTY Docker log frames and respects tail query parameter', async () => {
    const socketPath = await startMockDockerSocket((req, res) => {
      if (req.url === `/containers/${VALID_ID}/json`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            Id: VALID_ID,
            Config: { Image: 'aws-emulator:latest', Labels: {}, Tty: false },
            State: { Running: true },
          }),
        );
        return;
      }
      expect(req.url).toBe(`/containers/${VALID_ID}/logs?stdout=1&stderr=1&tail=50&timestamps=1`);
      res.writeHead(200, { 'content-type': 'application/vnd.docker.multiplexed-stream' });
      res.end(
        Buffer.concat([
          encodeDockerFrame(1, 'listening on 4566\n'),
          encodeDockerFrame(2, 'warn: rotated CA\n'),
        ]),
      );
    });

    const result = await getDockerContainerLogs(VALID_ID, { socketPath, tail: 50 });
    expect(result.id).toBe(VALID_ID);
    expect(result.tail).toBe(50);
    expect(result.truncated).toBe(false);
    expect(result.logs).toBe('listening on 4566\nwarn: rotated CA\n');
  });

  it('truncates logs when response exceeds maxBytes cap', async () => {
    const socketPath = await startMockDockerSocket((req, res) => {
      if (req.url === `/containers/${VALID_ID}/json`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            Id: VALID_ID,
            Config: { Image: 'aws-emulator:latest', Labels: {}, Tty: true },
            State: { Running: true },
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('X'.repeat(4096));
    });

    const result = await getDockerContainerLogs(VALID_ID, {
      socketPath,
      tail: 100,
      maxBytes: 128,
    });
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.logs, 'utf8')).toBe(128);
  });
});
