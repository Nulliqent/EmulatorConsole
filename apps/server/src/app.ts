import Fastify, { type FastifyInstance } from 'fastify';
import { SMITHY_CORE_VERSION } from '@emulator-console/smithy-core';

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: true });

  app.get('/api/health', async () => {
    return {
      status: 'ok',
      service: 'emulator-console-server',
      smithyCoreVersion: SMITHY_CORE_VERSION,
    };
  });

  return app;
}
