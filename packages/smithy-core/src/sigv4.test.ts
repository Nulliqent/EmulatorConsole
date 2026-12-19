import { describe, expect, it } from 'vitest';
import { formatAmzDate, signRequestSigV4, uriEncode } from './sigv4.js';

describe('SigV4 signer', () => {
  it('formats dates in AWS basic ISO-8601 format', () => {
    const date = new Date('2026-01-15T12:34:56.789Z');
    expect(formatAmzDate(date)).toBe('20260115T123456Z');
  });

  it('RFC 3986 encodes URI components', () => {
    expect(uriEncode('hello world/foo')).toBe('hello%20world%2Ffoo');
    expect(uriEncode('a/b/c', false)).toBe('a/b/c');
    expect(uriEncode('a-b_c.d~e')).toBe('a-b_c.d~e');
  });

  it('signs a request deterministically with SigV4 headers', () => {
    const now = new Date('2026-01-15T12:00:00.000Z');
    const signed = signRequestSigV4({
      method: 'POST',
      url: 'https://127.0.0.1:4566/?b=2&a=1',
      headers: {
        'Content-Type': 'application/x-amz-json-1.0',
        'X-Amz-Target': 'DynamoDB_20120810.ListTables',
      },
      body: '{}',
      service: 'dynamodb',
      region: 'us-east-1',
      credentials: {
        accessKeyId: 'test',
        secretAccessKey: 'test',
        sessionToken: 'tok-123',
      },
      now,
    });

    expect(signed.amzDate).toBe('20260115T120000Z');
    expect(signed.credentialScope).toBe('20260115/us-east-1/dynamodb/aws4_request');
    expect(signed.headers['x-amz-date']).toBe('20260115T120000Z');
    expect(signed.headers['x-amz-security-token']).toBe('tok-123');
    expect(signed.headers['x-amz-content-sha256']).toBe(
      '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
    );
    expect(signed.canonicalRequest).toContain('a=1&b=2');
    expect(signed.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=test\/20260115\/us-east-1\/dynamodb\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token;x-amz-target, Signature=[a-f0-9]{64}$/,
    );
  });

  it('produces identical signatures for identical inputs', () => {
    const now = new Date('2026-01-15T12:00:00.000Z');
    const input = {
      method: 'GET',
      url: 'https://127.0.0.1:4566/my-bucket',
      service: 's3',
      region: 'us-east-1',
      credentials: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'SECRETEXAMPLE' },
      now,
    };
    const first = signRequestSigV4(input);
    const second = signRequestSigV4(input);
    expect(first.signature).toBe(second.signature);
  });
});
