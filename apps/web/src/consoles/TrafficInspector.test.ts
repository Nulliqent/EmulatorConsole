import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TAP_PORT,
  buildDebugEnvSnippet,
  filterTrafficEntries,
  formatBodyPreview,
  formatHeadersForDisplay,
  getStatusTone,
  type TrafficEntry,
} from './TrafficInspector.js';

const sampleEntries: TrafficEntry[] = [
  {
    id: 1,
    timestamp: '2026-12-19T00:00:00.000Z',
    method: 'POST',
    path: '/',
    status: 200,
    durationMs: 14,
    requestHeaders: { 'content-type': 'application/json' },
    responseHeaders: { 'content-type': 'application/json' },
    requestBody: '{}',
    responseBody: '{"TableNames":[]}',
  },
  {
    id: 2,
    timestamp: '2026-12-19T00:00:01.000Z',
    method: 'GET',
    path: '/missing-bucket',
    status: 404,
    durationMs: 8,
    requestHeaders: {},
    responseHeaders: {},
    requestBody: '',
    responseBody: 'NotFound',
  },
  {
    id: 3,
    timestamp: '2026-12-19T00:00:02.000Z',
    method: 'POST',
    path: '/',
    status: 501,
    durationMs: 4,
    requestHeaders: {},
    responseHeaders: {},
    requestBody: '',
    responseBody: '{"message":"NotImplemented"}',
  },
];

describe('TrafficInspector helpers', () => {
  it('filters entries by All, Errors Only, and 501 NotImplemented', () => {
    expect(filterTrafficEntries(sampleEntries, 'all').map((e) => e.id)).toEqual([1, 2, 3]);
    expect(filterTrafficEntries(sampleEntries, 'errors').map((e) => e.id)).toEqual([2, 3]);
    expect(filterTrafficEntries(sampleEntries, '501').map((e) => e.id)).toEqual([3]);
  });

  it('defaults Traffic Tap port to 9298 matching docker-compose.yml', () => {
    expect(DEFAULT_TAP_PORT).toBe(9298);
  });

  it('builds shell debug env snippet for the tap endpoint', () => {
    const snippet = buildDebugEnvSnippet(DEFAULT_TAP_PORT, 'us-west-2');
    expect(snippet).toContain('AWS_ENDPOINT_URL="http://127.0.0.1:9298"');
    expect(snippet).toContain('AWS_REGION="us-west-2"');
  });

  it('formats JSON and empty bodies with optional truncation notice', () => {
    expect(formatBodyPreview('')).toBe('(empty body)');
    expect(formatBodyPreview('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(formatBodyPreview('raw', true)).toContain('[truncated]');
  });

  it('sorts headers alphabetically and maps status tones', () => {
    expect(formatHeadersForDisplay({ 'x-b': '2', 'x-a': '1' })).toEqual([
      ['x-a', '1'],
      ['x-b', '2'],
    ]);
    expect(getStatusTone(200)).toBe('ok');
    expect(getStatusTone(302)).toBe('info');
    expect(getStatusTone(404)).toBe('danger');
    expect(getStatusTone(501)).toBe('warn');
  });
});
