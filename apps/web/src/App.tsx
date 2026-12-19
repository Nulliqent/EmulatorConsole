import { Info } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ActivityBar } from './components/ActivityBar.js';
import { Header } from './components/Header.js';
import { QuickJumpDialog } from './components/QuickJumpDialog.js';
import { ServiceDrawer } from './components/ServiceDrawer.js';
import { ServiceInfoDrawer } from './components/ServiceInfoDrawer.js';
import { ServiceTabs } from './components/ServiceTabs.js';
import {
  DEFAULT_OPEN_TAB_IDS,
  DEFAULT_PINNED_IDS,
  FALLBACK_SERVICES,
  STORAGE_KEYS,
  emulationModeClass,
  loadActiveServiceId,
  loadStringList,
  loadTheme,
  saveActiveServiceId,
  saveStringList,
  saveTheme,
  type ServiceCatalogEntry,
  type ServiceCatalogResponse,
  type ThemeMode,
  type WorkbenchView,
  type WorkspaceMode,
} from './state.js';

export const APP_TITLE = 'EmulatorConsole';

const VIEW_LABELS: Record<Exclude<WorkbenchView, 'services'>, { title: string; detail: string }> = {
  explorer: {
    title: 'Smithy API Explorer',
    detail: 'Universal SigV4-signed operation explorer slot (#9).',
  },
  traffic: {
    title: 'Live Traffic Inspector',
    detail: 'Application debug proxy and error diagnosis stream slot (#14).',
  },
  cli: {
    title: 'AWS CLI Console',
    detail: 'Pre-wired local AWS CLI workspace slot (#15).',
  },
  docker: {
    title: 'Emulator & Docker Manager',
    detail: 'Multi-port local emulator instance and certificate manager slot (#15).',
  },
};

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme());
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('ui');
  const [activeView, setActiveView] = useState<WorkbenchView>('services');
  const [drawerOpen, setDrawerOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);

  const [services, setServices] = useState<ServiceCatalogEntry[]>(FALLBACK_SERVICES);
  const [pinnedIds, setPinnedIds] = useState<string[]>(() =>
    loadStringList(STORAGE_KEYS.pinned, DEFAULT_PINNED_IDS),
  );
  const [openTabIds, setOpenTabIds] = useState<string[]>(() =>
    loadStringList(STORAGE_KEYS.openTabs, DEFAULT_OPEN_TAB_IDS),
  );
  const [activeServiceId, setActiveServiceId] = useState<string>(() =>
    loadActiveServiceId(DEFAULT_OPEN_TAB_IDS[0]),
  );
  const [infoOpenMap, setInfoOpenMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    saveStringList(STORAGE_KEYS.pinned, pinnedIds);
  }, [pinnedIds]);

  useEffect(() => {
    saveStringList(STORAGE_KEYS.openTabs, openTabIds);
  }, [openTabIds]);

  useEffect(() => {
    saveActiveServiceId(activeServiceId);
  }, [activeServiceId]);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/catalog', { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<ServiceCatalogResponse>) : null))
      .then((data) => {
        if (data?.services?.length) {
          setServices(data.services);
        }
      })
      .catch(() => {
        // Keep built-in fallback catalog when server is offline
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickJumpOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const serviceById = useMemo(
    () => new Map(services.map((s) => [s.id, s])),
    [services],
  );

  const openTabs = useMemo(
    () =>
      openTabIds
        .map((id) => serviceById.get(id))
        .filter((s): s is ServiceCatalogEntry => Boolean(s)),
    [openTabIds, serviceById],
  );

  const activeService =
    serviceById.get(activeServiceId) ?? openTabs[0] ?? services[0];

  const isInfoOpen = activeService
    ? infoOpenMap[activeService.id] ?? activeService.emulationMode === 'Response Emulation'
    : false;

  const openService = (id: string) => {
    setActiveView('services');
    setActiveServiceId(id);
    setOpenTabIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setDrawerOpen(false);
    }
  };

  const closeTab = (id: string) => {
    setOpenTabIds((prev) => {
      const next = prev.filter((tabId) => tabId !== id);
      if (activeServiceId === id && next.length > 0) {
        setActiveServiceId(next[next.length - 1]);
      }
      return next;
    });
  };

  const togglePin = (id: string) => {
    setPinnedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSelectView = (view: WorkbenchView) => {
    if (view === 'services' && activeView === 'services') {
      setDrawerOpen((prev) => !prev);
      return;
    }
    setActiveView(view);
    if (view === 'cli') {
      setWorkspaceMode('cli');
    } else if (workspaceMode === 'cli') {
      setWorkspaceMode('ui');
    }
  };

  const showMainContent = workspaceMode !== 'cli';
  const showCliDrawer = workspaceMode === 'split' || workspaceMode === 'cli';

  return (
    <div className="ec-shell">
      <Header
        theme={theme}
        workspaceMode={workspaceMode}
        serviceCount={services.length}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        onChangeMode={(mode) => {
          setWorkspaceMode(mode);
          if (mode === 'cli') setActiveView('cli');
          else if (activeView === 'cli') setActiveView('services');
        }}
        onOpenQuickJump={() => setQuickJumpOpen(true)}
        onToggleDrawer={() => setDrawerOpen((prev) => !prev)}
      />

      <div className="ec-body">
        <ActivityBar
          activeView={activeView}
          drawerOpen={drawerOpen}
          onSelectView={handleSelectView}
        />

        <ServiceDrawer
          open={drawerOpen}
          services={services}
          pinnedIds={pinnedIds}
          activeServiceId={activeService?.id ?? ''}
          onSelectService={openService}
          onTogglePin={togglePin}
          onClose={() => setDrawerOpen(false)}
        />

        <div className="ec-workspace">
          {showMainContent && activeView === 'services' && (
            <>
              <ServiceTabs
                openTabs={openTabs}
                activeServiceId={activeService?.id ?? ''}
                onSelectTab={(id) => setActiveServiceId(id)}
                onCloseTab={closeTab}
                onOpenQuickJump={() => setQuickJumpOpen(true)}
              />

              <main className="ec-content">
                {activeService ? (
                  <>
                    <div className="ec-service-header">
                      <div className="ec-service-title-row">
                        <h1 className="ec-service-title">{activeService.displayName}</h1>
                        <span
                          className={`ec-badge ${emulationModeClass(activeService.emulationMode)}`}
                        >
                          {activeService.emulationMode}
                        </span>
                      </div>

                      <button
                        type="button"
                        className="ec-info-toggle"
                        aria-expanded={isInfoOpen}
                        onClick={() =>
                          setInfoOpenMap((prev) => ({
                            ...prev,
                            [activeService.id]: !isInfoOpen,
                          }))
                        }
                      >
                        <Info size={14} strokeWidth={1.75} />
                        <span>Service Info</span>
                      </button>
                    </div>

                    <ServiceInfoDrawer service={activeService} open={isInfoOpen} />

                    <section className="ec-slot" aria-label="Service workbench slot">
                      <h2 className="ec-slot-heading">
                        {activeService.serviceId} Console Workspace
                      </h2>
                      <p className="ec-slot-text">
                        Interactive console views for S3, DynamoDB, SQS, Secrets Manager, SSM,
                        IAM/STS, and the universal Smithy API Explorer plug into this slot.
                      </p>
                    </section>
                  </>
                ) : (
                  <section className="ec-slot">
                    <h2 className="ec-slot-heading">No service selected</h2>
                    <p className="ec-slot-text">Press ⌘K or pick a service from the catalog.</p>
                  </section>
                )}
              </main>
            </>
          )}

          {showMainContent && activeView !== 'services' && activeView !== 'cli' && (
            <main className="ec-content">
              <div className="ec-service-header">
                <h1 className="ec-service-title">{VIEW_LABELS[activeView].title}</h1>
              </div>
              <section className="ec-slot">
                <p className="ec-slot-text">{VIEW_LABELS[activeView].detail}</p>
              </section>
            </main>
          )}

          {showCliDrawer && (
            <section
              className={`ec-cli-drawer${workspaceMode === 'cli' ? ' is-full' : ''}`}
              aria-label="AWS CLI Console"
            >
              <div className="ec-cli-bar">
                <span>AWS CLI · https://127.0.0.1:9297</span>
                <span>{workspaceMode === 'cli' ? 'Full' : 'Split'}</span>
              </div>
              <div className="ec-cli-body">
                $ aws {activeService?.cliPrefix ?? 's3'} --endpoint-url https://127.0.0.1:9297
              </div>
            </section>
          )}
        </div>
      </div>

      <QuickJumpDialog
        open={quickJumpOpen}
        services={services}
        onSelect={openService}
        onClose={() => setQuickJumpOpen(false)}
      />
    </div>
  );
}
