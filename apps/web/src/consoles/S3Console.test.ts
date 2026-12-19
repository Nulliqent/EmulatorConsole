import { describe, expect, it } from 'vitest';
import {
  buildS3Path,
  encodeS3Key,
  formatBytes,
  isTextContentType,
  parseListBucketsXml,
  parseListObjectsV2Xml,
  parseS3ErrorXml,
} from './S3Console.js';

describe('S3Console helpers', () => {
  it('parses ListBuckets XML response', () => {
    const xml = `
      <ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
        <Buckets>
          <Bucket>
            <Name>alpha-bucket</Name>
            <CreationDate>2026-01-01T00:00:00.000Z</CreationDate>
          </Bucket>
          <Bucket>
            <Name>beta&amp;logs</Name>
            <CreationDate>2026-01-02T12:30:00.000Z</CreationDate>
          </Bucket>
        </Buckets>
      </ListAllMyBucketsResult>
    `;
    expect(parseListBucketsXml(xml)).toEqual([
      { name: 'alpha-bucket', creationDate: '2026-01-01T00:00:00.000Z' },
      { name: 'beta&logs', creationDate: '2026-01-02T12:30:00.000Z' },
    ]);
  });

  it('parses ListObjectsV2 XML with prefixes and objects', () => {
    const xml = `
      <ListBucketResult>
        <IsTruncated>false</IsTruncated>
        <CommonPrefixes>
          <Prefix>logs/</Prefix>
        </CommonPrefixes>
        <Contents>
          <Key>hello world.json</Key>
          <LastModified>2026-02-01T10:00:00.000Z</LastModified>
          <ETag>"abc123"</ETag>
          <Size>512</Size>
        </Contents>
      </ListBucketResult>
    `;
    expect(parseListObjectsV2Xml(xml)).toEqual({
      prefixes: ['logs/'],
      objects: [
        {
          key: 'hello world.json',
          lastModified: '2026-02-01T10:00:00.000Z',
          etag: 'abc123',
          size: 512,
        },
      ],
      isTruncated: false,
    });
  });

  it('parses S3 error XML', () => {
    const xml = `<Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message></Error>`;
    expect(parseS3ErrorXml(xml)).toEqual({
      code: 'NoSuchBucket',
      message: 'The specified bucket does not exist',
    });
  });

  it('encodes S3 paths while preserving slashes', () => {
    expect(encodeS3Key('folder/my file.txt')).toBe('folder/my%20file.txt');
    expect(buildS3Path('my-bucket')).toBe('/my-bucket');
    expect(buildS3Path('my-bucket', 'a/b c.json')).toBe('/my-bucket/a/b%20c.json');
  });

  it('formats byte sizes and detects text content types', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.00 KB');
    expect(formatBytes(1024 * 1024 * 2)).toBe('2.00 MB');
    expect(isTextContentType('application/json')).toBe(true);
    expect(isTextContentType('text/plain; charset=utf-8')).toBe(true);
    expect(isTextContentType('image/png')).toBe(false);
    expect(isTextContentType('application/octet-stream')).toBe(false);
  });
});
