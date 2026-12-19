import { describe, expect, it } from 'vitest';
import { APP_TITLE } from './App.js';

describe('@emulator-console/web', () => {
  it('exports application title', () => {
    expect(APP_TITLE).toBe('EmulatorConsole');
  });
});
