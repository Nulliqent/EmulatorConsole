import { describe, expect, it } from 'vitest';
import {
  buildDefaultInput,
  diagnoseError,
  filterOperations,
  formatResponseBody,
  getFallbackOperationsForService,
  validateOperationInput,
} from './ApiExplorer.js';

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
});
