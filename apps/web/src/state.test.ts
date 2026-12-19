import { describe, expect, it } from 'vitest';
import {
  FALLBACK_SERVICES,
  STORAGE_KEYS,
  emulationModeClass,
  filterServices,
  getEmulationDetails,
  groupServicesByCategory,
  loadStringList,
  loadTheme,
  saveStringList,
  saveTheme,
} from './state.js';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('shell state helpers', () => {
  it('persists and restores theme mode', () => {
    const storage = createMemoryStorage();
    expect(loadTheme(storage)).toBe('dark');
    saveTheme('light', storage);
    expect(loadTheme(storage)).toBe('light');
  });

  it('persists and restores string lists with fallback', () => {
    const storage = createMemoryStorage();
    expect(loadStringList(STORAGE_KEYS.pinned, ['s3'], storage)).toEqual(['s3']);
    saveStringList(STORAGE_KEYS.pinned, ['s3', 'sqs'], storage);
    expect(loadStringList(STORAGE_KEYS.pinned, ['s3'], storage)).toEqual(['s3', 'sqs']);
    storage.setItem(STORAGE_KEYS.pinned, '{not-json');
    expect(loadStringList(STORAGE_KEYS.pinned, ['s3'], storage)).toEqual(['s3']);
  });

  it('filters services by name, cli prefix, or category', () => {
    expect(filterServices(FALLBACK_SERVICES, '')).toHaveLength(FALLBACK_SERVICES.length);
    expect(filterServices(FALLBACK_SERVICES, 'bedrock-runtime').map((s) => s.id)).toEqual([
      'bedrock-runtime',
    ]);
    expect(filterServices(FALLBACK_SERVICES, 'storage').map((s) => s.id)).toEqual(['s3']);
  });

  it('groups services alphabetically by category', () => {
    const grouped = groupServicesByCategory(FALLBACK_SERVICES);
    expect(grouped.length).toBeGreaterThan(3);
    const categories = grouped.map((g) => g.category);
    expect(categories).toEqual([...categories].sort((a, b) => a.localeCompare(b)));
  });

  it('maps emulation modes to badge classes and default details', () => {
    expect(emulationModeClass('Interactive')).toBe('is-interactive');
    expect(emulationModeClass('Control Plane')).toBe('is-control-plane');
    expect(emulationModeClass('Response Emulation')).toBe('is-response-emulation');

    const details = getEmulationDetails({
      ...FALLBACK_SERVICES[0],
      notes: undefined,
      limitations: undefined,
    });
    expect(details.notes.length).toBeGreaterThan(0);
    expect(details.limitations.length).toBeGreaterThan(0);
  });
});
