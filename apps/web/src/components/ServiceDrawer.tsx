import { ChevronDown, ChevronRight, Pin } from 'lucide-react';
import { useState } from 'react';
import {
  emulationModeClass,
  filterServices,
  groupServicesByCategory,
  type ServiceCatalogEntry,
} from '../state.js';

interface ServiceDrawerProps {
  open: boolean;
  services: ServiceCatalogEntry[];
  pinnedIds: string[];
  activeServiceId: string;
  onSelectService: (id: string) => void;
  onTogglePin: (id: string) => void;
  onClose: () => void;
}

export function ServiceDrawer({
  open,
  services,
  pinnedIds,
  activeServiceId,
  onSelectService,
  onTogglePin,
  onClose,
}: ServiceDrawerProps) {
  const [filter, setFilter] = useState('');
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});

  if (!open) {
    return null;
  }

  const filtered = filterServices(services, filter);
  const pinnedServices = pinnedIds
    .map((id) => filtered.find((s) => s.id === id))
    .filter((s): s is ServiceCatalogEntry => Boolean(s));
  const grouped = groupServicesByCategory(filtered);

  const toggleCategory = (category: string) => {
    setCollapsedCategories((prev) => ({ ...prev, [category]: !prev[category] }));
  };

  return (
    <>
      <div className="ec-drawer-backdrop is-open" onClick={onClose} aria-hidden="true" />
      <aside className="ec-drawer is-open" aria-label="Service catalog">
        <div className="ec-drawer-header">
          <span className="ec-drawer-title">Services ({services.length})</span>
          <button type="button" className="ec-drawer-hide" onClick={onClose}>
            Hide
          </button>
        </div>

        <div className="ec-drawer-search">
          <input
            type="search"
            className="ec-input"
            placeholder="Filter services…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter service catalog"
          />
        </div>

        <div className="ec-drawer-scroll">
          {pinnedServices.length > 0 && (
            <div>
              <div className="ec-cat-header" aria-hidden="true">
                <span>Pinned</span>
                <span>{pinnedServices.length}</span>
              </div>
              {pinnedServices.map((service) => (
                <div
                  key={`pin-${service.id}`}
                  className={`ec-svc-row${activeServiceId === service.id ? ' is-active' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectService(service.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectService(service.id);
                    }
                  }}
                >
                  <span
                    className={`ec-tier-dot ${emulationModeClass(service.emulationMode)}`}
                    title={service.emulationMode}
                  />
                  <span className="ec-svc-name">{service.displayName}</span>
                  <button
                    type="button"
                    className="ec-pin-btn is-pinned"
                    aria-label={`Unpin ${service.displayName}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTogglePin(service.id);
                    }}
                  >
                    <Pin size={12} strokeWidth={1.75} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {grouped.map(({ category, items }) => {
            const isCollapsed = Boolean(collapsedCategories[category]);
            return (
              <div key={category}>
                <button
                  type="button"
                  className="ec-cat-header"
                  onClick={() => toggleCategory(category)}
                  aria-expanded={!isCollapsed}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {isCollapsed ? (
                      <ChevronRight size={13} strokeWidth={1.75} />
                    ) : (
                      <ChevronDown size={13} strokeWidth={1.75} />
                    )}
                    {category}
                  </span>
                  <span>{items.length}</span>
                </button>
                {!isCollapsed &&
                  items.map((service) => {
                    const isPinned = pinnedIds.includes(service.id);
                    return (
                      <div
                        key={service.id}
                        className={`ec-svc-row${activeServiceId === service.id ? ' is-active' : ''}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectService(service.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectService(service.id);
                          }
                        }}
                      >
                        <span
                          className={`ec-tier-dot ${emulationModeClass(service.emulationMode)}`}
                          title={service.emulationMode}
                        />
                        <span className="ec-svc-name">{service.displayName}</span>
                        <button
                          type="button"
                          className={`ec-pin-btn${isPinned ? ' is-pinned' : ''}`}
                          aria-label={
                            isPinned ? `Unpin ${service.displayName}` : `Pin ${service.displayName}`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            onTogglePin(service.id);
                          }}
                        >
                          <Pin size={12} strokeWidth={1.75} />
                        </button>
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>
      </aside>
    </>
  );
}
