import { describe, expect, it, vi } from 'vitest';
import {
  buildDefaultInput,
  diagnoseError,
  fetchServiceModelSpec,
  filterOperations,
  formatResponseBody,
  getFallbackOperationsForService,
  modelBundleToExplorerSpec,
  unwrapProxyInvokeResponse,
  validateOperationInput,
  type SmithyModelBundle,
} from './ApiExplorer.js';

const SAMPLE_BUNDLE: SmithyModelBundle = {
  serviceId: 'DemoDB',
  endpointPrefix: 'demodb',
  protocol: 'restJson1',
  operations: [
    {
      name: 'CreateRecord',
      input: 'com.example#CreateRecordInput',
      http: { method: 'PUT', uri: '/records/{Name}' },
      documentation: '<p>Creates a record.</p>',
    },
    {
      name: 'ListRecords',
    },
  ],
  shapes: {
    'com.example#CreateRecordInput': {
      type: 'structure',
      members: {
        Name: {
          target: 'smithy.api#String',
          traits: {
            'smithy.api#required': {},
            'smithy.api#documentation': 'Record identifier.',
          },
        },
        Count: {
          target: 'smithy.api#Integer',
        },
        Active: {
          target: 'smithy.api#Boolean',
        },
        Tags: {
          target: 'com.example#TagMap',
        },
      },
    },
    'smithy.api#String': { type: 'string' },
    'smithy.api#Integer': { type: 'integer' },
    'smithy.api#Boolean': { type: 'boolean' },
    'com.example#TagMap': { type: 'map' },
  },
};

describe('ApiExplorer helpers', () => {
  it('returns known fallback operations for S3 and generic fallback for unknown services', () => {
    const s3 = getFallbackOperationsForService('s3');
    expect(s3.protocol).toBe('restXml');
    expect(s3.operations.some((op) => op.name === 'ListBuckets')).toBe(true);

    const unknown = getFallbackOperationsForService('athena');
    expect(unknown.serviceId).toBe('athena');
    expect(unknown.operations.length).toBeGreaterThan(0);
  });

  it('filters operations by name, method, or description', () => {
    const ops = getFallbackOperationsForService('s3').operations;
    expect(filterOperations(ops, '').length).toBe(ops.length);
    expect(filterOperations(ops, 'bucket').length).toBe(ops.length);
    expect(filterOperations(ops, 'PUT').map((o) => o.name)).toEqual(['CreateBucket']);
  });

  it('builds default input values and validates required fields', () => {
    const createBucket = getFallbackOperationsForService('s3').operations.find(
      (o) => o.name === 'CreateBucket',
    )!;
    expect(buildDefaultInput(createBucket)).toEqual({ Bucket: '' });
    expect(validateOperationInput(createBucket, { Bucket: '' })).toEqual(['Bucket is required.']);
    expect(validateOperationInput(createBucket, { Bucket: 'my-bucket' })).toEqual([]);
  });

  it('formats JSON and XML response bodies', () => {
    expect(formatResponseBody('{"a":1,"b":2}', 'application/json')).toBe(
      '{\n  "a": 1,\n  "b": 2\n}',
    );
    expect(formatResponseBody('<Root><Item>ok</Item></Root>', 'application/xml')).toBe(
      '<Root>\n<Item>ok</Item>\n</Root>',
    );
    expect(formatResponseBody('plain text', 'text/plain')).toBe('plain text');
  });

  it('diagnoses non-2xx HTTP errors and returns null for 2xx', () => {
    expect(diagnoseError(200, '{}')).toBeNull();
    expect(diagnoseError(400, 'invalid')).toContain('Bad Request');
    expect(diagnoseError(403, 'SignatureDoesNotMatch')).toContain('SigV4');
    expect(diagnoseError(404, 'missing')).toContain('Not Found');
    expect(diagnoseError(502, 'ECONNREFUSED')).toContain('aws-emulator');
  });

  it('converts a compiled Smithy model bundle into typed ExplorerServiceSpec', () => {
    const spec = modelBundleToExplorerSpec(SAMPLE_BUNDLE);
    expect(spec.serviceId).toBe('DemoDB');
    expect(spec.endpointPrefix).toBe('demodb');
    expect(spec.protocol).toBe('restJson1');
    expect(spec.operations).toHaveLength(2);

    const createOp = spec.operations[0]!;
    expect(createOp.name).toBe('CreateRecord');
    expect(createOp.method).toBe('PUT');
    expect(createOp.uri).toBe('/records/{Name}');
    expect(createOp.description).toBe('Creates a record.');
    expect(createOp.fields).toEqual([
      { name: 'Name', type: 'string', required: true, description: 'Record identifier.' },
      { name: 'Count', type: 'number', required: false, description: undefined },
      { name: 'Active', type: 'boolean', required: false, description: undefined },
      { name: 'Tags', type: 'json', required: false, description: undefined },
    ]);

    const listOp = spec.operations[1]!;
    expect(listOp.method).toBe('POST');
    expect(listOp.uri).toBe('/');
    expect(listOp.fields).toEqual([]);
  });

  it('fetches live model bundle and falls back cleanly on 404 or network failure', async () => {
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => SAMPLE_BUNDLE,
    });
    const loaded = await fetchServiceModelSpec('demodb', undefined, okFetch as unknown as typeof fetch);
    expect(okFetch).toHaveBeenCalledWith('/api/models/demodb', { signal: undefined });
    expect(loaded.source).toBe('model');
    expect(loaded.spec.serviceId).toBe('DemoDB');

    const notFoundFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ error: 'ModelNotFound' }),
    });
    const fallback404 = await fetchServiceModelSpec('s3', undefined, notFoundFetch as unknown as typeof fetch);
    expect(fallback404.source).toBe('fallback');
    expect(fallback404.spec.serviceId).toBe('S3');

    const offlineFetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const fallbackOffline = await fetchServiceModelSpec('sqs', undefined, offlineFetch as unknown as typeof fetch);
    expect(fallbackOffline.source).toBe('fallback');
    expect(fallbackOffline.spec.serviceId).toBe('SQS');
  });

  it('unwraps /api/proxy/invoke envelopes so upstream 4xx/5xx errors surface real status', () => {
    const errRaw = JSON.stringify({
      ok: false,
      status: 404,
      error: { code: 'ResourceNotFoundException', message: 'Table not found' },
      headers: { 'content-type': 'application/json', 'x-amzn-requestid': 'req-123' },
    });
    const errRes = unwrapProxyInvokeResponse(200, errRaw, { 'content-type': 'application/json' }, 15);
    expect(errRes.status).toBe(404);
    expect(errRes.headers['x-amzn-requestid']).toBe('req-123');
    expect(errRes.body).toContain('ResourceNotFoundException');
    expect(errRes.diagnosis).toContain('Not Found (404)');

    const okRaw = JSON.stringify({
      ok: true,
      status: 200,
      data: { TableNames: ['orders'] },
      headers: { 'content-type': 'application/json' },
    });
    const okRes = unwrapProxyInvokeResponse(200, okRaw, { 'content-type': 'application/json' }, 8);
    expect(okRes.status).toBe(200);
    expect(okRes.diagnosis).toBeNull();
    expect(JSON.parse(okRes.body)).toEqual({ TableNames: ['orders'] });
  });
});
