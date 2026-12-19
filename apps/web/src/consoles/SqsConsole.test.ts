import { describe, expect, it, vi } from 'vitest';
import {
  SQS_SERVICE_MODEL,
  formatQueueNameFromUrl,
  invokeSqs,
  parseSeedMessagesJson,
} from './SqsConsole.js';

describe('SQS console helpers', () => {
  it('extracts queue name from SQS queue URLs', () => {
    expect(
      formatQueueNameFromUrl('https://127.0.0.1:4566/000000000000/orders-queue'),
    ).toBe('orders-queue');
    expect(
      formatQueueNameFromUrl('https://127.0.0.1:4566/000000000000/orders-queue/'),
    ).toBe('orders-queue');
    expect(formatQueueNameFromUrl('simple-queue')).toBe('simple-queue');
  });

  it('parses JSON seed files for arrays, objects, and strings', () => {
    expect(parseSeedMessagesJson('["a", {"b": 1}]')).toEqual(['a', '{"b":1}']);
    expect(parseSeedMessagesJson('{"event":"order.created"}')).toEqual([
      '{"event":"order.created"}',
    ]);
    expect(parseSeedMessagesJson('"hello"')).toEqual(['hello']);
    expect(() => parseSeedMessagesJson('123')).toThrow(/Seed JSON/);
    expect(() => parseSeedMessagesJson('{bad-json')).toThrow();
  });

  it('posts SQS operations to /api/proxy/invoke and returns output', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 200,
        output: { QueueUrls: ['https://127.0.0.1:4566/000000000000/test-q'] },
      }),
    } as Response);

    const out = await invokeSqs<{ QueueUrls?: string[] }>(
      4566,
      'us-east-1',
      'ListQueues',
      {},
      fetchMock,
    );

    expect(out.QueueUrls).toEqual(['https://127.0.0.1:4566/000000000000/test-q']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/proxy/invoke');
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      port: 4566,
      region: 'us-east-1',
      service: SQS_SERVICE_MODEL,
      operationName: 'ListQueues',
      input: {},
    });
  });

  it('throws on proxy HTTP errors and SQS operation errors', async () => {
    const httpErrFetch = vi.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => ({ message: 'Emulator unreachable' }),
    } as Response);

    await expect(
      invokeSqs(4566, 'us-east-1', 'ListQueues', {}, httpErrFetch),
    ).rejects.toThrow('Emulator unreachable');

    const sqsErrFetch = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        error: { code: 'QueueDoesNotExist', message: 'Queue not found' },
      }),
    } as Response);

    await expect(
      invokeSqs(4566, 'us-east-1', 'PurgeQueue', { QueueUrl: 'missing' }, sqsErrFetch),
    ).rejects.toThrow('Queue not found');
  });
});
