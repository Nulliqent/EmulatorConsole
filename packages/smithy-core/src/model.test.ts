import { describe, expect, it } from 'vitest';
import {
  parseSmithyModel,
  resolveProtocol,
  resolveProtocols,
  type SmithyModel,
} from './model.js';

describe('resolveProtocol', () => {
  it.each([
    ['aws.protocols#restJson1', 'restJson1'],
    ['aws.protocols#awsJson1_0', 'awsJson1_0'],
    ['aws.protocols#awsJson1_1', 'awsJson1_1'],
    ['aws.protocols#restXml', 'restXml'],
    ['aws.protocols#awsQuery', 'awsQuery'],
    ['aws.protocols#ec2Query', 'ec2Query'],
    ['smithy.protocols#rpcv2Cbor', 'rpcv2Cbor'],
  ])('resolves %s to %s', (trait, expected) => {
    expect(resolveProtocol({ [trait]: {} })).toBe(expected);
  });

  it('returns all matching protocols in canonical order', () => {
    expect(
      resolveProtocols({
        'smithy.protocols#rpcv2Cbor': {},
        'aws.protocols#awsJson1_0': {},
        'aws.protocols#restJson1': {},
      }),
    ).toEqual(['restJson1', 'awsJson1_0', 'rpcv2Cbor']);
  });

  it('returns null when no supported protocol trait is present', () => {
    expect(resolveProtocol({ 'aws.api#service': {} })).toBeNull();
    expect(resolveProtocol(undefined)).toBeNull();
  });
});

describe('parseSmithyModel', () => {
  it('extracts service metadata, protocol, operations, and shapes', () => {
    const model: SmithyModel = {
      smithy: '2.0',
      shapes: {
        'com.amazonaws.s3#AmazonS3': {
          type: 'service',
          version: '2006-03-01',
          operations: [{ target: 'com.amazonaws.s3#ListBuckets' }],
          resources: [{ target: 'com.amazonaws.s3#Bucket' }],
          traits: {
            'aws.api#service': {
              sdkId: 'S3',
              arnNamespace: 's3',
              endpointPrefix: 's3',
            },
            'aws.protocols#restXml': {},
          },
        },
        'com.amazonaws.s3#Bucket': {
          type: 'resource',
          read: { target: 'com.amazonaws.s3#HeadBucket' },
        },
        'com.amazonaws.s3#ListBuckets': {
          type: 'operation',
          output: { target: 'com.amazonaws.s3#ListBucketsOutput' },
          errors: [{ target: 'com.amazonaws.s3#AccessDenied' }],
          traits: {
            'smithy.api#http': { method: 'GET', uri: '/', code: 200 },
            'smithy.api#readonly': {},
            'smithy.api#documentation': 'Returns a list of all buckets.',
          },
        },
        'com.amazonaws.s3#HeadBucket': {
          type: 'operation',
          input: { target: 'com.amazonaws.s3#HeadBucketRequest' },
          traits: {
            'smithy.api#http': { method: 'head', uri: '/{Bucket}' },
            'smithy.api#idempotent': {},
          },
        },
        'com.amazonaws.s3#ListBucketsOutput': {
          type: 'structure',
          members: {},
        },
      },
    };

    const parsed = parseSmithyModel(model);
    expect(parsed.serviceShapeId).toBe('com.amazonaws.s3#AmazonS3');
    expect(parsed.serviceId).toBe('S3');
    expect(parsed.sdkId).toBe('S3');
    expect(parsed.arnNamespace).toBe('s3');
    expect(parsed.endpointPrefix).toBe('s3');
    expect(parsed.version).toBe('2006-03-01');
    expect(parsed.protocol).toBe('restXml');
    expect(parsed.operations).toHaveLength(2);

    const headBucket = parsed.operations.find((op) => op.name === 'HeadBucket');
    expect(headBucket).toMatchObject({
      shapeId: 'com.amazonaws.s3#HeadBucket',
      input: 'com.amazonaws.s3#HeadBucketRequest',
      http: { method: 'HEAD', uri: '/{Bucket}' },
      readonly: false,
      idempotent: true,
    });

    const listBuckets = parsed.operations.find((op) => op.name === 'ListBuckets');
    expect(listBuckets).toMatchObject({
      shapeId: 'com.amazonaws.s3#ListBuckets',
      output: 'com.amazonaws.s3#ListBucketsOutput',
      errors: ['com.amazonaws.s3#AccessDenied'],
      http: { method: 'GET', uri: '/', code: 200 },
      readonly: true,
      idempotent: false,
    });
    expect(parsed.shapes['com.amazonaws.s3#ListBucketsOutput']).toBeDefined();
  });

  it('throws on missing service shape or unsupported protocol', () => {
    expect(() => parseSmithyModel({ smithy: '2.0', shapes: {} })).toThrow(/no service shape/);
    expect(() =>
      parseSmithyModel({
        smithy: '2.0',
        shapes: {
          'com.example#Foo': { type: 'service', traits: {} },
        },
      }),
    ).toThrow(/Unsupported or missing AWS wire protocol/);
  });
});
