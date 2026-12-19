import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../apps/server/dist/app.js';
import { defaultTrafficTap } from '../apps/server/dist/traffic.js';
import { startMockEmulator, type MockEmulatorHandle } from './mock-emulator.js';

export interface E2eHarness {
  baseUrl: string;
  emulatorPort: number;
  apiBaseUrl: string;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function writeFixtureModels(modelsDir: string): void {
  mkdirSync(modelsDir, { recursive: true });
  const stsModel = {
    serviceShapeId: 'com.amazonaws.sts#AWSSecurityTokenServiceV20110615',
    serviceId: 'STS',
    endpointPrefix: 'sts',
    arnNamespace: 'sts',
    sdkId: 'STS',
    version: '2011-06-15',
    protocol: 'awsQuery',
    protocols: ['awsQuery'],
    operations: [
      {
        name: 'GetCallerIdentity',
        shapeId: 'com.amazonaws.sts#GetCallerIdentity',
        errors: [],
        documentation: 'Returns details about the IAM user or role whose credentials are used.',
        readonly: true,
        idempotent: true,
      },
      {
        name: 'AssumeRole',
        shapeId: 'com.amazonaws.sts#AssumeRole',
        input: 'com.amazonaws.sts#AssumeRoleRequest',
        errors: [],
        documentation: 'Returns temporary security credentials.',
      },
    ],
    shapes: {
      'com.amazonaws.sts#AssumeRoleRequest': {
        type: 'structure',
        members: {
          RoleArn: { target: 'smithy.api#String', traits: { 'smithy.api#required': {} } },
          RoleSessionName: { target: 'smithy.api#String', traits: { 'smithy.api#required': {} } },
        },
      },
    },
  };
  writeFileSync(join(modelsDir, 'sts.json'), JSON.stringify(stsModel), 'utf8');
}

function proxyApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  apiPort: number,
): void {
  const upstream = http.request(
    {
      hostname: '127.0.0.1',
      port: apiPort,
      path: req.url ?? '/',
      method: req.method ?? 'GET',
      headers: {
        ...req.headers,
        host: `127.0.0.1:${apiPort}`,
      },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstream.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'ProxyError', message: err.message }));
    }
  });
  req.pipe(upstream);
}

function serveStaticAsset(
  reqPath: string,
  distDir: string,
  res: ServerResponse,
): void {
  const cleanPath = reqPath.split('?')[0] ?? '/';
  const relative = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  let candidate = resolve(distDir, relative);
  if (!candidate.startsWith(`${distDir}${sep}`) && candidate !== distDir) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!existsSync(candidate) || !extname(candidate)) {
    candidate = join(distDir, 'index.html');
  }
  const contentType = MIME_TYPES[extname(candidate)] ?? 'application/octet-stream';
  res.writeHead(200, { 'content-type': contentType });
  createReadStream(candidate).pipe(res);
}

export async function startE2eHarness(): Promise<E2eHarness> {
  const distDir = resolve(process.cwd(), 'apps/web/dist');
  if (!existsSync(join(distDir, 'index.html'))) {
    throw new Error('apps/web/dist/index.html is missing. Run "pnpm build" before "pnpm test:e2e".');
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'emulator-console-e2e-'));
  const modelsDir = join(tempRoot, 'models');
  const missingDockerSocket = join(tempRoot, 'no-docker.sock');
  writeFixtureModels(modelsDir);

  let mock: MockEmulatorHandle | null = null;
  let app: FastifyInstance | null = null;
  let frontDoor: http.Server | null = null;

  try {
    mock = await startMockEmulator(tempRoot);
    app = buildApp({
      emulatorHomeDir: mock.emulatorHomeDir,
      modelsDir,
      dockerSocketPath: missingDockerSocket,
    });
    const apiBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const apiPort = Number(new URL(apiBaseUrl).port);

    frontDoor = http.createServer((req, res) => {
      const reqUrl = req.url ?? '/';
      if (reqUrl.startsWith('/api/')) {
        proxyApiRequest(req, res, apiPort);
        return;
      }
      serveStaticAsset(reqUrl, distDir, res);
    });

    await new Promise<void>((resolveListen, rejectListen) => {
      frontDoor!.once('error', rejectListen);
      frontDoor!.listen(0, '127.0.0.1', () => {
        frontDoor!.off('error', rejectListen);
        resolveListen();
      });
    });

    const address = frontDoor.address();
    if (!address || typeof address !== 'object') {
      throw new Error('Failed to bind E2E front-door HTTP server');
    }

    const baseUrl = `http://127.0.0.1:${address.port}`;

    return {
      baseUrl,
      emulatorPort: mock.port,
      apiBaseUrl,
      close: async () => {
        await defaultTrafficTap.stop().catch(() => undefined);
        defaultTrafficTap.clear();
        if (frontDoor) {
          frontDoor.closeAllConnections?.();
          await new Promise<void>((resolveClose) => frontDoor!.close(() => resolveClose()));
        }
        if (app) {
          app.server.closeAllConnections?.();
          await app.close();
        }
        if (mock) {
          await mock.close();
        }
        rmSync(tempRoot, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await defaultTrafficTap.stop().catch(() => undefined);
    if (frontDoor) frontDoor.close();
    if (app) await app.close().catch(() => undefined);
    if (mock) await mock.close().catch(() => undefined);
    rmSync(tempRoot, { recursive: true, force: true });
    throw err;
  }
}
