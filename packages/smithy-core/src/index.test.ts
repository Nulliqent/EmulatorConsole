import { describe, expect, it } from 'vitest';
import { SMITHY_CORE_VERSION, SUPPORTED_PROTOCOLS } from './index.js';

describe('@emulator-console/smithy-core', () => {
  it('exports package version', () => {
    expect(SMITHY_CORE_VERSION).toBe('0.1.0');
  });

  it('lists all 7 AWS wire protocols', () => {
    expect(SUPPORTED_PROTOCOLS).toHaveLength(7);
    expect(SUPPORTED_PROTOCOLS).toContain('restJson1');
    expect(SUPPORTED_PROTOCOLS).toContain('rpcv2Cbor');
  });
});
