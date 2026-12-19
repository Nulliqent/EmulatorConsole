import { request as httpRequest } from 'node:http';
import { checkDockerSocket, DEFAULT_DOCKER_SOCKET } from './instances.js';

export const MAX_DOCKER_LOG_BYTES = 16 * 1024 * 1024; // 16 MiB, consistent with proxy response cap
export const DEFAULT_DOCKER_LOG_TAIL = 200;
export const MAX_DOCKER_LOG_TAIL = 10000;
export const DEFAULT_DOCKER_TIMEOUT_MS = 10000;

const CONTAINER_ID_RE = /^[a-f0-9]{12,64}$/i;

const ALLOWED_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['com.emulator-console.service', 'aws-emulator'],
  ['org.aws-emulator.managed', 'true'],
];

const ALLOWED_IMAGE_REPOS = new Set([
  'ghcr.io/aws/aws-emulator',
  'public.ecr.aws/aws-emulator/aws-emulator',
  'aws/aws-emulator',
  'aws-emulator',
]);

export class DockerError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'DockerError';
    this.statusCode = statusCode;
  }
}

export interface ContainerIdentity {
  image: string;
  labels?: Record<string, string> | null;
}

export interface DockerContainerSummary {
  id: string;
  shortId: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: number[];
}

interface RawDockerContainerListItem {
  Id?: string;
  Names?: string[];
  Image?: string;
  State?: string;
  Status?: string;
  Labels?: Record<string, string> | null;
  Ports?: Array<{ PrivatePort?: number; PublicPort?: number }>;
}

interface DockerHttpResult {
  status: number;
  body: Buffer;
  truncated: boolean;
}

/**
 * Validate that a container identifier is a 12-to-64 character hexadecimal Docker ID.
 */
export function isValidContainerId(id: string): boolean {
  return typeof id === 'string' && CONTAINER_ID_RE.test(id);
}

/**
 * Strip digest (`@sha256:...`) and tag (`:tag`, preserving registry host ports) from an image reference.
 */
function stripImageTagAndDigest(image: string): string {
  const withoutDigest = image.split('@')[0] ?? '';
  const lastSlash = withoutDigest.lastIndexOf('/');
  const lastColon = withoutDigest.lastIndexOf(':');
  if (lastColon > lastSlash) {
    return withoutDigest.slice(0, lastColon);
  }
  return withoutDigest;
}

/**
 * Check whether a container matches the explicit `aws-emulator` label or image allowlist.
 */
export function isAllowedEmulatorContainer(container: ContainerIdentity): boolean {
  const labels = container.labels;
  if (labels && typeof labels === 'object') {
    for (const [key, expected] of ALLOWED_LABELS) {
      if (Object.hasOwn(labels, key) && labels[key] === expected) {
        return true;
      }
    }
  }

  if (typeof container.image === 'string' && container.image.length > 0) {
    const repo = stripImageTagAndDigest(container.image.trim().toLowerCase());
    return ALLOWED_IMAGE_REPOS.has(repo);
  }

  return false;
}

async function ensureDockerSocket(socketPath: string): Promise<void> {
  const status = await checkDockerSocket(socketPath);
  if (!status.available) {
    throw new DockerError(503, status.reason ?? 'Docker socket unavailable');
  }
}

function isSocketUnavailableError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'EACCES' || code === 'ECONNREFUSED';
}

function collectBoundedResponse(
  res: import('node:http').IncomingMessage,
  req: import('node:http').ClientRequest,
  maxBytes: number,
  truncateOnLimit: boolean,
  resolve: (result: DockerHttpResult) => void,
  reject: (err: Error) => void,
): void {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let settled = false;

  const finish = (truncated: boolean): void => {
    if (settled) return;
    settled = true;
    resolve({
      status: res.statusCode ?? 500,
      body: Buffer.concat(chunks),
      truncated,
    });
  };

  res.on('data', (chunk: Buffer) => {
    if (settled) return;
    if (totalBytes + chunk.byteLength > maxBytes) {
      if (truncateOnLimit) {
        const remaining = maxBytes - totalBytes;
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          totalBytes += remaining;
        }
        res.destroy();
        req.destroy();
        finish(true);
        return;
      }
      settled = true;
      const err = new DockerError(502, `Docker response exceeds maximum size of ${maxBytes} bytes`);
      res.destroy(err);
      req.destroy(err);
      reject(err);
      return;
    }
    chunks.push(chunk);
    totalBytes += chunk.byteLength;
  });

  res.on('end', () => finish(false));
  res.on('error', (err) => {
    if (settled) return;
    settled = true;
    reject(new DockerError(502, err.message));
  });
}

async function dockerRequest(opts: {
  socketPath: string;
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  maxBytes?: number;
  truncateOnLimit?: boolean;
  timeoutMs?: number;
}): Promise<DockerHttpResult> {
  await ensureDockerSocket(opts.socketPath);
  const maxBytes = opts.maxBytes ?? MAX_DOCKER_LOG_BYTES;
  const truncateOnLimit = opts.truncateOnLimit ?? false;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_DOCKER_TIMEOUT_MS;

  return new Promise<DockerHttpResult>((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath: opts.socketPath,
        method: opts.method,
        path: opts.path,
        headers: { Host: 'localhost' },
        timeout: timeoutMs,
      },
      (res) => collectBoundedResponse(res, req, maxBytes, truncateOnLimit, resolve, reject),
    );

    req.on('timeout', () => {
      req.destroy(new DockerError(504, `Docker API request timed out after ${timeoutMs}ms`));
    });
    req.on('error', (err) => {
      if (err instanceof DockerError) {
        reject(err);
        return;
      }
      if (isSocketUnavailableError(err)) {
        reject(new DockerError(503, 'Docker socket unavailable'));
        return;
      }
      reject(new DockerError(502, err.message));
    });
    req.end();
  });
}

function mapContainerSummary(raw: RawDockerContainerListItem): DockerContainerSummary | null {
  if (!raw.Id || !isValidContainerId(raw.Id)) return null;
  const image = raw.Image ?? '';
  if (!isAllowedEmulatorContainer({ image, labels: raw.Labels })) return null;

  const rawName = raw.Names?.[0] ?? raw.Id.slice(0, 12);
  const name = rawName.startsWith('/') ? rawName.slice(1) : rawName;
  const portSet = new Set<number>();
  for (const p of raw.Ports ?? []) {
    if (typeof p.PublicPort === 'number' && Number.isInteger(p.PublicPort)) {
      portSet.add(p.PublicPort);
    }
  }

  return {
    id: raw.Id,
    shortId: raw.Id.slice(0, 12),
    name,
    image,
    state: raw.State ?? 'unknown',
    status: raw.Status ?? '',
    ports: Array.from(portSet).sort((a, b) => a - b),
  };
}

function parseDockerJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    throw new DockerError(502, 'Invalid JSON response from Docker Engine API');
  }
}

/**
 * List existing containers on the Docker Unix socket that match the `aws-emulator` allowlist.
 */
export async function listDockerContainers(
  socketPath: string = DEFAULT_DOCKER_SOCKET,
): Promise<DockerContainerSummary[]> {
  const res = await dockerRequest({
    socketPath,
    method: 'GET',
    path: '/containers/json?all=1',
  });

  if (res.status < 200 || res.status >= 300) {
    throw new DockerError(502, `Docker API returned HTTP ${res.status} while listing containers`);
  }

  const parsed = parseDockerJson(res.body);
  if (!Array.isArray(parsed)) {
    return [];
  }

  const out: DockerContainerSummary[] = [];
  for (const item of parsed) {
    const mapped = mapContainerSummary(item as RawDockerContainerListItem);
    if (mapped) out.push(mapped);
  }
  return out;
}

export type DockerLifecycleAction = 'start' | 'stop' | 'restart' | 'remove';

interface RawDockerInspect {
  Id?: string;
  Config?: {
    Image?: string;
    Labels?: Record<string, string> | null;
    Tty?: boolean;
  };
  State?: {
    Running?: boolean;
    Status?: string;
  };
}

function assertValidContainerId(id: string): string {
  if (!isValidContainerId(id)) {
    throw new DockerError(
      400,
      'Invalid container ID: must be a 12-to-64 character hexadecimal Docker identifier',
    );
  }
  return id;
}

async function inspectAllowedContainer(
  containerId: string,
  socketPath: string,
): Promise<RawDockerInspect> {
  const validId = assertValidContainerId(containerId);
  const res = await dockerRequest({
    socketPath,
    method: 'GET',
    path: `/containers/${validId}/json`,
  });

  if (res.status === 404) {
    throw new DockerError(404, `Container "${validId}" not found`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new DockerError(502, `Docker API returned HTTP ${res.status} inspecting container`);
  }

  const inspected = parseDockerJson(res.body) as RawDockerInspect;
  const image = inspected.Config?.Image ?? '';
  const labels = inspected.Config?.Labels;
  if (!isAllowedEmulatorContainer({ image, labels })) {
    throw new DockerError(
      403,
      `Forbidden: container "${validId}" does not match the aws-emulator label/image allowlist`,
    );
  }

  return inspected;
}

/**
 * Execute a scoped lifecycle action (`start`, `stop`, `restart`, or `remove`) on an
 * existing `aws-emulator` container over the Docker Unix socket.
 */
export async function runDockerContainerAction(
  containerId: string,
  action: DockerLifecycleAction,
  socketPath: string = DEFAULT_DOCKER_SOCKET,
): Promise<{ id: string; action: DockerLifecycleAction; ok: true }> {
  const validId = assertValidContainerId(containerId);
  const inspected = await inspectAllowedContainer(validId, socketPath);
  const resolvedId =
    inspected.Id && isValidContainerId(inspected.Id) ? inspected.Id : validId;

  if (action === 'start' && inspected.State?.Running) {
    throw new DockerError(409, `Container "${resolvedId}" is already running`);
  }

  const method = action === 'remove' ? 'DELETE' : 'POST';
  const path =
    action === 'remove'
      ? `/containers/${resolvedId}`
      : `/containers/${resolvedId}/${action}`;

  const res = await dockerRequest({
    socketPath,
    method,
    path,
  });

  // 204 success, 304 already stopped/started (not modified).
  if (res.status === 204 || res.status === 304 || (res.status >= 200 && res.status < 300)) {
    return { id: resolvedId, action, ok: true };
  }
  if (res.status === 404) {
    throw new DockerError(404, `Container "${resolvedId}" not found`);
  }
  if (res.status === 409) {
    throw new DockerError(409, `Container "${resolvedId}" cannot perform "${action}" in its current state`);
  }
  throw new DockerError(502, `Docker API returned HTTP ${res.status} for action "${action}"`);
}

export interface DockerLogsOptions {
  socketPath?: string;
  tail?: number;
  maxBytes?: number;
}

export interface DockerLogsResult {
  id: string;
  tail: number;
  logs: string;
  truncated: boolean;
}

function validateLogTail(rawTail: number | undefined): number {
  const tail = rawTail ?? DEFAULT_DOCKER_LOG_TAIL;
  if (!Number.isInteger(tail) || tail < 1 || tail > MAX_DOCKER_LOG_TAIL) {
    throw new DockerError(
      400,
      `Invalid tail value: must be an integer between 1 and ${MAX_DOCKER_LOG_TAIL}`,
    );
  }
  return tail;
}

/**
 * Demultiplex Docker Engine non-TTY log frames (`[streamType, 0, 0, 0, lenBE32, payload]`).
 * Stops cleanly if a trailing frame was cut short by the byte cap.
 */
function demuxDockerLogStream(raw: Buffer): string {
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= raw.byteLength) {
    const streamType = raw[offset];
    const headerPadOk = raw[offset + 1] === 0 && raw[offset + 2] === 0 && raw[offset + 3] === 0;
    if ((streamType !== 0 && streamType !== 1 && streamType !== 2) || !headerPadOk) {
      return raw.toString('utf8');
    }
    const size = raw.readUInt32BE(offset + 4);
    offset += 8;
    const end = Math.min(offset + size, raw.byteLength);
    parts.push(raw.subarray(offset, end));
    offset = end;
  }
  return Buffer.concat(parts).toString('utf8');
}

/**
 * Retrieve bounded logs from an allowed `aws-emulator` container over the Docker Unix socket.
 */
export async function getDockerContainerLogs(
  containerId: string,
  opts: DockerLogsOptions = {},
): Promise<DockerLogsResult> {
  const validId = assertValidContainerId(containerId);
  const tail = validateLogTail(opts.tail);
  const socketPath = opts.socketPath ?? DEFAULT_DOCKER_SOCKET;
  const maxBytes = opts.maxBytes ?? MAX_DOCKER_LOG_BYTES;

  const inspected = await inspectAllowedContainer(validId, socketPath);
  const resolvedId =
    inspected.Id && isValidContainerId(inspected.Id) ? inspected.Id : validId;
  const res = await dockerRequest({
    socketPath,
    method: 'GET',
    path: `/containers/${resolvedId}/logs?stdout=1&stderr=1&tail=${tail}&timestamps=1`,
    maxBytes,
    truncateOnLimit: true,
  });

  if (res.status === 404) {
    throw new DockerError(404, `Container "${resolvedId}" not found`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new DockerError(502, `Docker API returned HTTP ${res.status} fetching logs`);
  }

  const isTty = inspected.Config?.Tty === true;
  const logs = isTty ? res.body.toString('utf8') : demuxDockerLogStream(res.body);

  return {
    id: resolvedId,
    tail,
    logs,
    truncated: res.truncated,
  };
}
