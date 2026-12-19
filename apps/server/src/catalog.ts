import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  loadServiceCatalog,
  searchServiceCatalog,
  type ServiceCatalog,
  type ServiceCatalogEntry,
} from '@emulator-console/smithy-core';

export interface CatalogResponse extends ServiceCatalog {
  source: 'cache' | 'fallback';
  totalCount: number;
}

const FALLBACK_SERVICES: ServiceCatalogEntry[] = [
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
    id: 'sns',
    serviceId: 'SNS',
    displayName: 'Amazon SNS',
    cliPrefix: 'sns',
    endpointPrefix: 'sns',
    category: 'Messaging & APIs',
    protocol: 'awsQuery',
    emulationMode: 'Interactive',
    operationCount: 41,
    fidelity: 0.85,
    notes: ['Topics, subscriptions, and local publish operations.'],
    limitations: ['External SMS/email delivery is not performed.'],
    modelFile: 'bundle/sns.json',
  },
  {
    id: 'lambda',
    serviceId: 'Lambda',
    displayName: 'AWS Lambda',
    cliPrefix: 'lambda',
    endpointPrefix: 'lambda',
    category: 'Compute',
    protocol: 'restJson1',
    emulationMode: 'Interactive',
    operationCount: 72,
    fidelity: 0.81,
    notes: ['Function metadata, versions, aliases, and event source mappings.'],
    limitations: ['Execution sandboxing depends on local runtime configuration.'],
    modelFile: 'bundle/lambda.json',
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
    id: 'rds',
    serviceId: 'RDS',
    displayName: 'Amazon RDS',
    cliPrefix: 'rds',
    endpointPrefix: 'rds',
    category: 'Databases',
    protocol: 'awsQuery',
    emulationMode: 'Control Plane',
    operationCount: 121,
    fidelity: 0.71,
    notes: ['Control-plane DB instance, cluster, and parameter group metadata.'],
    limitations: ['No real database engine process is started.'],
    modelFile: 'bundle/rds.json',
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

export const FALLBACK_CATALOG: ServiceCatalog = {
  version: '1.0.0',
  generatedAt: '2026-01-01T00:00:00.000Z',
  refs: {
    apiModelsAws: 'fallback',
    awsEmulator: 'fallback',
  },
  services: FALLBACK_SERVICES,
};

export function resolveCatalog(catalogPath?: string, query?: string): CatalogResponse {
  const candidates = catalogPath
    ? [resolve(catalogPath)]
    : [
        resolve(process.cwd(), '.cache/models/catalog.json'),
        resolve(process.cwd(), '../../.cache/models/catalog.json'),
      ];

  let catalog: ServiceCatalog = FALLBACK_CATALOG;
  let source: 'cache' | 'fallback' = 'fallback';

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      try {
        const raw = readFileSync(candidate, 'utf8');
        catalog = loadServiceCatalog(raw);
        source = 'cache';
        break;
      } catch {
        // Fall through to next candidate or fallback catalog
      }
    }
  }

  const trimmed = query?.trim() ?? '';
  const services = trimmed ? searchServiceCatalog(catalog, trimmed) : catalog.services;

  return {
    ...catalog,
    services,
    source,
    totalCount: catalog.services.length,
  };
}
