import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Container,
  Play,
  Square,
  RotateCcw,
  Trash2,
  FileText,
} from 'lucide-react';
import './instance-manager.css';

export type ShellFormat = 'bash' | 'fish' | 'powershell' | 'dotenv';

export interface InstanceCaInfo {
  exists: boolean;
  path: string;
  sha256: string | null;
  colonHex: string | null;
}

export interface InstanceHealthInfo {
  reachable: boolean;
  status: 'healthy' | 'unhealthy' | 'unreachable';
  httpStatus: number | null;
  latencyMs: number | null;
  memoryMb: number | null;
  version: string | null;
  error: string | null;
}

export interface ManagedInstance {
  port: number;
  endpoint: string;
  healthUrl: string;
  configDir: string;
  health: InstanceHealthInfo;
  ca: InstanceCaInfo;
}

export interface DockerSocketStatus {
  available: boolean;
  socketPath: string;
  reason: string | null;
}

export interface DockerContainerInfo {
  id: string;
  shortId: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: number[];
}

export interface InstanceManagerProps {
  port: number;
  region: string;
  onSelectTarget?: (port: number, region: string) => void;
}

export type DockerLifecycleAction = 'start' | 'stop' | 'restart' | 'remove' | 'logs';
export type DestructiveAction = 'stop' | 'restart' | 'remove';

export const DEFAULT_DOCKER_LOG_TAIL = 200;

export function requiresConfirmation(action: DockerLifecycleAction): action is DestructiveAction {
  return action === 'stop' || action === 'restart' || action === 'remove';
}

export function getConfirmationDialogCopy(
  action: DestructiveAction,
  targetLabel: string,
): { title: string; message: string; confirmLabel: string } {
  switch (action) {
    case 'stop':
      return {
        title: 'Stop emulator container?',
        message: `Stopping ${targetLabel} wipes ephemeral in-memory state and may trigger key/CA rotation when the container is started again.`,
        confirmLabel: 'Confirm stop',
      };
    case 'restart':
      return {
        title: 'Restart emulator container?',
        message: `Restarting ${targetLabel} wipes ephemeral in-memory state and may trigger key/CA rotation.`,
        confirmLabel: 'Confirm restart',
      };
    case 'remove':
      return {
        title: 'Remove emulator container?',
        message: `Removing ${targetLabel} permanently wipes all in-memory state and triggers key/CA rotation for any replacement container.`,
        confirmLabel: 'Confirm remove',
      };
  }
}

export function buildDockerActionRequest(
  containerId: string,
  action: DockerLifecycleAction,
  tail: number = DEFAULT_DOCKER_LOG_TAIL,
): { url: string; method: 'GET' | 'POST' | 'DELETE' } {
  const encodedId = encodeURIComponent(containerId);
  switch (action) {
    case 'remove':
      return { url: `/api/instances/docker/containers/${encodedId}`, method: 'DELETE' };
    case 'logs':
      return {
        url: `/api/instances/docker/containers/${encodedId}/logs?tail=${encodeURIComponent(String(tail))}`,
        method: 'GET',
      };
    case 'start':
    case 'stop':
    case 'restart':
      return { url: `/api/instances/docker/containers/${encodedId}/${action}`, method: 'POST' };
  }
}

export function canPerformDockerAction(
  containerState: string,
  action: DockerLifecycleAction,
): boolean {
  const normalized = containerState.toLowerCase();
  if (action === 'logs' || action === 'remove') return true;
  if (action === 'start') {
    return normalized === 'exited' || normalized === 'created' || normalized === 'dead';
  }
  return normalized === 'running';
}

const SHELL_TABS: { id: ShellFormat; label: string }[] = [
  { id: 'bash', label: 'bash/zsh' },
  { id: 'fish', label: 'fish' },
  { id: 'powershell', label: 'PowerShell' },
  { id: 'dotenv', label: '.env' },
];

export function buildShellExports(
  format: ShellFormat,
  port: number,
  region: string,
  caPath?: string | null,
): string {
  const endpoint = `http://127.0.0.1:${port}`;
  const resolvedCa = caPath ?? `~/.aws/emulator/${port}/ca.pem`;

  switch (format) {
    case 'bash':
      return [
        `export AWS_ENDPOINT_URL="${endpoint}"`,
        `export AWS_REGION="${region}"`,
        `export AWS_ACCESS_KEY_ID="test"`,
        `export AWS_SECRET_ACCESS_KEY="test"`,
        `export AWS_CA_BUNDLE="${resolvedCa}"`,
      ].join('\n');
    case 'fish':
      return [
        `set -gx AWS_ENDPOINT_URL "${endpoint}"`,
        `set -gx AWS_REGION "${region}"`,
        `set -gx AWS_ACCESS_KEY_ID "test"`,
        `set -gx AWS_SECRET_ACCESS_KEY "test"`,
        `set -gx AWS_CA_BUNDLE "${resolvedCa}"`,
      ].join('\n');
    case 'powershell':
      return [
        `$env:AWS_ENDPOINT_URL = "${endpoint}"`,
        `$env:AWS_REGION = "${region}"`,
        `$env:AWS_ACCESS_KEY_ID = "test"`,
        `$env:AWS_SECRET_ACCESS_KEY = "test"`,
        `$env:AWS_CA_BUNDLE = "${resolvedCa}"`,
      ].join('\n');
    case 'dotenv':
      return [
        `AWS_ENDPOINT_URL=${endpoint}`,
        `AWS_REGION=${region}`,
        `AWS_ACCESS_KEY_ID=test`,
        `AWS_SECRET_ACCESS_KEY=test`,
        `AWS_CA_BUNDLE=${resolvedCa}`,
      ].join('\n');
  }
}

function defaultPlaceholderInstance(port: number): ManagedInstance {
  return {
    port,
    endpoint: `http://127.0.0.1:${port}`,
    healthUrl: `http://127.0.0.1:${port}/__admin/health`,
    configDir: `~/.aws/emulator/${port}`,
    health: {
      reachable: false,
      status: 'unreachable',
      httpStatus: null,
      latencyMs: null,
      memoryMb: null,
      version: null,
      error: null,
    },
    ca: {
      exists: false,
      path: `~/.aws/emulator/${port}/ca.pem`,
      sha256: null,
      colonHex: null,
    },
  };
}

export function InstanceManager({ port, region, onSelectTarget }: InstanceManagerProps) {
  const [instances, setInstances] = useState<ManagedInstance[]>(() => [
    defaultPlaceholderInstance(port),
  ]);
  const [docker, setDocker] = useState<DockerSocketStatus>({
    available: false,
    socketPath: '/var/run/docker.sock',
    reason: 'Docker socket not mounted',
  });
  const [containers, setContainers] = useState<DockerContainerInfo[]>([]);
  const [selectedContainerId, setSelectedContainerId] = useState<string | null>(null);
  const [dockerLogs, setDockerLogs] = useState<{ text: string; truncated: boolean } | null>(null);
  const [dockerBusy, setDockerBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [shell, setShell] = useState<ShellFormat>('bash');
  const [copied, setCopied] = useState(false);
  const [portInput, setPortInput] = useState('');
  const [pendingAction, setPendingAction] = useState<DestructiveAction | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const selectedContainer = useMemo(
    () => containers.find((c) => c.id === selectedContainerId) ?? containers[0] ?? null,
    [containers, selectedContainerId],
  );

  const activeInstance = useMemo(
    () => instances.find((item) => item.port === port) ?? defaultPlaceholderInstance(port),
    [instances, port],
  );

  const refreshDockerContainers = useCallback(async () => {
    try {
      const res = await fetch('/api/instances/docker/containers');
      if (!res.ok) {
        setContainers([]);
        return;
      }
      const data = (await res.json()) as { containers?: DockerContainerInfo[] };
      const list = Array.isArray(data.containers) ? data.containers : [];
      setContainers(list);
      setSelectedContainerId((prev) =>
        prev && list.some((c) => c.id === prev) ? prev : (list[0]?.id ?? null),
      );
    } catch {
      setContainers([]);
    }
  }, []);

  const refreshInstances = useCallback(
    async (extraPorts: number[] = []) => {
      setLoading(true);
      try {
        const queryPorts = Array.from(
          new Set([port, ...instances.map((i) => i.port), ...extraPorts]),
        ).join(',');
        const res = await fetch(`/api/instances?ports=${encodeURIComponent(queryPorts)}`);
        if (!res.ok) {
          return;
        }
        const data = (await res.json()) as {
          instances?: ManagedInstance[];
          docker?: DockerSocketStatus;
        };
        if (Array.isArray(data.instances) && data.instances.length > 0) {
          setInstances(data.instances);
        }
        if (data.docker) {
          setDocker(data.docker);
          if (data.docker.available) {
            await refreshDockerContainers();
          } else {
            setContainers([]);
            setSelectedContainerId(null);
            setDockerLogs(null);
          }
        }
      } catch {
        // Server endpoint may not be wired yet; keep current local state.
      } finally {
        setLoading(false);
      }
    },
    [instances, port, refreshDockerContainers],
  );

  useEffect(() => {
    void refreshInstances();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [port]);

  const exportSnippet = useMemo(
    () => buildShellExports(shell, port, region, activeInstance.ca.path),
    [shell, port, region, activeInstance.ca.path],
  );

  const handleCopyExports = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(exportSnippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }, [exportSnippet]);

  const handleAddPort = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const parsed = Number.parseInt(portInput.trim(), 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return;
      setPortInput('');
      setInstances((prev) =>
        prev.some((i) => i.port === parsed)
          ? prev
          : [...prev, defaultPlaceholderInstance(parsed)].sort((a, b) => a.port - b.port),
      );
      void refreshInstances([parsed]);
    },
    [portInput, refreshInstances],
  );

  const openConfirmDialog = useCallback((action: DestructiveAction) => {
    setPendingAction(action);
    dialogRef.current?.showModal();
  }, []);

  const closeConfirmDialog = useCallback(() => {
    dialogRef.current?.close();
    setPendingAction(null);
  }, []);

  const executeDockerAction = useCallback(
    async (action: DockerLifecycleAction) => {
      if (!selectedContainer) return;
      setDockerBusy(true);
      setActionNotice(`Running Docker ${action} on ${selectedContainer.name}…`);
      try {
        const req = buildDockerActionRequest(selectedContainer.id, action);
        const res = await fetch(req.url, { method: req.method });
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as { message?: string } | null;
          setActionNotice(payload?.message ?? `Docker ${action} failed (HTTP ${res.status}).`);
          return;
        }
        if (action === 'logs') {
          const payload = (await res.json()) as { logs?: string; truncated?: boolean };
          setDockerLogs({
            text: payload.logs ?? '',
            truncated: payload.truncated === true,
          });
          setActionNotice(
            payload.truncated
              ? `Loaded bounded logs for ${selectedContainer.name} (truncated at 16 MiB cap).`
              : `Loaded logs for ${selectedContainer.name}.`,
          );
          return;
        }
        setActionNotice(`Completed Docker ${action} for ${selectedContainer.name}.`);
        await refreshDockerContainers();
      } catch {
        setActionNotice(`Docker ${action} request failed (socket unavailable).`);
      } finally {
        setDockerBusy(false);
      }
    },
    [refreshDockerContainers, selectedContainer],
  );

  const handleConfirmAction = useCallback(async () => {
    if (!pendingAction) return;
    const action = pendingAction;
    closeConfirmDialog();
    await executeDockerAction(action);
  }, [closeConfirmDialog, executeDockerAction, pendingAction]);

  const handleDockerButton = useCallback(
    (action: DockerLifecycleAction) => {
      if (requiresConfirmation(action)) {
        openConfirmDialog(action);
        return;
      }
      void executeDockerAction(action);
    },
    [executeDockerAction, openConfirmDialog],
  );

  return (
    <div className="im-root">
      <div className="im-header">
        <div>
          <h2 className="im-title">Emulator Instances</h2>
          <p className="im-subtitle">
            Auto-discovered from <span className="im-mono">~/.aws/emulator/&lt;port&gt;/</span> with loopback health checks and opt-in Docker controls.
          </p>
        </div>
        <div className="im-header-actions">
          <form className="im-port-form" onSubmit={handleAddPort}>
            <input
              type="number"
              min={1}
              max={65535}
              placeholder="Port"
              aria-label="Add emulator port"
              className="im-input"
              value={portInput}
              onChange={(e) => setPortInput(e.target.value)}
            />
            <button type="submit" className="im-btn">
              Probe port
            </button>
          </form>
          <button
            type="button"
            className="im-btn"
            onClick={() => void refreshInstances()}
            disabled={loading}
          >
            <RefreshCw size={13} />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Multi-port instance table */}
      <section className="im-card" aria-label="Discovered instances">
        <div className="im-card-header">
          <h3 className="im-card-title">
            <Server size={14} />
            Local Instances ({instances.length})
          </h3>
          <span className="im-badge im-badge-info">Active target: 127.0.0.1:{port}</span>
        </div>
        <div className="im-table-wrap">
          <table className="im-table">
            <thead>
              <tr>
                <th>Port</th>
                <th>Health</th>
                <th>Latency</th>
                <th>Memory</th>
                <th>CA Cert</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {instances.map((inst) => {
                const isActive = inst.port === port;
                const badgeClass =
                  inst.health.status === 'healthy'
                    ? 'im-badge-ok'
                    : inst.health.status === 'unhealthy'
                      ? 'im-badge-warn'
                      : 'im-badge-danger';
                return (
                  <tr key={inst.port} className={isActive ? 'im-row-active' : undefined}>
                    <td className="im-mono">{inst.port}</td>
                    <td>
                      <span className={`im-badge ${badgeClass}`}>{inst.health.status}</span>
                    </td>
                    <td className="im-mono">
                      {inst.health.latencyMs !== null ? `${inst.health.latencyMs} ms` : '—'}
                    </td>
                    <td className="im-mono">
                      {inst.health.memoryMb !== null ? `${inst.health.memoryMb} MB` : '—'}
                    </td>
                    <td>
                      {inst.ca.exists ? (
                        <span className="im-badge im-badge-ok">Present</span>
                      ) : (
                        <span className="im-badge im-badge-muted">Missing</span>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className={isActive ? 'im-btn im-btn-sm im-btn-primary' : 'im-btn im-btn-sm'}
                        onClick={() => onSelectTarget?.(inst.port, region)}
                      >
                        {isActive ? 'Selected' : 'Use target'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="im-grid-two">
        {/* Shell export tabs */}
        <section className="im-card" aria-label="Shell environment exports">
          <div className="im-card-header">
            <h3 className="im-card-title">
              <Terminal size={14} />
              Environment Exports
            </h3>
            <button type="button" className="im-btn im-btn-sm" onClick={() => void handleCopyExports()}>
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div className="im-card-body">
            <div className="im-tabs" role="tablist" aria-label="Shell format">
              {SHELL_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={shell === tab.id}
                  className={shell === tab.id ? 'im-tab im-tab-active' : 'im-tab'}
                  onClick={() => setShell(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <pre className="im-code-block">{exportSnippet}</pre>
          </div>
        </section>

        {/* ca.pem SHA-256 inspector */}
        <section className="im-card" aria-label="CA certificate inspector">
          <div className="im-card-header">
            <h3 className="im-card-title">
              <ShieldCheck size={14} />
              CA Certificate Inspector
            </h3>
            {activeInstance.ca.exists ? (
              <span className="im-badge im-badge-ok">Trusted path found</span>
            ) : (
              <span className="im-badge im-badge-warn">Not found</span>
            )}
          </div>
          <div className="im-card-body">
            <div className="im-kv">
              <span className="im-kv-label">Endpoint</span>
              <span className="im-kv-value">{activeInstance.endpoint}</span>

              <span className="im-kv-label">Health URL</span>
              <span className="im-kv-value">{activeInstance.healthUrl}</span>

              <span className="im-kv-label">CA Path</span>
              <span className="im-kv-value">{activeInstance.ca.path}</span>

              <span className="im-kv-label">SHA-256</span>
              <span className="im-kv-value">
                {activeInstance.ca.colonHex ?? activeInstance.ca.sha256 ?? 'Unavailable'}
              </span>

              <span className="im-kv-label">Credentials</span>
              <span className="im-kv-value">test / test ({region})</span>
            </div>
          </div>
        </section>
      </div>

      {/* Opt-in Docker controls */}
      <section className="im-card" aria-label="Opt-in Docker controls">
        <div className="im-card-header">
          <h3 className="im-card-title">
            <Container size={14} />
            Opt-In Docker Controls
          </h3>
          {docker.available ? (
            <span className="im-badge im-badge-ok">Socket mounted</span>
          ) : (
            <span className="im-badge im-badge-muted">Disabled (no socket)</span>
          )}
        </div>
        <div className="im-card-body">
          <p className="im-docker-notice">
            {docker.available
              ? `Connected to ${docker.socketPath}. Actions are strictly scoped to aws-emulator containers. Stop, Restart, and Remove require confirmation and warn of in-memory state wipe and key/CA rotation.`
              : `${docker.reason ?? 'Docker socket unavailable'} at ${docker.socketPath}. EmulatorConsole runs in attach-only mode without Docker privileges.`}
          </p>
          {docker.available ? (
            containers.length > 0 ? (
              <div className="im-docker-actions">
                <select
                  aria-label="Select aws-emulator container"
                  className="im-input"
                  style={{ width: 'auto', minWidth: 220 }}
                  value={selectedContainer?.id ?? ''}
                  onChange={(e) => {
                    setSelectedContainerId(e.target.value);
                    setDockerLogs(null);
                  }}
                >
                  {containers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.shortId}) — {c.state}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="im-subtitle">
                No existing containers matched the aws-emulator label/image allowlist.
              </p>
            )
          ) : null}
          <div className="im-docker-actions">
            <button
              type="button"
              className="im-btn"
              disabled={
                !docker.available ||
                !selectedContainer ||
                dockerBusy ||
                !canPerformDockerAction(selectedContainer.state, 'start')
              }
              onClick={() => handleDockerButton('start')}
            >
              <Play size={12} /> Start
            </button>
            <button
              type="button"
              className="im-btn im-btn-danger"
              disabled={
                !docker.available ||
                !selectedContainer ||
                dockerBusy ||
                !canPerformDockerAction(selectedContainer.state, 'stop')
              }
              onClick={() => handleDockerButton('stop')}
            >
              <Square size={12} /> Stop
            </button>
            <button
              type="button"
              className="im-btn im-btn-danger"
              disabled={
                !docker.available ||
                !selectedContainer ||
                dockerBusy ||
                !canPerformDockerAction(selectedContainer.state, 'restart')
              }
              onClick={() => handleDockerButton('restart')}
            >
              <RotateCcw size={12} /> Restart
            </button>
            <button
              type="button"
              className="im-btn im-btn-danger"
              disabled={!docker.available || !selectedContainer || dockerBusy}
              onClick={() => handleDockerButton('remove')}
            >
              <Trash2 size={12} /> Remove
            </button>
            <button
              type="button"
              className="im-btn"
              disabled={!docker.available || !selectedContainer || dockerBusy}
              onClick={() => handleDockerButton('logs')}
            >
              <FileText size={12} /> Logs
            </button>
          </div>
          {actionNotice ? <p className="im-subtitle">{actionNotice}</p> : null}
          {dockerLogs ? (
            <pre className="im-code-block" aria-label="Container logs">
              {dockerLogs.text || '(no log output)'}
            </pre>
          ) : null}
        </div>
      </section>

      {(() => {
        const targetLabel = selectedContainer
          ? `${selectedContainer.name} (${selectedContainer.shortId})`
          : `port ${port}`;
        const copy = getConfirmationDialogCopy(pendingAction ?? 'restart', targetLabel);
        return (
          <dialog ref={dialogRef} className="im-dialog" aria-labelledby="im-dialog-title">
            <div className="im-dialog-body">
              <h4 id="im-dialog-title" className="im-dialog-title">
                {copy.title}
              </h4>
              <p className="im-dialog-text">{copy.message}</p>
            </div>
            <div className="im-dialog-actions">
              <button type="button" className="im-btn" onClick={closeConfirmDialog}>
                Cancel
              </button>
              <button
                type="button"
                className="im-btn im-btn-danger"
                onClick={() => void handleConfirmAction()}
              >
                {copy.confirmLabel}
              </button>
            </div>
          </dialog>
        );
      })()}
    </div>
  );
}
