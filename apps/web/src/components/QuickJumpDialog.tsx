import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  emulationModeClass,
  filterServices,
  type ServiceCatalogEntry,
} from '../state.js';

interface QuickJumpDialogProps {
  open: boolean;
  services: ServiceCatalogEntry[];
  onSelect: (id: string) => void;
  onClose: () => void;
}

export function QuickJumpDialog({ open, services, onSelect, onClose }: QuickJumpDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const matches = filterServices(services, query).slice(0, 40);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      setQuery('');
      setSelectedIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleSelect = (id: string) => {
    onSelect(id);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="ec-dialog"
      aria-label="Quick Jump service palette"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="ec-dialog-search">
        <Search size={16} strokeWidth={1.75} />
        <input
          ref={inputRef}
          type="text"
          className="ec-dialog-input"
          placeholder="Search services by name, CLI prefix, or category…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSelectedIndex((prev) => Math.min(prev + 1, Math.max(matches.length - 1, 0)));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSelectedIndex((prev) => Math.max(prev - 1, 0));
            } else if (e.key === 'Enter' && matches[selectedIndex]) {
              e.preventDefault();
              handleSelect(matches[selectedIndex].id);
            }
          }}
        />
      </div>

      <div className="ec-dialog-list" role="listbox">
        {matches.length === 0 ? (
          <div style={{ padding: '14px 16px', fontSize: '0.875rem', color: 'var(--ink-muted)' }}>
            No matching services found.
          </div>
        ) : (
          matches.map((service, index) => (
            <button
              key={service.id}
              type="button"
              role="option"
              aria-selected={index === selectedIndex}
              className={`ec-dialog-item${index === selectedIndex ? ' is-selected' : ''}`}
              onClick={() => handleSelect(service.id)}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <span
                  className={`ec-tier-dot ${emulationModeClass(service.emulationMode)}`}
                  title={service.emulationMode}
                />
                <span>{service.displayName}</span>
              </span>
              <span className="ec-dialog-meta">
                <span>aws {service.cliPrefix}</span>
                <span>·</span>
                <span>{service.category}</span>
              </span>
            </button>
          ))
        )}
      </div>
    </dialog>
  );
}
