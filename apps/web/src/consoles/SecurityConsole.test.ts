import { describe, expect, it, vi } from 'vitest';
import {
  IAM_SERVICE_MODEL,
  SECRETS_MANAGER_SERVICE_MODEL,
  SSM_SERVICE_MODEL,
  STS_SERVICE_MODEL,
  extractCallerIdentity,
  extractQueryList,
  invokeSecurityService,
} from './SecurityConsole.js';

describe('SecurityConsole helpers', () => {
  it('defines service models for Secrets Manager, SSM, IAM, and STS', () => {
    expect(SECRETS_MANAGER_SERVICE_MODEL.endpointPrefix).toBe('secretsmanager');
    expect(SSM_SERVICE_MODEL.endpointPrefix).toBe('ssm');
    expect(IAM_SERVICE_MODEL.endpointPrefix).toBe('iam');
    expect(STS_SERVICE_MODEL.endpointPrefix).toBe('sts');
  });

  it('posts operations to /api/proxy/invoke with service.version and unwraps data envelope', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        status: 200,
        data: {
          Account: '000000000000',
          Arn: 'arn:aws:iam::000000000000:root',
          UserId: '000000000000',
        },
        headers: {},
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
      service: {
        ...STS_SERVICE_MODEL,
        version: STS_SERVICE_MODEL.apiVersion,
      },
      operationName: 'GetCallerIdentity',
      input: {},
    });
  });

  it('throws on proxy HTTP errors, service error objects, and ok:false / status>=400 envelopes', async () => {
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
        ok: false,
        status: 400,
        error: { code: 'ParameterNotFound', message: 'Parameter not found' },
        headers: {},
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

    const statusOnlyErrFetch = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: false,
        status: 403,
        headers: {},
      }),
    } as Response);

    await expect(
      invokeSecurityService(
        4566,
        'us-east-1',
        IAM_SERVICE_MODEL,
        'ListRoles',
        {},
        statusOnlyErrFetch,
      ),
    ).rejects.toThrow('HTTP 403');
  });

  it('extracts query lists across array, member array, single member, and empty payloads', () => {
    expect(
      extractQueryList<{ RoleName: string }>(
        { ListRolesResponse: { ListRolesResult: { Roles: [{ RoleName: 'admin' }] } } },
        'ListRolesResponse',
        'ListRolesResult',
        'Roles',
      ),
    ).toEqual([{ RoleName: 'admin' }]);

    expect(
      extractQueryList<{ UserName: string }>(
        { ListUsersResult: { Users: { member: [{ UserName: 'alice' }, { UserName: 'bob' }] } } },
        'ListUsersResponse',
        'ListUsersResult',
        'Users',
      ),
    ).toEqual([{ UserName: 'alice' }, { UserName: 'bob' }]);

    expect(
      extractQueryList<{ PolicyName: string }>(
        { Policies: { member: { PolicyName: 'ReadOnly' } } },
        'ListPoliciesResponse',
        'ListPoliciesResult',
        'Policies',
      ),
    ).toEqual([{ PolicyName: 'ReadOnly' }]);

    expect(extractQueryList(null, 'R', 'Res', 'Items')).toEqual([]);
  });

  it('extracts caller identity from wrapped, result-level, and flat payloads', () => {
    expect(
      extractCallerIdentity({
        GetCallerIdentityResponse: {
          GetCallerIdentityResult: { Account: '111122223333', Arn: 'arn:1', UserId: 'u1' },
        },
      }),
    ).toEqual({ Account: '111122223333', Arn: 'arn:1', UserId: 'u1' });

    expect(
      extractCallerIdentity({
        GetCallerIdentityResult: { Account: '222233334444' },
      }),
    ).toEqual({ Account: '222233334444' });

    expect(extractCallerIdentity({ Account: '333344445555' })).toEqual({ Account: '333344445555' });
    expect(extractCallerIdentity(null)).toBeNull();
  });
});
