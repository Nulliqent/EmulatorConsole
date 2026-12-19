import { Plus, X } from 'lucide-react';
import { emulationModeClass, type ServiceCatalogEntry } from '../state.js';

interface ServiceTabsProps {
  openTabs: ServiceCatalogEntry[];
  activeServiceId: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onOpenQuickJump: () => void;
}

export function ServiceTabs({
  openTabs,
  activeServiceId,
  onSelectTab,
  onCloseTab,
  onOpenQuickJump,
}: ServiceTabsProps) {
  return (
    <div className="ec-tabs" role="tablist" aria-label="Open service tabs">
      {openTabs.map((service) => {
        const isActive = service.id === activeServiceId;
        return (
          <div
            key={service.id}
            role="tab"
            aria-selected={isActive}
            tabIndex={0}
            className={`ec-tab${isActive ? ' is-active' : ''}`}
            onClick={() => onSelectTab(service.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectTab(service.id);
              }
            }}
          >
            <span
              className={`ec-tier-dot ${emulationModeClass(service.emulationMode)}`}
              title={service.emulationMode}
            />
            <span>{service.displayName}</span>
            <button
              type="button"
              className="ec-tab-close"
              aria-label={`Close ${service.displayName} tab`}
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(service.id);
              }}
            >
              <X size={12} strokeWidth={1.75} />
            </button>
          </div>
        );
      })}
      <button type="button" className="ec-tab-add" onClick={onOpenQuickJump}>
        <Plus size={13} strokeWidth={1.75} />
        <span>Open Service (⌘K)</span>
      </button>
    </div>
  );
}
