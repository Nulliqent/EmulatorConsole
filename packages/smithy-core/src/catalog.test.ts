import { describe, expect, it } from 'vitest';
import {
  buildServiceCatalog,
  loadServiceCatalog,
  searchServiceCatalog,
} from './catalog.js';
import type { ParsedServiceModel } from './model.js';

const mockModels: ParsedServiceModel[] = [
  {
    serviceShapeId: 'com.amazonaws.s3#AmazonS3',
    serviceId: 'S3',
    endpointPrefix: 's3',
    protocol: 'restXml',
    protocols: ['restXml'],
    operations: [{ name: 'ListBuckets', shapeId: 'com.amazonaws.s3#ListBuckets', errors: [], readonly: true, idempotent: false }],
    shapes: {},
  },
  {
    serviceShapeId: 'com.amazonaws.dynamodb#DynamoDB_20120810',
    serviceId: 'DynamoDB',
    endpointPrefix: 'dynamodb',
    protocol: 'awsJson1_0',
    protocols: ['awsJson1_0'],
    operations: [],
    shapes: {},
  },
  {
    serviceShapeId: 'com.amazonaws.foo#FooService',
    serviceId: 'Foo',
    endpointPrefix: 'foo',
    protocol: 'restJson1',
    protocols: ['restJson1'],
    operations: [],
    shapes: {},
  },
];

describe('ServiceCatalog', () => {
  it('builds a sorted catalog combining fidelity scores and curated overrides', () => {
    const catalog = buildServiceCatalog(mockModels, {
      refs: { apiModelsAws: 'abc123', awsEmulator: 'def456' },
      generatedAt: '2026-12-19T00:00:00.000Z',
      scores: {
        s3: { serviceId: 's3', fidelity: 0.92 },
        foo: { serviceId: 'foo', fidelity: 0.8 },
      },
    });

    expect(catalog.refs).toEqual({ apiModelsAws: 'abc123', awsEmulator: 'def456' });
    expect(catalog.services.map((s) => s.id)).toEqual(['dynamodb', 's3', 'foo']);

    const s3 = catalog.services.find((s) => s.id === 's3')!;
    expect(s3.displayName).toBe('Amazon S3');
    expect(s3.emulationMode).toBe('Interactive');
    expect(s3.fidelity).toBe(0.92);
    expect(s3.operationCount).toBe(1);
    expect(s3.modelFile).toBe('bundle/s3.json');

    const foo = catalog.services.find((s) => s.id === 'foo')!;
    expect(foo.emulationMode).toBe('Control Plane');
    expect(foo.category).toBe('Other');
  });

  it('loads and validates serialized catalog JSON', () => {
    const built = buildServiceCatalog(mockModels, {
      refs: { apiModelsAws: 'a', awsEmulator: 'b' },
    });
    const loaded = loadServiceCatalog(JSON.stringify(built));
    expect(loaded.services).toHaveLength(3);
    expect(() => loadServiceCatalog('{"services":[]}')).toThrow(/refs/);
  });

  it('searches catalog entries case-insensitively', () => {
    const catalog = buildServiceCatalog(mockModels, {
      refs: { apiModelsAws: 'a', awsEmulator: 'b' },
    });
    expect(searchServiceCatalog(catalog, 'dynamo').map((s) => s.id)).toEqual(['dynamodb']);
    expect(searchServiceCatalog(catalog, 'storage').map((s) => s.id)).toEqual(['s3']);
    expect(searchServiceCatalog(catalog, '')).toHaveLength(3);
  });
});
