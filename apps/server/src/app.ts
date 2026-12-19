import Fastify, { type FastifyInstance } from 'fastify';
import {
  SMITHY_CORE_VERSION,
  deserializeOperation,
  serializeOperation,
  type ParsedServiceModel,
  type SigV4Credentials,
} from '@emulator-console/smithy-core';
import {
  executeProxyRequest,
  isAllowedOrigin,
  isLoopbackHost,
} from './proxy.js';
import { resolveCatalog } from './catalog.js';
import { normalizeServiceId, resolveModelBundle } from './models.js';
import { defaultTrafficTap, type TrafficFilter } from './traffic.js';
import { listEmulatorInstances } from './instances.js';
import {
  DockerError,
  getDockerContainerLogs,
  listDockerContainers,
  runDockerContainerAction,
  type DockerLifecycleAction,
} from './docker.js';

export interface BuildAppOptions {
  emulatorHomeDir?: string;
  catalogPath?: string;
  modelsDir?: string;
  dockerSocketPath?: string;
}

function sendDockerError(reply: import('fastify').FastifyReply, err: unknown) {
  if (err instanceof DockerError) {
    const label =
      err.statusCode === 400
        ? 'BadRequest'
        : err.statusCode === 403
          ? 'Forbidden'
          : err.statusCode === 404
            ? 'NotFound'
            : err.statusCode === 409
              ? 'Conflict'
              : err.statusCode === 503
                ? 'ServiceUnavailable'
                : 'DockerError';
    return reply.code(err.statusCode).send({ error: label, message: err.message });
  }
  const message = err instanceof Error ? err.message : String(err);
  return reply.code(502).send({ error: 'DockerError', message });
}

interface RawProxyBody {
  port: number;
  method: string;
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: string;
  bodyEncoding?: 'utf8' | 'base64';
  useTls?: boolean;
  sigv4?: {
    service: string;
    region: string;
    credentials: SigV4Credentials;
  };
}

interface InvokeProxyBody {
  port: number;
  region?: string;
  credentials?: SigV4Credentials;
  service: ParsedServiceModel;
  operationName: string;
  input?: Record<string, unknown>;
  useTls?: boolean;
}

const DEFAULT_CREDENTIALS: SigV4Credentials = {
  accessKeyId: 'test',
  secretAccessKey: 'test',
};

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: true });

  app.addHook('onRequest', async (request, reply) => {
    if (!isLoopbackHost(request.headers.host)) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Non-loopback Host header rejected',
      });
    }
    const origin = request.headers.origin;
    if (origin && !isAllowedOrigin(origin)) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Non-loopback Origin header rejected',
      });
    }

    const rawPath = (request.raw.url ?? '').split('?')[0] ?? '';
    if (rawPath.startsWith('/api/models/')) {
      const rawSegment = rawPath.slice('/api/models/'.length);
      let decoded = '';
      try {
        decoded = decodeURIComponent(rawSegment);
      } catch {
        return reply.code(400).send({
          error: 'BadRequest',
          message: 'Invalid serviceId encoding',
        });
      }
      if (!normalizeServiceId(decoded)) {
        return reply.code(400).send({
          error: 'BadRequest',
          message: 'Invalid serviceId: must contain only alphanumeric characters and hyphens',
        });
      }
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    if (request.url.startsWith('/api/')) {
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  app.get('/api/health', async () => {
    return {
      status: 'ok',
      service: 'emulator-console-server',
      smithyCoreVersion: SMITHY_CORE_VERSION,
    };
  });

  app.get<{ Querystring: { q?: string } }>('/api/catalog', async (request) => {
    return resolveCatalog(options.catalogPath, request.query.q);
  });

  app.get<{ Params: { serviceId: string } }>(
    '/api/models/:serviceId',
    async (request, reply) => {
      const result = resolveModelBundle(request.params.serviceId, options.modelsDir);
      if (result.kind === 'invalid') {
        return reply.code(400).send({ error: 'BadRequest', message: result.message });
      }
      if (result.kind === 'not_found') {
        return reply.code(404).send({ error: 'ModelNotFound', message: result.message });
      }
      if (result.kind === 'error') {
        return reply.code(500).send({ error: 'ModelLoadError', message: result.message });
      }
      return reply.code(200).send(result.model);
    },
  );

  app.post<{ Body: RawProxyBody }>('/api/proxy/raw', async (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object') {
      return reply.code(400).send({ error: 'BadRequest', message: 'Request body is required' });
    }

    const encodedBody =
      body.body === undefined
        ? undefined
        : body.bodyEncoding === 'base64'
          ? Buffer.from(body.body, 'base64')
          : body.body;

    try {
      const result = await executeProxyRequest({
        port: body.port,
        method: body.method ?? 'POST',
        path: body.path ?? '/',
        query: body.query,
        headers: body.headers,
        body: encodedBody,
        useTls: body.useTls ?? true,
        emulatorHomeDir: options.emulatorHomeDir,
        sigv4: body.sigv4,
      });

      const contentType = result.headers['content-type'] ?? '';
      const isBinary =
        contentType.includes('application/cbor') ||
        contentType.includes('application/octet-stream');

      return reply.code(200).send({
        status: result.status,
        headers: result.headers,
        body: isBinary ? result.body.toString('base64') : result.body.toString('utf8'),
        bodyEncoding: isBinary ? 'base64' : 'utf8',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isValidationError = message.startsWith('Invalid ');
      return reply.code(isValidationError ? 400 : 502).send({
        error: isValidationError ? 'BadRequest' : 'ProxyError',
        message,
      });
    }
  });

  app.post<{ Body: InvokeProxyBody }>('/api/proxy/invoke', async (request, reply) => {
    const body = request.body;
    if (!body?.service || !Array.isArray(body.service.operations) || !body?.operationName) {
      return reply.code(400).send({
        error: 'BadRequest',
        message: 'service (with operations array) and operationName are required',
      });
    }

    const operation = body.service.operations.find((op) => op.name === body.operationName);
    if (!operation) {
      return reply.code(404).send({
        error: 'OperationNotFound',
        message: `Operation "${body.operationName}" not found on service "${body.service.serviceId}"`,
      });
    }

    try {
      const serialized = serializeOperation({
        protocol: body.service.protocol,
        service: body.service,
        operation,
        input: body.input,
      });

      const result = await executeProxyRequest({
        port: body.port,
        method: serialized.method,
        path: serialized.path,
        query: serialized.query,
        headers: serialized.headers,
        body: serialized.body,
        useTls: body.useTls ?? true,
        emulatorHomeDir: options.emulatorHomeDir,
        sigv4: {
          service: body.service.endpointPrefix,
          region: body.region ?? 'us-east-1',
          credentials: body.credentials ?? DEFAULT_CREDENTIALS,
        },
      });

      const deserialized = deserializeOperation(body.service.protocol, operation, {
        status: result.status,
        headers: result.headers,
        body: result.body,
      });

      return reply.code(200).send(deserialized);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isValidationError = message.startsWith('Invalid ');
      return reply.code(isValidationError ? 400 : 502).send({
        error: isValidationError ? 'BadRequest' : 'ProxyError',
        message,
      });
    }
  });

  app.get('/api/traffic/status', async () => {
    return defaultTrafficTap.getStatus();
  });

  app.get<{ Querystring: { filter?: string; limit?: string } }>(
    '/api/traffic/entries',
    async (request) => {
      const rawFilter = request.query.filter;
      const filter: TrafficFilter =
        rawFilter === 'errors' || rawFilter === '501' ? rawFilter : 'all';
      const parsedLimit = request.query.limit
        ? Number.parseInt(request.query.limit, 10)
        : undefined;
      const limit =
        parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
          ? parsedLimit
          : undefined;
      return {
        entries: defaultTrafficTap.getEntries({ filter, limit }),
      };
    },
  );

  app.post<{ Body?: { targetPort?: number; tapPort?: number } }>(
    '/api/traffic/start',
    async (request, reply) => {
      const body = request.body ?? {};
      const targetPort = body.targetPort ?? 9297;
      try {
        const status = await defaultTrafficTap.start({
          targetPort,
          tapPort: body.tapPort,
          emulatorHomeDir: options.emulatorHomeDir,
        });
        return reply.code(200).send(status);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const isValidationError = message.startsWith('Invalid ');
        return reply.code(isValidationError ? 400 : 500).send({
          error: isValidationError ? 'BadRequest' : 'TrafficTapError',
          message,
        });
      }
    },
  );

  app.post('/api/traffic/stop', async () => {
    return defaultTrafficTap.stop();
  });

  app.post('/api/traffic/clear', async () => {
    defaultTrafficTap.clear();
    return defaultTrafficTap.getStatus();
  });

  app.get<{ Querystring: { filter?: string } }>(
    '/api/traffic/stream',
    async (request, reply) => {
      const rawFilter = request.query.filter;
      const filter: TrafficFilter =
        rawFilter === 'errors' || rawFilter === '501' ? rawFilter : 'all';
      reply.hijack();
      defaultTrafficTap.attachSseStream(reply.raw, filter);
    },
  );

  app.get('/api/instances', async () => {
    return listEmulatorInstances({
      baseDir: options.emulatorHomeDir,
      dockerSocketPath: options.dockerSocketPath,
    });
  });

  app.get('/api/instances/docker/containers', async (_request, reply) => {
    try {
      const containers = await listDockerContainers(options.dockerSocketPath);
      return reply.code(200).send({ containers });
    } catch (err) {
      return sendDockerError(reply, err);
    }
  });

  const handleLifecycle = async (
    id: string,
    action: DockerLifecycleAction,
    reply: import('fastify').FastifyReply,
  ) => {
    try {
      const result = await runDockerContainerAction(id, action, options.dockerSocketPath);
      return reply.code(200).send(result);
    } catch (err) {
      return sendDockerError(reply, err);
    }
  };

  app.post<{ Params: { id: string } }>(
    '/api/instances/docker/containers/:id/start',
    async (request, reply) => handleLifecycle(request.params.id, 'start', reply),
  );

  app.post<{ Params: { id: string } }>(
    '/api/instances/docker/containers/:id/stop',
    async (request, reply) => handleLifecycle(request.params.id, 'stop', reply),
  );

  app.post<{ Params: { id: string } }>(
    '/api/instances/docker/containers/:id/restart',
    async (request, reply) => handleLifecycle(request.params.id, 'restart', reply),
  );

  app.delete<{ Params: { id: string } }>(
    '/api/instances/docker/containers/:id',
    async (request, reply) => handleLifecycle(request.params.id, 'remove', reply),
  );

  app.get<{ Params: { id: string }; Querystring: { tail?: string } }>(
    '/api/instances/docker/containers/:id/logs',
    async (request, reply) => {
      const rawTail = request.query.tail;
      const tail = rawTail === undefined ? undefined : /^\d+$/.test(rawTail) ? Number.parseInt(rawTail, 10) : Number.NaN;
      try {
        const result = await getDockerContainerLogs(request.params.id, {
          socketPath: options.dockerSocketPath,
          tail,
        });
        return reply.code(200).send(result);
      } catch (err) {
        return sendDockerError(reply, err);
      }
    },
  );

  return app;
}
