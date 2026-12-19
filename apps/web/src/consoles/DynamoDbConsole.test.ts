import { describe, expect, it } from 'vitest';
import {
  DYNAMODB_SERVICE_MODEL,
  DynamoDbConsole,
  extractPrimaryKey,
  formatAttributeValue,
  parseSeedItems,
  summarizeKeySchema,
} from './DynamoDbConsole.js';

describe('DynamoDbConsole', () => {
  it('exports the DynamoDbConsole component', () => {
    expect(typeof DynamoDbConsole).toBe('function');
  });

  it('defines the required DynamoDB operations on the inline service model', () => {
    const names = DYNAMODB_SERVICE_MODEL.operations.map((op) => op.name);
    expect(DYNAMODB_SERVICE_MODEL.protocol).toBe('awsJson1_0');
    expect(names).toEqual(
      expect.arrayContaining([
        'ListTables',
        'CreateTable',
        'DescribeTable',
        'DeleteTable',
        'Scan',
        'Query',
        'PutItem',
        'DeleteItem',
      ]),
    );
  });

  it('extracts primary key attributes from an item using KeySchema', () => {
    const item = {
      pk: { S: 'user#1' },
      sk: { N: '42' },
      name: { S: 'Ada' },
    };
    const key = extractPrimaryKey(item, [
      { AttributeName: 'pk', KeyType: 'HASH' },
      { AttributeName: 'sk', KeyType: 'RANGE' },
    ]);
    expect(key).toEqual({
      pk: { S: 'user#1' },
      sk: { N: '42' },
    });
  });

  it('summarizes key schema elements', () => {
    expect(summarizeKeySchema([])).toBe('—');
    expect(
      summarizeKeySchema([
        { AttributeName: 'id', KeyType: 'HASH' },
        { AttributeName: 'ts', KeyType: 'RANGE' },
      ]),
    ).toBe('id (HASH), ts (RANGE)');
  });

  it('formats common DynamoDB AttributeValue types', () => {
    expect(formatAttributeValue({ S: 'hello' })).toBe('hello');
    expect(formatAttributeValue({ N: '123' })).toBe('123');
    expect(formatAttributeValue({ BOOL: true })).toBe('true');
    expect(formatAttributeValue({ NULL: true })).toBe('null');
    expect(formatAttributeValue({ L: [{ S: 'a' }] })).toBe('{"L":[{"S":"a"}]}');
  });

  it('parses JSON array, single JSON object, and JSONL seed payloads', () => {
    expect(parseSeedItems('[{"id":{"S":"1"}},{"id":{"S":"2"}}]', 'seed.json')).toEqual([
      { id: { S: '1' } },
      { id: { S: '2' } },
    ]);
    expect(parseSeedItems('{"id":{"S":"solo"}}', 'one.json')).toEqual([
      { id: { S: 'solo' } },
    ]);
    expect(parseSeedItems('{"id":{"S":"a"}}\n{"id":{"S":"b"}}\n', 'seed.jsonl')).toEqual([
      { id: { S: 'a' } },
      { id: { S: 'b' } },
    ]);
  });

  it('rejects non-object seed entries', () => {
    expect(() => parseSeedItems('[1, 2]', 'bad.json')).toThrow(
      'Item at index 0 must be a JSON object',
    );
  });
});
