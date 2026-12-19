import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { ParsedServiceModel } from '@emulator-console/smithy-core';

const VALID_SERVICE_ID_RE = /^[a-z0-9][a-z0-9-]{0,99}$/i;
export const MAX_MODEL_BUNDLE_BYTES = 32 * 1024 * 1024;

export type ModelBundleResult =
  | { kind: 'ok'; model: ParsedServiceModel }
  | { kind: 'invalid'; message: string }
  | { kind: 'not_found'; message: string }
  | { kind: 'error'; message: string };

export function normalizeServiceId(rawId: string): string | null {
  if (typeof rawId !== 'string') return null;
  if (!VALID_SERVICE_ID_RE.test(rawId)) return null;
  return rawId.toLowerCase();
}

function getCandidateDirs(modelsDir?: string): string[] {
  if (modelsDir) return [resolve(modelsDir)];
  return [
    resolve(process.cwd(), '.cache/models/bundle'),
    resolve(process.cwd(), '../../.cache/models/bundle'),
  ];
}

function isWithinDir(baseDir: string, targetPath: string): boolean {
  const prefix = baseDir.endsWith(sep) ? baseDir : `${baseDir}${sep}`;
  return targetPath.startsWith(prefix);
}

function isParsedServiceModel(value: unknown): value is ParsedServiceModel {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.serviceId === 'string' &&
    typeof candidate.protocol === 'string' &&
    Array.isArray(candidate.operations)
  );
}

export function resolveModelBundle(rawServiceId: string, modelsDir?: string): ModelBundleResult {
  const serviceId = normalizeServiceId(rawServiceId);
  if (!serviceId) {
    return {
      kind: 'invalid',
      message: 'Invalid serviceId: must contain only alphanumeric characters and hyphens',
    };
  }

  for (const dir of getCandidateDirs(modelsDir)) {
    const filePath = resolve(dir, `${serviceId}.json`);
    if (!isWithinDir(dir, filePath)) {
      return {
        kind: 'invalid',
        message: 'Invalid serviceId: path traversal rejected',
      };
    }
    if (!existsSync(filePath)) continue;

    try {
      const realDir = realpathSync(dir);
      const realFile = realpathSync(filePath);
      if (!isWithinDir(realDir, realFile)) {
        return {
          kind: 'invalid',
          message: 'Invalid serviceId: path escapes model cache directory',
        };
      }

      const stats = statSync(realFile);
      if (stats.size > MAX_MODEL_BUNDLE_BYTES) {
        return {
          kind: 'error',
          message: `Model bundle for "${serviceId}" exceeds maximum allowed size`,
        };
      }

      const parsed: unknown = JSON.parse(readFileSync(realFile, 'utf8'));
      if (!isParsedServiceModel(parsed)) {
        return {
          kind: 'error',
          message: `Model bundle for "${serviceId}" is malformed`,
        };
      }

      return { kind: 'ok', model: parsed };
    } catch {
      return {
        kind: 'error',
        message: `Failed to read model bundle for "${serviceId}"`,
      };
    }
  }

  return {
    kind: 'not_found',
    message: `Model bundle not found for service "${serviceId}"`,
  };
}
