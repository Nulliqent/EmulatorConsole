import React, { useCallback, useEffect, useState } from 'react';
import './security-console.css';

export type SecurityTab = 'secrets' | 'ssm' | 'iam-sts';

export interface SecurityConsoleProps {
  port: number;
  region: string;
  initialTab?: SecurityTab;
}

export interface ServiceModelDescriptor {
  serviceShapeId?: string;
  serviceId: string;
  endpointPrefix: string;
  protocol: 'awsJson1_0' | 'awsJson1_1' | 'restXml' | 'awsQuery';
  targetPrefix?: string;
  apiVersion: string;
  operations: Array<{ name: string; http: { method: string; uri: string } }>;
}

export const SECRETS_MANAGER_SERVICE_MODEL: ServiceModelDescriptor = {
  serviceShapeId: 'com.amazonaws.secretsmanager#secretsmanager',
  serviceId: 'Secrets Manager',
  endpointPrefix: 'secretsmanager',
  protocol: 'awsJson1_1',
  targetPrefix: 'secretsmanager',
  apiVersion: '2017-10-17',
  operations: [
    { name: 'ListSecrets', http: { method: 'POST', uri: '/' } },
    { name: 'CreateSecret', http: { method: 'POST', uri: '/' } },
    { name: 'GetSecretValue', http: { method: 'POST', uri: '/' } },
    { name: 'DeleteSecret', http: { method: 'POST', uri: '/' } },
  ],
};

export const SSM_SERVICE_MODEL: ServiceModelDescriptor = {
  serviceShapeId: 'com.amazonaws.ssm#AmazonSSM',
  serviceId: 'SSM',
  endpointPrefix: 'ssm',
  protocol: 'awsJson1_1',
  targetPrefix: 'AmazonSSM',
  apiVersion: '2014-11-06',
  operations: [
    { name: 'DescribeParameters', http: { method: 'POST', uri: '/' } },
    { name: 'PutParameter', http: { method: 'POST', uri: '/' } },
    { name: 'GetParameter', http: { method: 'POST', uri: '/' } },
    { name: 'DeleteParameter', http: { method: 'POST', uri: '/' } },
  ],
};

export const IAM_SERVICE_MODEL: ServiceModelDescriptor = {
  serviceShapeId: 'com.amazonaws.iam#AmazonIdentityManagementV20100508',
  serviceId: 'IAM',
  endpointPrefix: 'iam',
  protocol: 'awsQuery',
  apiVersion: '2010-05-08',
  operations: [
    { name: 'ListRoles', http: { method: 'POST', uri: '/' } },
    { name: 'ListUsers', http: { method: 'POST', uri: '/' } },
    { name: 'ListPolicies', http: { method: 'POST', uri: '/' } },
  ],
};

export const STS_SERVICE_MODEL: ServiceModelDescriptor = {
  serviceShapeId: 'com.amazonaws.sts#AWSSecurityTokenServiceV20110615',
  serviceId: 'STS',
  endpointPrefix: 'sts',
  protocol: 'awsQuery',
  apiVersion: '2011-06-15',
  operations: [
    { name: 'GetCallerIdentity', http: { method: 'POST', uri: '/' } },
  ],
};

export interface SecretSummary {
  Name?: string;
  ARN?: string;
  Description?: string;
  LastChangedDate?: string | number;
}

export interface ParameterSummary {
  Name?: string;
  Type?: 'String' | 'StringList' | 'SecureString' | string;
  Version?: number;
  LastModifiedDate?: string | number;
  Description?: string;
}

export interface CallerIdentity {
  Account?: string;
  Arn?: string;
  UserId?: string;
}

export interface IamRoleSummary {
  RoleName?: string;
  Arn?: string;
  RoleId?: string;
  Path?: string;
}

export interface IamUserSummary {
  UserName?: string;
  Arn?: string;
  UserId?: string;
  Path?: string;
}

export interface IamPolicySummary {
  PolicyName?: string;
  Arn?: string;
  PolicyId?: string;
  AttachmentCount?: number;
}

/**
 * Invokes a Secrets Manager, SSM, IAM, or STS operation via `POST /api/proxy/invoke`.
 */
export async function invokeSecurityService<T = Record<string, unknown>>(
  port: number,
  region: string,
  service: ServiceModelDescriptor,
  operationName: string,
  input?: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const res = await fetchImpl('/api/proxy/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      port,
      region,
      service: {
        ...service,
        version: service.apiVersion,
      },
      operationName,
      input: input ?? {},
    }),
  });

  const data = (await res.json()) as {
    ok?: boolean;
    status?: number;
    data?: T;
    output?: T;
    error?: { message?: string; code?: string };
    message?: string;
  };

  if (!res.ok) {
    throw new Error(data.message ?? `${service.serviceId} proxy error (HTTP ${res.status})`);
  }
  if (data.error) {
    throw new Error(
      data.error.message ?? data.error.code ?? `${service.serviceId} ${operationName} failed`,
    );
  }
  if (data.ok === false || (typeof data.status === 'number' && data.status >= 400)) {
    throw new Error(
      data.message ?? `${service.serviceId} ${operationName} failed (HTTP ${data.status ?? 'error'})`,
    );
  }
  return (data.data ?? data.output ?? (data as unknown as T)) as T;
}

type BannerState = { kind: 'error' | 'success' | 'info'; text: string } | null;

interface SecurityTabPanelProps {
  port: number;
  region: string;
  onBanner: (banner: BannerState) => void;
}

const SecretsTabPanel = ({ port, region, onBanner }: SecurityTabPanelProps) => {
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [secretsLoading, setSecretsLoading] = useState(false);
  const [selectedSecret, setSelectedSecret] = useState<string | null>(null);
  const [revealedSecret, setRevealedSecret] = useState<{
    name: string;
    value: string;
    arn?: string;
  } | null>(null);
  const [newSecretName, setNewSecretName] = useState('');
  const [newSecretValue, setNewSecretValue] = useState('');
  const [newSecretDesc, setNewSecretDesc] = useState('');
  const [confirmDeleteSecret, setConfirmDeleteSecret] = useState<string | null>(null);

  const loadSecrets = useCallback(async (isCancelled?: () => boolean) => {
    setSecretsLoading(true);
    try {
      const out = await invokeSecurityService<{ SecretList?: SecretSummary[] }>(
        port,
        region,
        SECRETS_MANAGER_SERVICE_MODEL,
        'ListSecrets',
        {},
      );
      if (isCancelled?.()) return;
      setSecrets(out.SecretList ?? []);
    } catch (err) {
      if (isCancelled?.()) return;
      onBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to list secrets',
      });
    } finally {
      if (!isCancelled?.()) {
        setSecretsLoading(false);
      }
    }
  }, [port, region, onBanner]);

  useEffect(() => {
    let cancelled = false;
    void loadSecrets(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadSecrets]);

  const handleCreateSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newSecretName.trim();
    if (!name) return;
    onBanner(null);
    try {
      await invokeSecurityService(port, region, SECRETS_MANAGER_SERVICE_MODEL, 'CreateSecret', {
        Name: name,
        SecretString: newSecretValue,
        ...(newSecretDesc.trim() ? { Description: newSecretDesc.trim() } : {}),
      });
      setNewSecretName('');
      setNewSecretValue('');
      setNewSecretDesc('');
      onBanner({ kind: 'success', text: `Created secret "${name}"` });
      await loadSecrets();
    } catch (err) {
      onBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to create secret',
      });
    }
  };

  const handleRevealSecret = async (name: string) => {
    onBanner(null);
    try {
      const out = await invokeSecurityService<{
        Name?: string;
        SecretString?: string;
        SecretBinary?: string;
        ARN?: string;
      }>(port, region, SECRETS_MANAGER_SERVICE_MODEL, 'GetSecretValue', { SecretId: name });
      setRevealedSecret({
        name: out.Name ?? name,
        value: out.SecretString ?? out.SecretBinary ?? '',
        arn: out.ARN,
      });
    } catch (err) {
      onBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to retrieve secret value',
      });
    }
  };

  const handleDeleteSecret = async (name: string) => {
    onBanner(null);
    try {
      await invokeSecurityService(port, region, SECRETS_MANAGER_SERVICE_MODEL, 'DeleteSecret', {
        SecretId: name,
        ForceDeleteWithoutRecovery: true,
      });
      if (selectedSecret === name) setSelectedSecret(null);
      if (revealedSecret?.name === name) setRevealedSecret(null);
      setConfirmDeleteSecret(null);
      onBanner({ kind: 'success', text: `Deleted secret "${name}"` });
      await loadSecrets();
    } catch (err) {
      onBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to delete secret',
      });
    }
  };

  return (
    <div className="sec-split">
      <section className="sec-panel">
        <div className="sec-panel-header">
          <h3 className="sec-panel-title">Secrets ({secrets.length})</h3>
          <button
            type="button"
            className="sec-btn"
            onClick={() => void loadSecrets()}
            disabled={secretsLoading}
          >
            {secretsLoading ? 'Loading…' : 'Refresh'}
          </button>
        </div>

        {secrets.length === 0 ? (
          <div className="sec-empty">No secrets found in {region}.</div>
        ) : (
          <div className="sec-list">
            {secrets.map((secret, idx) => {
              const name = secret.Name ?? secret.ARN ?? `secret-${idx}`;
              const isSelected = selectedSecret === name;
              return (
                <button
                  key={secret.ARN ?? name}
                  type="button"
                  className={`sec-list-item ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedSecret(name);
                    setRevealedSecret(null);
                    setConfirmDeleteSecret(null);
                  }}
                >
                  <div className="sec-item-meta">
                    <span className="sec-item-name">{name}</span>
                    <span className="sec-item-sub">
                      {secret.Description || secret.ARN || 'Secret'}
                    </span>
                  </div>
                  <span className="sec-badge">Secret</span>
                </button>
              );
            })}
          </div>
        )}

        {selectedSecret && (
          <div className="sec-panel" style={{ padding: 12 }}>
            <div className="sec-panel-header">
              <span className="sec-item-name">{selectedSecret}</span>
              <div className="sec-actions">
                <button
                  type="button"
                  className="sec-btn primary"
                  onClick={() => void handleRevealSecret(selectedSecret)}
                >
                  {revealedSecret?.name === selectedSecret ? 'Re-fetch Value' : 'Reveal Value'}
                </button>
                {confirmDeleteSecret === selectedSecret ? (
                  <>
                    <button
                      type="button"
                      className="sec-btn danger"
                      onClick={() => void handleDeleteSecret(selectedSecret)}
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      className="sec-btn"
                      onClick={() => setConfirmDeleteSecret(null)}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="sec-btn danger"
                    onClick={() => setConfirmDeleteSecret(selectedSecret)}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
            {revealedSecret?.name === selectedSecret && (
              <pre className="sec-code-block">{revealedSecret.value}</pre>
            )}
          </div>
        )}
      </section>

      <section className="sec-panel">
        <h3 className="sec-panel-title">Create Secret</h3>
        <form className="sec-form" onSubmit={(e) => void handleCreateSecret(e)}>
          <label className="sec-field">
            <span className="sec-label">Name</span>
            <input
              className="sec-input"
              value={newSecretName}
              onChange={(e) => setNewSecretName(e.target.value)}
              placeholder="app/db-password"
              required
            />
          </label>
          <label className="sec-field">
            <span className="sec-label">SecretString</span>
            <textarea
              className="sec-textarea"
              value={newSecretValue}
              onChange={(e) => setNewSecretValue(e.target.value)}
              placeholder='{"username":"admin","password":"secret"}'
              required
            />
          </label>
          <label className="sec-field">
            <span className="sec-label">Description (optional)</span>
            <input
              className="sec-input"
              value={newSecretDesc}
              onChange={(e) => setNewSecretDesc(e.target.value)}
              placeholder="Local development secret"
            />
          </label>
          <div className="sec-actions">
            <button type="submit" className="sec-btn primary">
              Create Secret
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};

const SsmTabPanel = ({ port, region, onBanner }: SecurityTabPanelProps) => {
  const [params, setParams] = useState<ParameterSummary[]>([]);
  const [paramsLoading, setParamsLoading] = useState(false);
  const [selectedParam, setSelectedParam] = useState<string | null>(null);
  const [paramDetail, setParamDetail] = useState<{
    Name?: string;
    Type?: string;
    Value?: string;
    Version?: number;
  } | null>(null);
  const [newParamName, setNewParamName] = useState('');
  const [newParamValue, setNewParamValue] = useState('');
  const [newParamType, setNewParamType] = useState<'String' | 'StringList' | 'SecureString'>(
    'String',
  );
  const [newParamOverwrite, setNewParamOverwrite] = useState(true);

  const loadParams = useCallback(async (isCancelled?: () => boolean) => {
    setParamsLoading(true);
    try {
      const out = await invokeSecurityService<{ Parameters?: ParameterSummary[] }>(
        port,
        region,
        SSM_SERVICE_MODEL,
        'DescribeParameters',
        {},
      );
      if (isCancelled?.()) return;
      setParams(out.Parameters ?? []);
    } catch (err) {
      if (isCancelled?.()) return;
      onBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to list SSM parameters',
      });
    } finally {
      if (!isCancelled?.()) {
        setParamsLoading(false);
      }
    }
  }, [port, region, onBanner]);

  useEffect(() => {
    let cancelled = false;
    void loadParams(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadParams]);

  const handlePutParam = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newParamName.trim();
    if (!name) return;
    onBanner(null);
    try {
      await invokeSecurityService(port, region, SSM_SERVICE_MODEL, 'PutParameter', {
        Name: name,
        Value: newParamValue,
        Type: newParamType,
        Overwrite: newParamOverwrite,
      });
      setNewParamName('');
      setNewParamValue('');
      onBanner({ kind: 'success', text: `Saved parameter "${name}"` });
      await loadParams();
    } catch (err) {
      onBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to put parameter',
      });
    }
  };

  const handleGetParam = async (name: string) => {
    onBanner(null);
    setSelectedParam(name);
    try {
      const out = await invokeSecurityService<{
        Parameter?: { Name?: string; Type?: string; Value?: string; Version?: number };
      }>(port, region, SSM_SERVICE_MODEL, 'GetParameter', {
        Name: name,
        WithDecryption: true,
      });
      setParamDetail(out.Parameter ?? null);
    } catch (err) {
      onBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to get parameter',
      });
    }
  };

  const handleDeleteParam = async (name: string) => {
    onBanner(null);
    try {
      await invokeSecurityService(port, region, SSM_SERVICE_MODEL, 'DeleteParameter', {
        Name: name,
      });
      if (selectedParam === name) {
        setSelectedParam(null);
        setParamDetail(null);
      }
      onBanner({ kind: 'success', text: `Deleted parameter "${name}"` });
      await loadParams();
    } catch (err) {
      onBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to delete parameter',
      });
    }
  };

  return (
    <div className="sec-split">
      <section className="sec-panel">
        <div className="sec-panel-header">
          <h3 className="sec-panel-title">Parameters ({params.length})</h3>
          <button
            type="button"
            className="sec-btn"
            onClick={() => void loadParams()}
            disabled={paramsLoading}
          >
            {paramsLoading ? 'Loading…' : 'Refresh'}
          </button>
        </div>

        {params.length === 0 ? (
          <div className="sec-empty">No SSM parameters found in {region}.</div>
        ) : (
          <div className="sec-list">
            {params.map((param, idx) => {
              const name = param.Name ?? `param-${idx}`;
              const isSelected = selectedParam === name;
              return (
                <button
                  key={name}
                  type="button"
                  className={`sec-list-item ${isSelected ? 'selected' : ''}`}
                  onClick={() => void handleGetParam(name)}
                >
                  <div className="sec-item-meta">
                    <span className="sec-item-name">{name}</span>
                    <span className="sec-item-sub">v{param.Version ?? 1}</span>
                  </div>
                  <span
                    className={`sec-badge ${param.Type === 'SecureString' ? 'warn' : 'ok'}`}
                  >
                    {param.Type ?? 'String'}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {selectedParam && paramDetail && (
          <div className="sec-panel" style={{ padding: 12 }}>
            <div className="sec-panel-header">
              <span className="sec-item-name">{paramDetail.Name ?? selectedParam}</span>
              <button
                type="button"
                className="sec-btn danger"
                onClick={() => void handleDeleteParam(selectedParam)}
              >
                Delete
              </button>
            </div>
            <pre className="sec-code-block">{paramDetail.Value ?? ''}</pre>
          </div>
        )}
      </section>

      <section className="sec-panel">
        <h3 className="sec-panel-title">Put Parameter</h3>
        <form className="sec-form" onSubmit={(e) => void handlePutParam(e)}>
          <label className="sec-field">
            <span className="sec-label">Name</span>
            <input
              className="sec-input"
              value={newParamName}
              onChange={(e) => setNewParamName(e.target.value)}
              placeholder="/app/config/mode"
              required
            />
          </label>
          <label className="sec-field">
            <span className="sec-label">Type</span>
            <select
              className="sec-select"
              value={newParamType}
              onChange={(e) =>
                setNewParamType(e.target.value as 'String' | 'StringList' | 'SecureString')
              }
            >
              <option value="String">String</option>
              <option value="StringList">StringList</option>
              <option value="SecureString">SecureString</option>
            </select>
          </label>
          <label className="sec-field">
            <span className="sec-label">Value</span>
            <textarea
              className="sec-textarea"
              value={newParamValue}
              onChange={(e) => setNewParamValue(e.target.value)}
              placeholder="development"
              required
            />
          </label>
          <label className="sec-checkbox-row">
            <input
              type="checkbox"
              checked={newParamOverwrite}
              onChange={(e) => setNewParamOverwrite(e.target.checked)}
            />
            <span>Overwrite existing parameter</span>
          </label>
          <div className="sec-actions">
            <button type="submit" className="sec-btn primary">
              Put Parameter
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function extractQueryList<T>(
  payload: unknown,
  responseKey: string,
  resultKey: string,
  listKey: string,
): T[] {
  const root = asRecord(payload);
  if (!root) return [];
  const wrapped = asRecord(root[responseKey]);
  const result = asRecord(wrapped?.[resultKey]) ?? asRecord(root[resultKey]) ?? root;
  const rawList = result[listKey];
  if (Array.isArray(rawList)) return rawList as T[];
  const listObj = asRecord(rawList);
  const member = listObj?.member;
  if (Array.isArray(member)) return member as T[];
  if (member !== undefined && member !== null) return [member as T];
  return [];
}

export function extractCallerIdentity(payload: unknown): CallerIdentity | null {
  const root = asRecord(payload);
  if (!root) return null;
  const wrapped = asRecord(root.GetCallerIdentityResponse);
  const result =
    asRecord(wrapped?.GetCallerIdentityResult) ??
    asRecord(root.GetCallerIdentityResult) ??
    root;
  return result as CallerIdentity;
}

const IamStsTabPanel = ({ port, region, onBanner }: SecurityTabPanelProps) => {
  const [identity, setIdentity] = useState<CallerIdentity | null>(null);
  const [roles, setRoles] = useState<IamRoleSummary[]>([]);
  const [users, setUsers] = useState<IamUserSummary[]>([]);
  const [policies, setPolicies] = useState<IamPolicySummary[]>([]);
  const [iamLoading, setIamLoading] = useState(false);

  const loadIamAndSts = useCallback(async (isCancelled?: () => boolean) => {
    setIamLoading(true);
    try {
      const [idRes, rolesRes, usersRes, policiesRes] = await Promise.allSettled([
        invokeSecurityService<unknown>(port, region, STS_SERVICE_MODEL, 'GetCallerIdentity', {}),
        invokeSecurityService<unknown>(port, region, IAM_SERVICE_MODEL, 'ListRoles', {}),
        invokeSecurityService<unknown>(port, region, IAM_SERVICE_MODEL, 'ListUsers', {}),
        invokeSecurityService<unknown>(port, region, IAM_SERVICE_MODEL, 'ListPolicies', {}),
      ]);

      if (isCancelled?.()) return;

      if (idRes.status === 'fulfilled') {
        setIdentity(extractCallerIdentity(idRes.value));
      }
      if (rolesRes.status === 'fulfilled') {
        setRoles(
          extractQueryList<IamRoleSummary>(
            rolesRes.value,
            'ListRolesResponse',
            'ListRolesResult',
            'Roles',
          ),
        );
      }
      if (usersRes.status === 'fulfilled') {
        setUsers(
          extractQueryList<IamUserSummary>(
            usersRes.value,
            'ListUsersResponse',
            'ListUsersResult',
            'Users',
          ),
        );
      }
      if (policiesRes.status === 'fulfilled') {
        setPolicies(
          extractQueryList<IamPolicySummary>(
            policiesRes.value,
            'ListPoliciesResponse',
            'ListPoliciesResult',
            'Policies',
          ),
        );
      }

      const firstErr = [idRes, rolesRes, usersRes, policiesRes].find(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      if (firstErr) {
        onBanner({
          kind: 'error',
          text:
            firstErr.reason instanceof Error
              ? firstErr.reason.message
              : 'One or more IAM/STS calls failed',
        });
      }
    } finally {
      if (!isCancelled?.()) {
        setIamLoading(false);
      }
    }
  }, [port, region, onBanner]);

  useEffect(() => {
    let cancelled = false;
    void loadIamAndSts(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadIamAndSts]);

  return (
    <div className="sec-form">
      <section className="sec-panel">
        <div className="sec-panel-header">
          <h3 className="sec-panel-title">STS Caller Identity</h3>
          <button
            type="button"
            className="sec-btn"
            onClick={() => void loadIamAndSts()}
            disabled={iamLoading}
          >
            {iamLoading ? 'Loading…' : 'Refresh Identity & IAM'}
          </button>
        </div>
        {identity ? (
          <div className="sec-kv">
            <span className="sec-kv-key">Account</span>
            <span className="sec-kv-val">{identity.Account ?? '—'}</span>
            <span className="sec-kv-key">ARN</span>
            <span className="sec-kv-val">{identity.Arn ?? '—'}</span>
            <span className="sec-kv-key">UserId</span>
            <span className="sec-kv-val">{identity.UserId ?? '—'}</span>
          </div>
        ) : (
          <div className="sec-empty">Caller identity not loaded yet.</div>
        )}
      </section>

      <div className="sec-grid">
        <section className="sec-panel">
          <h3 className="sec-panel-title">IAM Roles ({roles.length})</h3>
          {roles.length === 0 ? (
            <div className="sec-empty">No IAM roles found.</div>
          ) : (
            <div className="sec-list">
              {roles.map((r, i) => (
                <div key={r.Arn ?? r.RoleName ?? i} className="sec-list-item">
                  <div className="sec-item-meta">
                    <span className="sec-item-name">{r.RoleName ?? 'Unnamed role'}</span>
                    <span className="sec-item-sub">{r.Arn ?? r.Path ?? '/'}</span>
                  </div>
                  <span className="sec-badge">Role</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="sec-panel">
          <h3 className="sec-panel-title">IAM Users ({users.length})</h3>
          {users.length === 0 ? (
            <div className="sec-empty">No IAM users found.</div>
          ) : (
            <div className="sec-list">
              {users.map((u, i) => (
                <div key={u.Arn ?? u.UserName ?? i} className="sec-list-item">
                  <div className="sec-item-meta">
                    <span className="sec-item-name">{u.UserName ?? 'Unnamed user'}</span>
                    <span className="sec-item-sub">{u.Arn ?? u.Path ?? '/'}</span>
                  </div>
                  <span className="sec-badge ok">User</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="sec-panel">
          <h3 className="sec-panel-title">IAM Policies ({policies.length})</h3>
          {policies.length === 0 ? (
            <div className="sec-empty">No IAM policies found.</div>
          ) : (
            <div className="sec-list">
              {policies.map((p, i) => (
                <div key={p.Arn ?? p.PolicyName ?? i} className="sec-list-item">
                  <div className="sec-item-meta">
                    <span className="sec-item-name">{p.PolicyName ?? 'Unnamed policy'}</span>
                    <span className="sec-item-sub">{p.Arn ?? ''}</span>
                  </div>
                  <span className="sec-badge warn">Policy</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

export const SecurityConsole = ({
  port,
  region,
  initialTab = 'secrets',
}: SecurityConsoleProps) => {
  const [activeTab, setActiveTab] = useState<SecurityTab>(initialTab);
  const [banner, setBanner] = useState<BannerState>(null);

  const selectTab = (tab: SecurityTab) => {
    setBanner(null);
    setActiveTab(tab);
  };

  return (
    <div className="sec-console" data-testid="security-console">
      <div className="sec-header">
        <div className="sec-header-title">
          <h2 className="sec-title">Security &amp; Config Console</h2>
          <span className="sec-subtitle">
            localhost:{port} · {region}
          </span>
        </div>

        <div className="sec-tabs" role="tablist" aria-label="Security services">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'secrets'}
            className={`sec-tab ${activeTab === 'secrets' ? 'active' : ''}`}
            onClick={() => selectTab('secrets')}
          >
            Secrets Manager
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ssm'}
            className={`sec-tab ${activeTab === 'ssm' ? 'active' : ''}`}
            onClick={() => selectTab('ssm')}
          >
            SSM Parameter Store
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'iam-sts'}
            className={`sec-tab ${activeTab === 'iam-sts' ? 'active' : ''}`}
            onClick={() => selectTab('iam-sts')}
          >
            IAM / STS
          </button>
        </div>
      </div>

      {banner && (
        <div className={`sec-banner ${banner.kind}`} role="status">
          <span>{banner.text}</span>
          <button type="button" className="sec-btn" onClick={() => setBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      {activeTab === 'secrets' && (
        <SecretsTabPanel port={port} region={region} onBanner={setBanner} />
      )}
      {activeTab === 'ssm' && (
        <SsmTabPanel port={port} region={region} onBanner={setBanner} />
      )}
      {activeTab === 'iam-sts' && (
        <IamStsTabPanel port={port} region={region} onBanner={setBanner} />
      )}
    </div>
  );
};
