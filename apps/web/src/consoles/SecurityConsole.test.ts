import { describe, expect, it, vi } from 'vitest';
import {
  IAM_SERVICE_MODEL,
  SECRETS_MANAGER_SERVICE_MODEL,
  SSM_SERVICE_MODEL,
  STS_SERVICE_MODEL,
  invokeSecurityService,
} from './SecurityConsole.js';

describe('SecurityConsole helpers', () => {
  it('defines service models for Secrets Manager, SSM, IAM, and STS', () => {
    expect(SECRETS_MANAGER_SERVICE_MODEL.endpointPrefix).toBe('secretsmanager');
    expect(SSM_SERVICE_MODEL.endpointPrefix).toBe('ssm');
    expect(IAM_SERVICE_MODEL.endpointPrefix).toBe('iam');
    expect(STS_SERVICE_MODEL.endpointPrefix).toBe('sts');
  });

  it('posts operations to /api/proxy/invoke and returns output', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 200,
        output: {
          Account: '000000000000',
          Arn: 'arn:aws:iam::000000000000:root',
          UserId: '000000000000',
        },
      }),
    } as Response);

    const identity = await invokeSecurityService<{ Account?: string }>(
      4566,
      'us-east-1',
      STS_SERVICE_MODEL,
      'GetCallerIdentity',
      {},
      fetchMock,
    );

    expect(identity.Account).toBe('000000000000');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/proxy/invoke');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      port: 4566,
      region: 'us-east-1',
      service: STS_SERVICE_MODEL,
      operationName: 'GetCallerIdentity',
      input: {},
    });
  });

  it('throws on proxy HTTP errors and service operation errors', async () => {
    const httpErrFetch = vi.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => ({ message: 'Emulator unreachable' }),
    } as Response);

    await expect(
      invokeSecurityService(
        4566,
        'us-east-1',
        SECRETS_MANAGER_SERVICE_MODEL,
        'ListSecrets',
        {},
        httpErrFetch,
      ),
    ).rejects.toThrow('Emulator unreachable');

    const svcErrFetch = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        error: { code: 'ParameterNotFound', message: 'Parameter not found' },
      }),
    } as Response);

    await expect(
      invokeSecurityService(
        4566,
        'us-east-1',
        SSM_SERVICE_MODEL,
        'GetParameter',
        { Name: '/missing' },
        svcErrFetch,
      ),
    ).rejects.toThrow('Parameter not found');
  });
});
