import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Play, RefreshCw, Square, Trash2 } from 'lucide-react';
import './traffic-inspector.css';

export type TrafficFilter = 'all' | 'errors' | '501';
export type DetailTab = 'response' | 'request' | 'headers';

export interface TrafficEntry {
  id: number;
  timestamp: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  requestBody: string;
  responseBody: string;
  requestBodyTruncated?: boolean;
  responseBodyTruncated?: boolean;
  serviceHint?: string;
  operationHint?: string;
  error?: string;
}

export interface TrafficTapStatus {
  running: boolean;
  tapPort: number;
  targetPort: number | null;
  targetProtocol: 'http' | 'https';
  count: number;
  maxEntries: number;
  listenUrl: string;
}

export interface TrafficInspectorProps {
  port: number;
  region: string;
  onReplay?: (entry: TrafficEntry) => void;
}

export const DEFAULT_TAP_PORT = 9299;

export function filterTrafficEntries(
  entries: TrafficEntry[],
  filter: TrafficFilter,
): TrafficEntry[] {
  if (filter === 'errors') {
    return entries.filter((entry) => entry.status >= 400 || Boolean(entry.error));
  }
  if (filter === '501') {
    return entries.filter((entry) => entry.status === 501);
  }
  return entries;
}

export function buildDebugEnvSnippet(tapPort: number, region: string): string {
  return [
    `export AWS_ENDPOINT_URL="http://127.0.0.1:${tapPort}"`,
    `export AWS_DEFAULT_REGION="${region}"`,
    `export AWS_REGION="${region}"`,
    `export AWS_ACCESS_KEY_ID="test"`,
    `export AWS_SECRET_ACCESS_KEY="test"`,
  ].join('\n');
}

export function formatBodyPreview(body: string, truncated?: boolean): string {
  if (!body) return '(empty body)';
  let formatted = body;
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      formatted = JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      formatted = body;
    }
  }
  return truncated ? `${formatted}\n\n... [truncated]` : formatted;
}

export function formatHeadersForDisplay(
  headers: Record<string, string>,
): Array<[string, string]> {
  return Object.entries(headers).sort(([a], [b]) => a.localeCompare(b));
}

export function getStatusTone(status: number): 'ok' | 'warn' | 'danger' | 'info' {
  if (status === 501) return 'warn';
  if (status >= 400) return 'danger';
  if (status >= 300) return 'info';
  return 'ok';
}

export function TrafficInspector({ port, region, onReplay }: TrafficInspectorProps) {
  const [status, setStatus] = useState<TrafficTapStatus>({
    running: false,
    tapPort: DEFAULT_TAP_PORT,
    targetPort: port,
    targetProtocol: 'https',
    count: 0,
    maxEntries: 500,
    listenUrl: `http://127.0.0.1:${DEFAULT_TAP_PORT}`,
  });
  const [entries, setEntries] = useState<TrafficEntry[]>([]);
  const [filter, setFilter] = useState<TrafficFilter>('all');
  const [activeTab, setActiveTab] = useState<DetailTab>('response');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  const fetchSnapshot = useCallback(async () => {
    try {
      const [statusRes, entriesRes] = await Promise.all([
        fetch('/api/traffic/status'),
        fetch('/api/traffic/entries'),
      ]);
      if (statusRes.ok) {
        const nextStatus = (await statusRes.json()) as TrafficTapStatus;
        setStatus(nextStatus);
      }
      if (entriesRes.ok) {
        const payload = (await entriesRes.json()) as { entries?: TrafficEntry[] };
        if (Array.isArray(payload.entries)) {
          setEntries(payload.entries);
        }
      }
    } catch {
      // Backend traffic endpoints may not be wired yet during standalone development.
    }
  }, []);

  useEffect(() => {
    void fetchSnapshot();
  }, [fetchSnapshot]);

  useEffect(() => {
    if (!status.running) return undefined;

    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/traffic/stream');
      es.addEventListener('status', (evt) => {
        try {
          setStatus(JSON.parse((evt as MessageEvent<string>).data) as TrafficTapStatus);
        } catch {
          // ignore malformed event
        }
      });
      es.addEventListener('entry', (evt) => {
        try {
          const entry = JSON.parse((evt as MessageEvent<string>).data) as TrafficEntry;
          setEntries((prev) => {
            if (prev.some((item) => item.id === entry.id)) return prev;
            const next = [...prev, entry];
            return next.length > 500 ? next.slice(next.length - 500) : next;
          });
        } catch {
          // ignore malformed event
        }
      });
      es.addEventListener('clear', () => {
        setEntries([]);
        setSelectedId(null);
      });
    } catch {
      // EventSource unsupported; rely on polling below
    }

    const poll = window.setInterval(() => {
      void fetchSnapshot();
    }, 3000);

    return () => {
      window.clearInterval(poll);
      es?.close();
    };
  }, [status.running, fetchSnapshot]);

  const filteredEntries = useMemo(
    () => filterTrafficEntries(entries, filter),
    [entries, filter],
  );

  const selectedEntry = useMemo(() => {
    if (selectedId !== null) {
      const found = filteredEntries.find((entry) => entry.id === selectedId);
      if (found) return found;
    }
    return filteredEntries.length > 0 ? filteredEntries[filteredEntries.length - 1] : null;
  }, [filteredEntries, selectedId]);

  const handleToggleTap = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const endpoint = status.running ? '/api/traffic/stop' : '/api/traffic/start';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          status.running
            ? {}
            : { tapPort: status.tapPort || DEFAULT_TAP_PORT, targetPort: port },
        ),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Request failed (${res.status})`);
      }
      const nextStatus = (await res.json()) as TrafficTapStatus;
      setStatus(nextStatus);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to toggle traffic tap.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setNotice(null);
    try {
      await fetch('/api/traffic/clear', { method: 'POST' });
    } catch {
      // ignore network error and clear local view
    }
    setEntries([]);
    setSelectedId(null);
  };

  const handleCopyEnv = async () => {
    const snippet = buildDebugEnvSnippet(status.tapPort || DEFAULT_TAP_PORT, region);
    try {
      await navigator.clipboard.writeText(snippet);
      setNotice({ kind: 'ok', text: 'Copied app debug environment variables to clipboard.' });
    } catch {
      setNotice({ kind: 'error', text: 'Clipboard unavailable. Copy manually from console.' });
    }
  };

  return (
    <div className="traffic-inspector">
      <div className="traffic-toolbar">
        <div className="traffic-toolbar-left">
          <button
            type="button"
            className={`traffic-btn ${status.running ? 'traffic-btn--danger' : 'traffic-btn--primary'}`}
            onClick={() => void handleToggleTap()}
            disabled={busy}
          >
            {status.running ? <Square size={13} /> : <Play size={13} />}
            {status.running ? 'Stop Tap' : 'Start Tap'}
          </button>

          <span
            className={`traffic-status-pill ${status.running ? 'traffic-status-pill--live' : ''}`}
          >
            <span className="traffic-status-dot" />
            {status.running ? 'LISTENING' : 'STOPPED'}
          </span>

          <span className="traffic-endpoint-hint">
            127.0.0.1:{status.tapPort} → 127.0.0.1:{port}
          </span>
        </div>

        <div className="traffic-toolbar-right">
          <div className="traffic-filters" role="group" aria-label="Traffic status filter">
            <button
              type="button"
              className={`traffic-filter-btn ${filter === 'all' ? 'traffic-filter-btn--active' : ''}`}
              onClick={() => setFilter('all')}
            >
              All
            </button>
            <button
              type="button"
              className={`traffic-filter-btn ${filter === 'errors' ? 'traffic-filter-btn--active' : ''}`}
              onClick={() => setFilter('errors')}
            >
              Errors Only
            </button>
            <button
              type="button"
              className={`traffic-filter-btn ${filter === '501' ? 'traffic-filter-btn--active' : ''}`}
              onClick={() => setFilter('501')}
            >
              501 NotImplemented
            </button>
          </div>

          <button
            type="button"
            className="traffic-btn"
            onClick={() => void handleCopyEnv()}
          >
            <Copy size={13} />
            Copy App Debug Env
          </button>

          <button
            type="button"
            className="traffic-btn"
            onClick={() => void handleClear()}
            disabled={entries.length === 0}
          >
            <Trash2 size={13} />
            Clear
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`traffic-banner ${notice.kind === 'ok' ? 'traffic-banner--ok' : ''}`}
          role="status"
        >
          {notice.text}
        </div>
      )}

      <div className="traffic-split">
        <section className="traffic-panel" aria-label="Captured traffic requests">
          <div className="traffic-panel-header">
            <span>Captured Requests ({filteredEntries.length})</span>
            <span className="traffic-row-meta">
              Ring buffer {entries.length}/{status.maxEntries}
            </span>
          </div>

          <div className="traffic-list">
            {filteredEntries.length === 0 ? (
              <div className="traffic-empty">
                No captured requests yet. Start the tap and point your SDK or CLI at{' '}
                <code>http://127.0.0.1:{status.tapPort}</code>.
              </div>
            ) : (
              [...filteredEntries].reverse().map((entry) => {
                const isSelected = selectedEntry?.id === entry.id;
                const tone = getStatusTone(entry.status);
                return (
                  <button
                    key={entry.id}
                    type="button"
                    className={`traffic-row ${isSelected ? 'traffic-row--selected' : ''}`}
                    onClick={() => setSelectedId(entry.id)}
                  >
                    <span className={`traffic-badge traffic-badge--${tone}`}>
                      {entry.status}
                    </span>
                    <span>{entry.method}</span>
                    <span className="traffic-row-path" title={entry.path}>
                      {entry.operationHint ? `${entry.operationHint} · ${entry.path}` : entry.path}
                    </span>
                    <span className="traffic-row-meta">{entry.durationMs}ms</span>
                  </button>
                );
              })
            )}
          </div>
        </section>

        <section className="traffic-panel" aria-label="Traffic entry details">
          <div className="traffic-panel-header">
            <span>
              {selectedEntry
                ? `${selectedEntry.method} ${selectedEntry.path}`
                : 'Select a request'}
            </span>
            {selectedEntry && (
              <button
                type="button"
                className="traffic-btn"
                onClick={() => onReplay?.(selectedEntry)}
                disabled={!onReplay}
              >
                <RefreshCw size={13} />
                Replay in Explorer
              </button>
            )}
          </div>

          <div className="traffic-tabs" role="tablist">
            {(['response', 'request', 'headers'] as DetailTab[]).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={activeTab === tab}
                className={`traffic-tab ${activeTab === tab ? 'traffic-tab--active' : ''}`}
                onClick={() => setActiveTab(tab)}
              >
                {tab === 'response' ? 'Response' : tab === 'request' ? 'Request' : 'Headers'}
              </button>
            ))}
          </div>

          <div className="traffic-detail-body">
            {!selectedEntry ? (
              <div className="traffic-empty">
                Select a captured request to inspect its payload and redacted headers.
              </div>
            ) : activeTab === 'response' ? (
              <pre className="traffic-pre">
                {selectedEntry.error
                  ? `Error: ${selectedEntry.error}\n\n${formatBodyPreview(
                      selectedEntry.responseBody,
                      selectedEntry.responseBodyTruncated,
                    )}`
                  : formatBodyPreview(
                      selectedEntry.responseBody,
                      selectedEntry.responseBodyTruncated,
                    )}
              </pre>
            ) : activeTab === 'request' ? (
              <pre className="traffic-pre">
                {formatBodyPreview(
                  selectedEntry.requestBody,
                  selectedEntry.requestBodyTruncated,
                )}
              </pre>
            ) : (
              <div>
                <div className="traffic-section-label">Request Headers (Redacted)</div>
                <table className="traffic-headers-table">
                  <tbody>
                    {formatHeadersForDisplay(selectedEntry.requestHeaders).map(([k, v]) => (
                      <tr key={`req-${k}`}>
                        <th>{k}</th>
                        <td>{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="traffic-section-label">Response Headers (Redacted)</div>
                <table className="traffic-headers-table">
                  <tbody>
                    {formatHeadersForDisplay(selectedEntry.responseHeaders).map(([k, v]) => (
                      <tr key={`res-${k}`}>
                        <th>{k}</th>
                        <td>{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
