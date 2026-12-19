export type EmulationMode = 'Interactive' | 'Control Plane' | 'Response Emulation';
export type ThemeMode = 'dark' | 'light';
export type WorkspaceMode = 'ui' | 'split' | 'cli';
export type WorkbenchView = 'services' | 'explorer' | 'traffic' | 'cli' | 'docker';

export interface ServiceCatalogEntry {
  id: string;
  serviceId: string;
  displayName: string;
  cliPrefix: string;
  endpointPrefix: string;
  category: string;
  protocol: string;
  emulationMode: EmulationMode;
  operationCount: number;
  fidelity?: number;
  notes?: string[];
  limitations?: string[];
  modelFile: string;
}

export interface ServiceCatalogResponse {
  version: string;
  generatedAt: string;
  refs: {
    apiModelsAws: string;
    awsEmulator: string;
  };
  services: ServiceCatalogEntry[];
  source?: 'cache' | 'fallback';
  totalCount?: number;
}

export const STORAGE_KEYS = {
  theme: 'emulator-console.theme',
  pinned: 'emulator-console.pinned',
  openTabs: 'emulator-console.open-tabs',
  activeService: 'emulator-console.active-service',
} as const;

export const DEFAULT_PINNED_IDS = ['s3', 'dynamodb', 'sqs', 'secretsmanager'];
export const DEFAULT_OPEN_TAB_IDS = ['s3', 'dynamodb'];

export const FALLBACK_SERVICES: ServiceCatalogEntry[] = [
  {
    id: 's3',
    serviceId: 'S3',
    displayName: 'Amazon S3',
    cliPrefix: 's3',
    endpointPrefix: 's3',
    category: 'Storage',
    protocol: 'restXml',
    emulationMode: 'Interactive',
    operationCount: 98,
    fidelity: 0.96,
    notes: ['Bucket and object CRUD, multipart upload, and tagging work locally in memory.'],
    limitations: ['In-memory only; state clears when the emulator restarts.'],
    modelFile: 'bundle/s3.json',
  },
  {
    id: 'dynamodb',
    serviceId: 'DynamoDB',
    displayName: 'Amazon DynamoDB',
    cliPrefix: 'dynamodb',
    endpointPrefix: 'dynamodb',
    category: 'Databases',
    protocol: 'awsJson1_0',
    emulationMode: 'Interactive',
    operationCount: 54,
    fidelity: 0.94,
    notes: ['Tables, items, Query, Scan, and batch operations are supported locally.'],
    limitations: ['IAM policies are not enforced; global tables are not replicated.'],
    modelFile: 'bundle/dynamodb.json',
  },
  {
    id: 'sqs',
    serviceId: 'SQS',
    displayName: 'Amazon SQS',
    cliPrefix: 'sqs',
    endpointPrefix: 'sqs',
    category: 'Messaging & APIs',
    protocol: 'awsJson1_0',
    emulationMode: 'Interactive',
    operationCount: 25,
    fidelity: 0.92,
    notes: ['Standard and FIFO queue creation, SendMessage, ReceiveMessage, and DeleteMessage.'],
    limitations: ['In-memory only; DLQ redrive timing is simplified.'],
    modelFile: 'bundle/sqs.json',
  },
  {
    id: 'secretsmanager',
    serviceId: 'Secrets Manager',
    displayName: 'AWS Secrets Manager',
    cliPrefix: 'secretsmanager',
    endpointPrefix: 'secretsmanager',
    category: 'Security & Identity',
    protocol: 'awsJson1_1',
    emulationMode: 'Interactive',
    operationCount: 24,
    fidelity: 0.93,
    notes: ['Create, retrieve, update, rotate metadata, and delete secrets locally.'],
    limitations: ['KMS encryption and IAM policy enforcement are simplified.'],
    modelFile: 'bundle/secretsmanager.json',
  },
  {
    id: 'ssm',
    serviceId: 'SSM',
    displayName: 'AWS Systems Manager',
    cliPrefix: 'ssm',
    endpointPrefix: 'ssm',
    category: 'Management & Ops',
    protocol: 'awsJson1_1',
    emulationMode: 'Interactive',
    operationCount: 132,
    fidelity: 0.88,
    notes: ['Parameter Store Get/Put/Delete and path hierarchies work locally.'],
    limitations: ['Fleet Manager and EC2 run-command agents are not emulated.'],
    modelFile: 'bundle/ssm.json',
  },
  {
    id: 'iam',
    serviceId: 'IAM',
    displayName: 'AWS IAM',
    cliPrefix: 'iam',
    endpointPrefix: 'iam',
    category: 'Security & Identity',
    protocol: 'awsQuery',
    emulationMode: 'Interactive',
    operationCount: 158,
    fidelity: 0.87,
    notes: ['Users, roles, policies, and access keys can be created and inspected.'],
    limitations: ['IAM policy evaluation is not strictly enforced on data-plane calls.'],
    modelFile: 'bundle/iam.json',
  },
  {
    id: 'sts',
    serviceId: 'STS',
    displayName: 'AWS STS',
    cliPrefix: 'sts',
    endpointPrefix: 'sts',
    category: 'Security & Identity',
    protocol: 'awsQuery',
    emulationMode: 'Interactive',
    operationCount: 8,
    fidelity: 0.91,
    notes: ['GetCallerIdentity, AssumeRole, and session token operations.'],
    limitations: ['Federation with external IdPs is not performed.'],
    modelFile: 'bundle/sts.json',
  },
  {
    id: 'ec2',
    serviceId: 'EC2',
    displayName: 'Amazon EC2',
    cliPrefix: 'ec2',
    endpointPrefix: 'ec2',
    category: 'Compute',
    protocol: 'ec2Query',
    emulationMode: 'Control Plane',
    operationCount: 512,
    fidelity: 0.74,
    notes: ['Stateful in-memory VPC, subnet, security group, and instance metadata CRUD.'],
    limitations: ['No real virtual machines or hypervisor networking are provisioned.'],
    modelFile: 'bundle/ec2.json',
  },
  {
    id: 'bedrock-runtime',
    serviceId: 'Bedrock Runtime',
    displayName: 'Amazon Bedrock Runtime',
    cliPrefix: 'bedrock-runtime',
    endpointPrefix: 'bedrock-runtime',
    category: 'AI / ML',
    protocol: 'restJson1',
    emulationMode: 'Response Emulation',
    operationCount: 11,
    fidelity: 0.35,
    notes: ['Request/response contract validation and synthetic payload testing.'],
    limitations: [
      'No real ML inference or foundation model execution.',
      'Unimplemented operations return 501 NotImplemented.',
    ],
    modelFile: 'bundle/bedrock-runtime.json',
  },
];

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadTheme(storage: Storage | null = safeStorage()): ThemeMode {
  const value = storage?.getItem(STORAGE_KEYS.theme);
  return value === 'light' ? 'light' : 'dark';
}

export function saveTheme(theme: ThemeMode, storage: Storage | null = safeStorage()): void {
  storage?.setItem(STORAGE_KEYS.theme, theme);
}

export function loadStringList(
  key: string,
  fallback: string[],
  storage: Storage | null = safeStorage(),
): string[] {
  const raw = storage?.getItem(key);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return parsed;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function saveStringList(
  key: string,
  items: string[],
  storage: Storage | null = safeStorage(),
): void {
  storage?.setItem(key, JSON.stringify(items));
}

export function loadActiveServiceId(
  fallback: string,
  storage: Storage | null = safeStorage(),
): string {
  return storage?.getItem(STORAGE_KEYS.activeService) || fallback;
}

export function saveActiveServiceId(id: string, storage: Storage | null = safeStorage()): void {
  storage?.setItem(STORAGE_KEYS.activeService, id);
}

export function filterServices(
  services: ServiceCatalogEntry[],
  query: string,
): ServiceCatalogEntry[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return services;
  return services.filter(
    (s) =>
      s.displayName.toLowerCase().includes(trimmed) ||
      s.serviceId.toLowerCase().includes(trimmed) ||
      s.cliPrefix.toLowerCase().includes(trimmed) ||
      s.endpointPrefix.toLowerCase().includes(trimmed) ||
      s.category.toLowerCase().includes(trimmed),
  );
}

export function groupServicesByCategory(
  services: ServiceCatalogEntry[],
): Array<{ category: string; items: ServiceCatalogEntry[] }> {
  const groups = new Map<string, ServiceCatalogEntry[]>();
  for (const service of services) {
    const list = groups.get(service.category) ?? [];
    list.push(service);
    groups.set(service.category, list);
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([category, items]) => ({ category, items }));
}

export function emulationModeClass(mode: EmulationMode): string {
  if (mode === 'Interactive') return 'is-interactive';
  if (mode === 'Control Plane') return 'is-control-plane';
  return 'is-response-emulation';
}

export function getEmulationDetails(service: ServiceCatalogEntry): {
  notes: string[];
  limitations: string[];
} {
  if (service.notes?.length || service.limitations?.length) {
    return {
      notes: service.notes ?? [],
      limitations: service.limitations ?? [],
    };
  }
  if (service.emulationMode === 'Interactive') {
    return {
      notes: ['Interactive local data-plane and control-plane operations are available.'],
      limitations: ['In-memory only; state clears when the emulator restarts.'],
    };
  }
  if (service.emulationMode === 'Control Plane') {
    return {
      notes: ['Stateful in-memory control-plane CRUD operations are emulated.'],
      limitations: ['Underlying compute/hardware resources are not provisioned locally.'],
    };
  }
  return {
    notes: ['Response contract validation and synthetic payload testing.'],
    limitations: [
      'Response emulation only; no real backing infrastructure or ML inference.',
      'Unimplemented operations return 501 NotImplemented.',
    ],
  };
}
