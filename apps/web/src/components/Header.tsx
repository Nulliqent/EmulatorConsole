import { Menu, Moon, Search, Sun } from 'lucide-react';
import type { ThemeMode, WorkspaceMode } from '../state.js';

interface HeaderProps {
  theme: ThemeMode;
  workspaceMode: WorkspaceMode;
  serviceCount: number;
  onToggleTheme: () => void;
  onChangeMode: (mode: WorkspaceMode) => void;
  onOpenQuickJump: () => void;
  onToggleDrawer: () => void;
}

export function Header({
  theme,
  workspaceMode,
  serviceCount,
  onToggleTheme,
  onChangeMode,
  onOpenQuickJump,
  onToggleDrawer,
}: HeaderProps) {
  return (
    <header className="ec-header">
      <div className="ec-header-left">
        <button
          type="button"
          className="ec-menu-btn"
          aria-label="Toggle service catalog"
          onClick={onToggleDrawer}
        >
          <Menu size={16} strokeWidth={1.75} />
        </button>
        <div className="ec-brand">
          <span className="ec-brand-mark" aria-hidden="true" />
          <span className="ec-brand-text">EmulatorConsole</span>
        </div>
        <button
          type="button"
          className="ec-quick-jump-trigger"
          onClick={onOpenQuickJump}
          aria-label="Open Quick Jump service palette"
        >
          <Search size={14} strokeWidth={1.75} />
          <span>Jump to {serviceCount} services…</span>
          <span className="ec-kbd">⌘K</span>
        </button>
      </div>

      <div className="ec-header-right">
        <div className="ec-mode-toggle" role="group" aria-label="Workspace mode">
          {(['ui', 'split', 'cli'] as WorkspaceMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`ec-mode-btn${workspaceMode === mode ? ' is-active' : ''}`}
              onClick={() => onChangeMode(mode)}
            >
              {mode === 'ui' ? 'UI' : mode === 'split' ? 'Split' : 'CLI'}
            </button>
          ))}
        </div>

        <div className="ec-target-pill" title="Active local emulator endpoint">
          <span className="ec-led" aria-hidden="true" />
          <span>127.0.0.1:9297 · us-east-1</span>
        </div>

        <button
          type="button"
          className="ec-icon-btn"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? (
            <Sun size={15} strokeWidth={1.75} />
          ) : (
            <Moon size={15} strokeWidth={1.75} />
          )}
        </button>
      </div>
    </header>
  );
}
