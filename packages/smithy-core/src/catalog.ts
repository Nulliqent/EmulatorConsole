import type { SupportedProtocol } from './index.js';
import type { ParsedServiceModel } from './model.js';

export type EmulationMode = 'Interactive' | 'Control Plane' | 'Response Emulation';

export interface ServiceScore {
  serviceId: string;
  fidelity?: number;
  operations?: number;
  emulatedOperations?: number;
}

export interface ServiceMetadataOverride {
  displayName?: string;
  cliPrefix?: string;
  category?: string;
  emulationMode?: EmulationMode;
  notes?: string[];
  limitations?: string[];
}

export interface ServiceCatalogEntry {
  id: string;
  serviceId: string;
  displayName: string;
  cliPrefix: string;
  endpointPrefix: string;
  category: string;
  protocol: SupportedProtocol;
  emulationMode: EmulationMode;
  operationCount: number;
  fidelity?: number;
  notes?: string[];
  limitations?: string[];
  modelFile: string;
}

export interface ServiceCatalog {
  version: string;
  generatedAt: string;
  refs: {
    apiModelsAws: string;
    awsEmulator: string;
  };
  services: ServiceCatalogEntry[];
}

export interface BuildServiceCatalogOptions {
  refs: {
    apiModelsAws: string;
    awsEmulator: string;
  };
  scores?: Record<string, ServiceScore>;
  overrides?: Record<string, ServiceMetadataOverride>;
  generatedAt?: string;
}

export const DEFAULT_SERVICE_OVERRIDES: Record<string, ServiceMetadataOverride> = {
  s3: {
    displayName: 'Amazon S3',
    cliPrefix: 's3',
    category: 'Storage',
    emulationMode: 'Interactive',
  },
  dynamodb: {
    displayName: 'Amazon DynamoDB',
    cliPrefix: 'dynamodb',
    category: 'Database',
    emulationMode: 'Interactive',
  },
  sqs: {
    displayName: 'Amazon SQS',
    cliPrefix: 'sqs',
    category: 'Application Integration',
    emulationMode: 'Interactive',
  },
  secretsmanager: {
    displayName: 'AWS Secrets Manager',
    cliPrefix: 'secretsmanager',
    category: 'Security, Identity, & Compliance',
    emulationMode: 'Interactive',
  },
  ssm: {
    displayName: 'AWS Systems Manager',
    cliPrefix: 'ssm',
    category: 'Management & Governance',
    emulationMode: 'Interactive',
  },
  iam: {
    displayName: 'AWS IAM',
    cliPrefix: 'iam',
    category: 'Security, Identity, & Compliance',
    emulationMode: 'Interactive',
  },
  sts: {
    displayName: 'AWS STS',
    cliPrefix: 'sts',
    category: 'Security, Identity, & Compliance',
    emulationMode: 'Interactive',
  },
};

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]/g, '');
}

function inferEmulationMode(score?: ServiceScore, override?: ServiceMetadataOverride): EmulationMode {
  if (override?.emulationMode) return override.emulationMode;
  if (typeof score?.fidelity === 'number') {
    if (score.fidelity >= 0.7) return 'Control Plane';
    return 'Response Emulation';
  }
  return 'Response Emulation';
}

/**
 * Compiles parsed Smithy service models, upstream fidelity scores, and curated
 * metadata overrides into a sorted ServiceCatalog.
 */
export function buildServiceCatalog(
  models: ParsedServiceModel[],
  options: BuildServiceCatalogOptions,
): ServiceCatalog {
  const scores = options.scores ?? {};
  const overrides = { ...DEFAULT_SERVICE_OVERRIDES, ...(options.overrides ?? {}) };

  const services: ServiceCatalogEntry[] = models.map((model) => {
    const id = normalizeKey(model.endpointPrefix || model.serviceId);
    const score =
      scores[id] ?? scores[normalizeKey(model.serviceId)] ?? scores[model.serviceId];
    const override =
      overrides[id] ?? overrides[normalizeKey(model.serviceId)] ?? overrides[model.serviceId];

    const entry: ServiceCatalogEntry = {
      id,
      serviceId: model.serviceId,
      displayName: override?.displayName ?? model.serviceId,
      cliPrefix: override?.cliPrefix ?? id,
      endpointPrefix: model.endpointPrefix,
      category: override?.category ?? 'Other',
      protocol: model.protocol,
      emulationMode: inferEmulationMode(score, override),
      operationCount: model.operations.length,
      modelFile: `bundle/${id}.json`,
    };

    if (typeof score?.fidelity === 'number') {
      entry.fidelity = score.fidelity;
    }
    if (override?.notes) {
      entry.notes = override.notes;
    }
    if (override?.limitations) {
      entry.limitations = override.limitations;
    }
    return entry;
  });

  services.sort((a, b) => a.displayName.localeCompare(b.displayName));

  return {
    version: '1.0.0',
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    refs: options.refs,
    services,
  };
}

/**
 * Parses and validates a serialized ServiceCatalog JSON string or object.
 */
export function loadServiceCatalog(input: string | unknown): ServiceCatalog {
  const data = typeof input === 'string' ? (JSON.parse(input) as unknown) : input;
  if (!data || typeof data !== 'object') {
    throw new Error('Invalid service catalog: expected an object');
  }
  const catalog = data as Record<string, unknown>;
  if (!Array.isArray(catalog.services)) {
    throw new Error('Invalid service catalog: missing services array');
  }
  if (!catalog.refs || typeof catalog.refs !== 'object') {
    throw new Error('Invalid service catalog: missing refs object');
  }
  return catalog as unknown as ServiceCatalog;
}

/**
 * Filters a ServiceCatalog by case-insensitive substring match against
 * displayName, serviceId, endpointPrefix, cliPrefix, or category.
 */
export function searchServiceCatalog(
  catalog: ServiceCatalog,
  query: string,
): ServiceCatalogEntry[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return catalog.services;
  return catalog.services.filter(
    (entry) =>
      entry.displayName.toLowerCase().includes(trimmed) ||
      entry.serviceId.toLowerCase().includes(trimmed) ||
      entry.endpointPrefix.toLowerCase().includes(trimmed) ||
      entry.cliPrefix.toLowerCase().includes(trimmed) ||
      entry.category.toLowerCase().includes(trimmed),
  );
}
