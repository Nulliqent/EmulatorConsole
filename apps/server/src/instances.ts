import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_EMULATOR_HOME = join(homedir(), '.aws', 'emulator');
export const DEFAULT_DOCKER_SOCKET = '/var/run/docker.sock';
export const DEFAULT_PROBE_TIMEOUT_MS = 1500;

export interface CaFingerprint {
  exists: boolean;
  path: string;
  sha256: string | null;
  colonHex: string | null;
}

export interface InstanceHealth {
  reachable: boolean;
  status: 'healthy' | 'unhealthy' | 'unreachable';
  httpStatus: number | null;
  latencyMs: number | null;
  memoryMb: number | null;
  version: string | null;
  error: string | null;
}

export interface InstanceInfo {
  port: number;
  endpoint: string;
  healthUrl: string;
  configDir: string;
  health: InstanceHealth;
  ca: CaFingerprint;
}

export interface DockerStatus {
  available: boolean;
  socketPath: string;
  reason: string | null;
}

export interface ProbeOptions {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface InspectOptions extends ProbeOptions {
  baseDir?: string;
}

export interface ListInstancesOptions extends InspectOptions {
  ports?: number[];
  dockerSocketPath?: string;
}

/**
 * Format a lowercase hex digest into colon-separated uppercase pairs (AA:BB:...).
 */
export function formatColonHex(hex: string): string {
  return hex
    .toUpperCase()
    .match(/.{1,2}/g)
    ?.join(':') ?? '';
}

/**
 * Validate that a port number is a safe, usable TCP port for loopback probing.
 */
export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Discover candidate emulator ports from subdirectories of `~/.aws/emulator/<port>/`.
 * Returns an empty array if the directory does not exist or cannot be read.
 */
export async function discoverInstancePorts(baseDir: string = DEFAULT_EMULATOR_HOME): Promise<number[]> {
  try {
    const entries = await readdir(baseDir, { withFileTypes: true });
    const ports: number[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!/^\d+$/.test(entry.name)) continue;
      const port = Number.parseInt(entry.name, 10);
      if (isValidPort(port)) {
        ports.push(port);
      }
    }
    return ports.sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/**
 * Compute the SHA-256 fingerprint of an instance's `ca.pem` certificate file.
 * Never throws if the file is missing or unreadable.
 */
export async function computeCaFingerprint(caPath: string): Promise<CaFingerprint> {
  try {
    const content = await readFile(caPath);
    const sha256 = createHash('sha256').update(content).digest('hex');
    return {
      exists: true,
      path: caPath,
      sha256,
      colonHex: formatColonHex(sha256),
    };
  } catch {
    return {
      exists: false,
      path: caPath,
      sha256: null,
      colonHex: null,
    };
  }
}

/**
 * Probe a local `aws-emulator` instance on loopback (`http://127.0.0.1:<port>/__admin/health`).
 */
export async function probeInstanceHealth(
  port: number,
  opts: ProbeOptions = {},
): Promise<InstanceHealth> {
  if (!isValidPort(port)) {
    return {
      reachable: false,
      status: 'unreachable',
      httpStatus: null,
      latencyMs: null,
      memoryMb: null,
      version: null,
      error: `Invalid port: ${port}`,
    };
  }

  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const url = `http://127.0.0.1:${port}/__admin/health`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    const response = await fetchFn(url, {
      method: 'GET',
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;

    let memoryMb: number | null = null;
    let version: string | null = null;
    try {
      const body = (await response.json()) as Record<string, unknown>;
      if (typeof body.memoryMb === 'number') {
        memoryMb = body.memoryMb;
      } else if (typeof body.memory_mb === 'number') {
        memoryMb = body.memory_mb;
      } else if (typeof body.memoryBytes === 'number') {
        memoryMb = Math.round((body.memoryBytes / (1024 * 1024)) * 10) / 10;
      }
      if (typeof body.version === 'string') {
        version = body.version;
      }
    } catch {
      // Non-JSON health bodies are acceptable as long as HTTP status is inspected.
    }

    return {
      reachable: true,
      status: response.ok ? 'healthy' : 'unhealthy',
      httpStatus: response.status,
      latencyMs,
      memoryMb,
      version,
      error: response.ok ? null : `HTTP ${response.status}`,
    };
  } catch (err) {
    return {
      reachable: false,
      status: 'unreachable',
      httpStatus: null,
      latencyMs: Date.now() - started,
      memoryMb: null,
      version: null,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Check whether the opt-in Docker Unix socket exists and is readable/writable.
 * Never throws when the socket is absent or lacks permissions.
 */
export async function checkDockerSocket(
  socketPath: string = DEFAULT_DOCKER_SOCKET,
): Promise<DockerStatus> {
  try {
    const info = await stat(socketPath);
    if (!info.isSocket()) {
      return {
        available: false,
        socketPath,
        reason: 'Path exists but is not a Unix socket',
      };
    }
    await access(socketPath, fsConstants.R_OK | fsConstants.W_OK);
    return {
      available: true,
      socketPath,
      reason: null,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    const reason =
      code === 'ENOENT'
        ? 'Docker socket not mounted'
        : code === 'EACCES'
          ? 'Permission denied accessing Docker socket'
          : err instanceof Error
            ? err.message
            : 'Docker socket unavailable';
    return {
      available: false,
      socketPath,
      reason,
    };
  }
}

/**
 * Inspect a single local `aws-emulator` instance by port.
 */
export async function inspectInstance(
  port: number,
  opts: InspectOptions = {},
): Promise<InstanceInfo> {
  const baseDir = opts.baseDir ?? DEFAULT_EMULATOR_HOME;
  const configDir = join(baseDir, String(port));
  const caPath = join(configDir, 'ca.pem');
  const [health, ca] = await Promise.all([
    probeInstanceHealth(port, opts),
    computeCaFingerprint(caPath),
  ]);

  return {
    port,
    endpoint: `http://127.0.0.1:${port}`,
    healthUrl: `http://127.0.0.1:${port}/__admin/health`,
    configDir,
    health,
    ca,
  };
}

/**
 * Discover and inspect local `aws-emulator` instances and report opt-in Docker socket status.
 */
export async function listEmulatorInstances(
  opts: ListInstancesOptions = {},
): Promise<{ instances: InstanceInfo[]; docker: DockerStatus }> {
  const baseDir = opts.baseDir ?? DEFAULT_EMULATOR_HOME;
  const discovered = await discoverInstancePorts(baseDir);
  const portSet = new Set<number>(discovered);
  if (opts.ports) {
    for (const p of opts.ports) {
      if (isValidPort(p)) portSet.add(p);
    }
  }
  const ports = Array.from(portSet).sort((a, b) => a - b);

  const [instances, docker] = await Promise.all([
    Promise.all(ports.map((port) => inspectInstance(port, opts))),
    checkDockerSocket(opts.dockerSocketPath),
  ]);

  return { instances, docker };
}
