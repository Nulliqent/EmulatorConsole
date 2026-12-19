import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { APP_TITLE, CliDrawer, VIEW_LABELS } from './App.js';

describe('@emulator-console/web', () => {
  it('exports application title', () => {
    expect(APP_TITLE).toBe('EmulatorConsole');
  });

  it('renders active targetPort in CliDrawer bar and command and updates when targetPort changes', () => {
    const initial = renderToStaticMarkup(
      createElement(CliDrawer, { workspaceMode: 'split', cliPrefix: 's3', targetPort: 9297 }),
    );
    expect(initial).toContain('AWS CLI · https://127.0.0.1:9297');
    expect(initial).toContain('$ aws s3 --endpoint-url https://127.0.0.1:9297');
    expect(initial).toContain('Split');

    const updated = renderToStaticMarkup(
      createElement(CliDrawer, { workspaceMode: 'cli', cliPrefix: 'dynamodb', targetPort: 9298 }),
    );
    expect(updated).toContain('AWS CLI · https://127.0.0.1:9298');
    expect(updated).toContain('$ aws dynamodb --endpoint-url https://127.0.0.1:9298');
    expect(updated).not.toContain('9297');
    expect(updated).toContain('Full');
  });

  it('does not contain stale slot placeholder descriptions in VIEW_LABELS', () => {
    for (const label of Object.values(VIEW_LABELS)) {
      expect(label.detail).not.toMatch(/slot\s*\(#\d+\)/i);
    }
  });
});
