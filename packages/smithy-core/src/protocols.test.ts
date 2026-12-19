import { describe, expect, it } from 'vitest';
import type { ParsedOperation, ParsedServiceModel } from './model.js';
import { deserializeOperation, serializeOperation } from './protocols.js';
import { decodeCbor, encodeCbor } from './protocols/cbor.js';
import { parseXml, valueToXml } from './protocols/xml.js';

function makeService(
  protocol: ParsedServiceModel['protocol'],
  serviceShapeId = 'com.amazonaws.test#TestService',
  version = '2024-01-01',
): ParsedServiceModel {
  return {
    serviceShapeId,
    serviceId: 'TestService',
    endpointPrefix: 'test',
    version,
    protocol,
    protocols: [protocol],
    operations: [],
    shapes: {
      'com.amazonaws.test#GetItemInput': {
        type: 'structure',
        members: {
          bucket: { target: 'smithy.api#String', traits: { 'smithy.api#httpLabel': {} } },
          key: { target: 'smithy.api#String', traits: { 'smithy.api#httpLabel': {} } },
          versionId: {
            target: 'smithy.api#String',
            traits: { 'smithy.api#httpQuery': 'versionId' },
          },
          token: {
            target: 'smithy.api#String',
            traits: { 'smithy.api#httpHeader': 'x-custom-token' },
          },
          payload: { target: 'smithy.api#String' },
        },
      },
    },
  };
}

describe('CBOR codec', () => {
  it('round-trips primitives, arrays, maps, and binary values', () => {
    const value = {
      name: 'emulator',
      count: 42,
      negative: -7,
      ratio: 3.5,
      active: true,
      empty: null,
      tags: ['a', 'b'],
      nested: { ok: false },
    };
    const encoded = encodeCbor(value);
    const decoded = decodeCbor(encoded);
    expect(decoded).toEqual(value);
  });

  it('rejects forbidden prototype pollution map keys (M-2)', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      // CBOR map(1) -> text(key) -> uint(1)
      const keyBytes = Buffer.from(key, 'utf8');
      const payload = new Uint8Array([0xa1, 0x60 + keyBytes.length, ...keyBytes, 0x01]);
      expect(() => decodeCbor(payload)).toThrow(`Forbidden CBOR map key: ${key}`);
    }
  });

  it('rejects declared length exceeding remaining buffer bytes (M-2)', () => {
    // Byte string with uint32 length 0x00010000 (65536) but only 4 header bytes
    const truncatedBytes = new Uint8Array([0x5a, 0x00, 0x01, 0x00, 0x00]);
    expect(() => decodeCbor(truncatedBytes)).toThrow(/exceeds remaining buffer size/);

    // Array claiming 100 elements with 0 remaining bytes
    const truncatedArray = new Uint8Array([0x98, 100]);
    expect(() => decodeCbor(truncatedArray)).toThrow(/exceeds remaining buffer size/);
  });

  it('rejects nesting deeper than 64 (M-2)', () => {
    // 66 nested single-element arrays wrapping uint(0)
    const nested = new Uint8Array([...new Array(66).fill(0x81), 0x00]);
    expect(() => decodeCbor(nested)).toThrow(/max depth of 64/);
  });
});

describe('XML helpers', () => {
  it('builds and parses nested XML with repeated siblings', () => {
    const xml = valueToXml('ListBucketsResult', {
      Buckets: {
        Bucket: [{ Name: 'alpha' }, { Name: 'beta & gamma' }],
      },
    });
    const parsed = parseXml(xml);
    expect(parsed).toEqual({
      ListBucketsResult: {
        Buckets: {
          Bucket: [{ Name: 'alpha' }, { Name: 'beta & gamma' }],
        },
      },
    });
  });

  it('rejects invalid XML tag names in valueToXml (M-3)', () => {
    expect(() => valueToXml('foo><bar', 'x')).toThrow('Invalid XML tag name');
    expect(() => valueToXml('1invalid', 'x')).toThrow('Invalid XML tag name');
    expect(() => valueToXml('bad tag', 'x')).toThrow('Invalid XML tag name');
  });

  it('rejects forbidden prototype pollution tags in parseXml (M-4)', () => {
    for (const tag of ['__proto__', 'constructor', 'prototype']) {
      expect(() => parseXml(`<Root><${tag}>bad</${tag}></Root>`)).toThrow(
        `Forbidden XML tag name: ${tag}`,
      );
    }
  });

  it('rejects XML nesting deeper than 64 (M-4)', () => {
    const depth = 66;
    const xml = `${'<a>'.repeat(depth)}x${'</a>'.repeat(depth)}`;
    expect(() => parseXml(xml)).toThrow(/max depth of 64/);
  });
});

describe('7-protocol Smithy serializer and deserializer', () => {
  it('handles restJson1 with HTTP bindings and error normalization', () => {
    const service = makeService('restJson1');
    const op: ParsedOperation = {
      name: 'PutItem',
      shapeId: 'com.amazonaws.test#PutItem',
      input: 'com.amazonaws.test#GetItemInput',
      errors: [],
      http: { method: 'PUT', uri: '/{bucket}/{key+}' },
      readonly: false,
      idempotent: true,
    };

    const req = serializeOperation({
      protocol: 'restJson1',
      service,
      operation: op,
      input: {
        bucket: 'my-bucket',
        key: 'dir/file.txt',
        versionId: 'v1',
        token: 'abc',
        payload: 'hello',
      },
    });

    expect(req.method).toBe('PUT');
    expect(req.path).toBe('/my-bucket/dir/file.txt');
    expect(req.query).toEqual({ versionId: 'v1' });
    expect(req.headers['x-custom-token']).toBe('abc');
    expect(req.headers['content-type']).toBe('application/json');
    expect(req.body).toBe(JSON.stringify({ payload: 'hello' }));

    const ok = deserializeOperation('restJson1', op, {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ etag: '123' }),
    });
    expect(ok).toMatchObject({ ok: true, status: 200, data: { etag: '123' } });

    const err = deserializeOperation('restJson1', op, {
      status: 404,
      headers: { 'x-amzn-errortype': 'NoSuchKey:http://internal' },
      body: JSON.stringify({ message: 'Key missing' }),
    });
    expect(err.ok).toBe(false);
    expect(err.error).toMatchObject({ code: 'NoSuchKey', message: 'Key missing' });
  });

  it('handles awsJson1_0 and awsJson1_1', () => {
    for (const protocol of ['awsJson1_0', 'awsJson1_1'] as const) {
      const expectedType =
        protocol === 'awsJson1_0' ? 'application/x-amz-json-1.0' : 'application/x-amz-json-1.1';
      const service = makeService(protocol, 'com.amazonaws.dynamodb#DynamoDB_20120810');
      const op: ParsedOperation = {
        name: 'ListTables',
        shapeId: 'com.amazonaws.dynamodb#ListTables',
        errors: [],
        readonly: true,
        idempotent: true,
      };

      const req = serializeOperation({
        protocol,
        service,
        operation: op,
        input: { Limit: 10 },
      });

      expect(req.method).toBe('POST');
      expect(req.path).toBe('/');
      expect(req.headers['content-type']).toBe(expectedType);
      expect(req.headers['x-amz-target']).toBe('DynamoDB_20120810.ListTables');
      expect(req.body).toBe('{"Limit":10}');

      const err = deserializeOperation(protocol, op, {
        status: 400,
        headers: {},
        body: JSON.stringify({
          __type: 'com.amazonaws.dynamodb#ResourceNotFoundException',
          message: 'Table not found',
        }),
      });
      expect(err.ok).toBe(false);
      expect(err.error).toMatchObject({
        code: 'ResourceNotFoundException',
        message: 'Table not found',
      });
    }
  });

  it('handles restXml success and error responses', () => {
    const service = makeService('restXml', 'com.amazonaws.s3#AmazonS3');
    const op: ParsedOperation = {
      name: 'ListBuckets',
      shapeId: 'com.amazonaws.s3#ListBuckets',
      errors: [],
      http: { method: 'GET', uri: '/' },
      readonly: true,
      idempotent: true,
    };

    const req = serializeOperation({ protocol: 'restXml', service, operation: op });
    expect(req.method).toBe('GET');
    expect(req.path).toBe('/');

    const ok = deserializeOperation('restXml', op, {
      status: 200,
      headers: { 'content-type': 'application/xml' },
      body: '<ListAllMyBucketsResult><Buckets><Bucket><Name>demo</Name></Bucket></Buckets></ListAllMyBucketsResult>',
    });
    expect(ok.ok).toBe(true);
    expect(ok.data).toEqual({ Buckets: { Bucket: { Name: 'demo' } } });

    const err = deserializeOperation('restXml', op, {
      status: 404,
      headers: { 'content-type': 'application/xml' },
      body: '<Error><Code>NoSuchBucket</Code><Message>Bucket does not exist</Message></Error>',
    });
    expect(err.ok).toBe(false);
    expect(err.error).toMatchObject({
      code: 'NoSuchBucket',
      message: 'Bucket does not exist',
    });

    const plainErr = deserializeOperation('restXml', op, {
      status: 502,
      headers: { 'content-type': 'text/plain' },
      body: '502 Bad Gateway',
    });
    expect(plainErr.ok).toBe(false);
    expect(plainErr.error?.message).toBe('502 Bad Gateway');
    expect(plainErr.error?.raw).toBe('502 Bad Gateway');
  });

  it('handles awsQuery form serialization and XML unwrapping', () => {
    const service = makeService('awsQuery', 'com.amazonaws.sts#AWSSecurityTokenServiceV20110615', '2011-06-15');
    const op: ParsedOperation = {
      name: 'GetCallerIdentity',
      shapeId: 'com.amazonaws.sts#GetCallerIdentity',
      errors: [],
      readonly: true,
      idempotent: true,
    };

    const req = serializeOperation({
      protocol: 'awsQuery',
      service,
      operation: op,
      input: { Tags: ['a', 'b'] },
    });
    expect(req.method).toBe('POST');
    expect(req.headers['content-type']).toBe('application/x-www-form-urlencoded; charset=utf-8');
    expect(String(req.body)).toContain('Action=GetCallerIdentity');
    expect(String(req.body)).toContain('Version=2011-06-15');
    expect(String(req.body)).toContain('Tags.member.1=a');

    const ok = deserializeOperation('awsQuery', op, {
      status: 200,
      headers: { 'content-type': 'text/xml' },
      body: '<GetCallerIdentityResponse><GetCallerIdentityResult><Account>000000000000</Account></GetCallerIdentityResult></GetCallerIdentityResponse>',
    });
    expect(ok.ok).toBe(true);
    expect(ok.data).toEqual({ Account: '000000000000' });
  });

  it('handles ec2Query form serialization and error parsing', () => {
    const service = makeService('ec2Query', 'com.amazonaws.ec2#AmazonEC2', '2016-11-15');
    const op: ParsedOperation = {
      name: 'DescribeInstances',
      shapeId: 'com.amazonaws.ec2#DescribeInstances',
      errors: [],
      readonly: true,
      idempotent: true,
    };

    const req = serializeOperation({
      protocol: 'ec2Query',
      service,
      operation: op,
      input: { instanceIds: ['i-123'] },
    });
    expect(String(req.body)).toContain('Action=DescribeInstances');
    expect(String(req.body)).toContain('InstanceIds.1=i-123');

    const err = deserializeOperation('ec2Query', op, {
      status: 400,
      headers: { 'content-type': 'text/xml' },
      body: '<Response><Errors><Error><Code>InvalidInstanceID</Code><Message>Bad ID</Message></Error></Errors></Response>',
    });
    expect(err.ok).toBe(false);
    expect(err.error).toMatchObject({ code: 'InvalidInstanceID', message: 'Bad ID' });
  });

  it('handles rpcv2Cbor serialization and deserialization', () => {
    const service = makeService('rpcv2Cbor', 'com.amazonaws.cloudwatch#GraniteServiceVersion20100801');
    const op: ParsedOperation = {
      name: 'ListMetrics',
      shapeId: 'com.amazonaws.cloudwatch#ListMetrics',
      errors: [],
      readonly: true,
      idempotent: true,
    };

    const req = serializeOperation({
      protocol: 'rpcv2Cbor',
      service,
      operation: op,
      input: { Namespace: 'AWS/EC2' },
    });
    expect(req.method).toBe('POST');
    expect(req.path).toBe('/service/GraniteServiceVersion20100801/operation/ListMetrics');
    expect(req.headers['content-type']).toBe('application/cbor');
    expect(req.headers['smithy-protocol']).toBe('rpc-v2-cbor');
    expect(req.body).toBeInstanceOf(Uint8Array);
    expect(decodeCbor(req.body as Uint8Array)).toEqual({ Namespace: 'AWS/EC2' });

    const ok = deserializeOperation('rpcv2Cbor', op, {
      status: 200,
      headers: { 'content-type': 'application/cbor' },
      body: encodeCbor({ Metrics: [{ MetricName: 'CPUUtilization' }] }),
    });
    expect(ok.ok).toBe(true);
    expect(ok.data).toEqual({ Metrics: [{ MetricName: 'CPUUtilization' }] });
  });
});
