import React, { useCallback, useEffect, useRef, useState } from 'react';
import './sqs-console.css';

export interface SqsConsoleProps {
  port: number;
  region: string;
}

export interface SqsMessage {
  MessageId?: string;
  ReceiptHandle?: string;
  Body?: string;
  MD5OfBody?: string;
  Attributes?: Record<string, string>;
}

export interface SqsInvokePayload {
  port: number;
  region: string;
  service: typeof SQS_SERVICE_MODEL;
  operationName: SqsOperationName;
  input?: Record<string, unknown>;
}

export type SqsOperationName =
  | 'ListQueues'
  | 'CreateQueue'
  | 'DeleteQueue'
  | 'PurgeQueue'
  | 'GetQueueAttributes'
  | 'SendMessage'
  | 'ReceiveMessage'
  | 'DeleteMessage';

export const SQS_SERVICE_MODEL = {
  serviceShapeId: 'com.amazonaws.sqs#AmazonSQS',
  serviceId: 'SQS',
  endpointPrefix: 'sqs',
  protocol: 'awsJson1_0' as const,
  targetPrefix: 'AmazonSQS',
  apiVersion: '2012-11-05',
  operations: [
    { name: 'ListQueues', http: { method: 'POST', uri: '/' } },
    { name: 'CreateQueue', http: { method: 'POST', uri: '/' } },
    { name: 'DeleteQueue', http: { method: 'POST', uri: '/' } },
    { name: 'PurgeQueue', http: { method: 'POST', uri: '/' } },
    { name: 'GetQueueAttributes', http: { method: 'POST', uri: '/' } },
    { name: 'SendMessage', http: { method: 'POST', uri: '/' } },
    { name: 'ReceiveMessage', http: { method: 'POST', uri: '/' } },
    { name: 'DeleteMessage', http: { method: 'POST', uri: '/' } },
  ],
};

/**
 * Extracts the short queue name from an SQS QueueUrl.
 */
export function formatQueueNameFromUrl(queueUrl: string): string {
  const trimmed = queueUrl.trim().replace(/\/+$/, '');
  const idx = trimmed.lastIndexOf('/');
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

/**
 * Parses a `.json` seed file containing either a JSON array of message bodies
 * (strings or objects, which are stringified) or a single JSON object/string.
 */
export function parseSeedMessagesJson(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (Array.isArray(parsed)) {
    return parsed.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));
  }
  if (typeof parsed === 'string') {
    return [parsed];
  }
  if (parsed !== null && typeof parsed === 'object') {
    return [JSON.stringify(parsed)];
  }
  throw new Error('Seed JSON must be a message string, object, or array of messages.');
}

/**
 * Invokes an SQS operation through the local server proxy (`POST /api/proxy/invoke`).
 */
export async function invokeSqs<T = Record<string, unknown>>(
  port: number,
  region: string,
  operationName: SqsOperationName,
  input?: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const payload: SqsInvokePayload = {
    port,
    region,
    service: SQS_SERVICE_MODEL,
    operationName,
    input,
  };

  const res = await fetchImpl('/api/proxy/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = (await res.json()) as {
    ok?: boolean;
    status?: number;
    data?: T;
    output?: T;
    error?: { message?: string; code?: string };
    message?: string;
  };

  if (!res.ok) {
    throw new Error(data.message ?? `SQS proxy error (HTTP ${res.status})`);
  }
  if (data.error) {
    throw new Error(data.error.message ?? data.error.code ?? `SQS ${operationName} failed`);
  }
  if (data.ok === false || (typeof data.status === 'number' && data.status >= 400)) {
    throw new Error(
      data.message ?? `SQS ${operationName} failed (HTTP ${data.status ?? 'error'})`,
    );
  }
  return (data.data ?? data.output ?? (data as unknown as T)) as T;
}

export function SqsConsole({ port, region }: SqsConsoleProps) {
  const [queues, setQueues] = useState<string[]>([]);
  const [selectedQueueUrl, setSelectedQueueUrl] = useState<string | null>(null);
  const [newQueueName, setNewQueueName] = useState('');
  const [attributes, setAttributes] = useState<Record<string, string>>({});
  const [messages, setMessages] = useState<SqsMessage[]>([]);
  const [sendBody, setSendBody] = useState('{"hello":"world"}');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'purge' | 'delete' | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const loadQueues = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await invokeSqs<{ QueueUrls?: string[] }>(port, region, 'ListQueues', {});
      const urls = out.QueueUrls ?? [];
      setQueues(urls);
      setSelectedQueueUrl((prev) => (prev && urls.includes(prev) ? prev : (urls[0] ?? null)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [port, region]);

  const loadAttributes = useCallback(
    async (queueUrl: string) => {
      try {
        const out = await invokeSqs<{ Attributes?: Record<string, string> }>(
          port,
          region,
          'GetQueueAttributes',
          { QueueUrl: queueUrl, AttributeNames: ['All'] },
        );
        setAttributes(out.Attributes ?? {});
      } catch {
        setAttributes({});
      }
    },
    [port, region],
  );

  useEffect(() => {
    void loadQueues();
  }, [loadQueues]);

  useEffect(() => {
    if (selectedQueueUrl) {
      void loadAttributes(selectedQueueUrl);
    } else {
      setAttributes({});
      setMessages([]);
    }
  }, [selectedQueueUrl, loadAttributes]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (confirmAction && !dialog.open) {
      dialog.showModal();
    } else if (!confirmAction && dialog.open) {
      dialog.close();
    }
  }, [confirmAction]);

  async function handleCreateQueue(e: React.FormEvent) {
    e.preventDefault();
    const name = newQueueName.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const out = await invokeSqs<{ QueueUrl?: string }>(port, region, 'CreateQueue', {
        QueueName: name,
      });
      setNewQueueName('');
      setStatusMsg(`Created queue "${name}".`);
      await loadQueues();
      if (out.QueueUrl) setSelectedQueueUrl(out.QueueUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedQueueUrl || !sendBody.trim()) return;
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const out = await invokeSqs<{ MessageId?: string }>(port, region, 'SendMessage', {
        QueueUrl: selectedQueueUrl,
        MessageBody: sendBody,
      });
      setStatusMsg(`Sent message ${out.MessageId ?? ''}.`.trim());
      await loadAttributes(selectedQueueUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleReceiveMessages(peek: boolean) {
    if (!selectedQueueUrl) return;
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const out = await invokeSqs<{ Messages?: SqsMessage[] }>(port, region, 'ReceiveMessage', {
        QueueUrl: selectedQueueUrl,
        MaxNumberOfMessages: 10,
        VisibilityTimeout: peek ? 0 : 30,
        AttributeNames: ['All'],
      });
      const received = out.Messages ?? [];
      setMessages(received);
      setStatusMsg(`${peek ? 'Peeked' : 'Received'} ${received.length} message(s).`);
      await loadAttributes(selectedQueueUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteMessage(receiptHandle: string | undefined) {
    if (!selectedQueueUrl || !receiptHandle) return;
    setBusy(true);
    setError(null);
    try {
      await invokeSqs(port, region, 'DeleteMessage', {
        QueueUrl: selectedQueueUrl,
        ReceiptHandle: receiptHandle,
      });
      setMessages((prev) => prev.filter((m) => m.ReceiptHandle !== receiptHandle));
      setStatusMsg('Deleted message.');
      await loadAttributes(selectedQueueUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmedAction() {
    const action = confirmAction;
    setConfirmAction(null);
    if (!action || !selectedQueueUrl) return;

    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      if (action === 'purge') {
        await invokeSqs(port, region, 'PurgeQueue', { QueueUrl: selectedQueueUrl });
        setMessages([]);
        setStatusMsg('Purged queue.');
        await loadAttributes(selectedQueueUrl);
      } else {
        await invokeSqs(port, region, 'DeleteQueue', { QueueUrl: selectedQueueUrl });
        setStatusMsg(`Deleted queue "${formatQueueNameFromUrl(selectedQueueUrl)}".`);
        setSelectedQueueUrl(null);
        await loadQueues();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    if (!selectedQueueUrl) return;
    const file = e.dataTransfer.files[0];
    if (!file) return;

    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const text = await file.text();
      const bodies = parseSeedMessagesJson(text);
      for (const body of bodies) {
        await invokeSqs(port, region, 'SendMessage', {
          QueueUrl: selectedQueueUrl,
          MessageBody: body,
        });
      }
      setStatusMsg(`Seeded ${bodies.length} message(s) from ${file.name}.`);
      await loadAttributes(selectedQueueUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const attrEntries = Object.entries(attributes);

  return (
    <div className="sqs-console">
      <div className="sqs-header">
        <div className="sqs-title-group">
          <h2 className="sqs-title">SQS Interactive Console</h2>
          <p className="sqs-subtitle">
            127.0.0.1:{port} · {region}
          </p>
        </div>
        <button className="sqs-btn" type="button" onClick={() => void loadQueues()} disabled={busy}>
          Refresh Queues
        </button>
      </div>

      {error && <div className="sqs-banner sqs-banner-error">{error}</div>}
      {statusMsg && !error && <div className="sqs-banner sqs-banner-ok">{statusMsg}</div>}

      <div className="sqs-layout">
        <section className="sqs-panel" aria-label="Queues">
          <div className="sqs-panel-header">
            <h3 className="sqs-panel-title">Queues ({queues.length})</h3>
          </div>

          <form className="sqs-create-row" onSubmit={(e) => void handleCreateQueue(e)}>
            <input
              className="sqs-input"
              type="text"
              placeholder="new-queue-name"
              value={newQueueName}
              onChange={(e) => setNewQueueName(e.target.value)}
              aria-label="New queue name"
            />
            <button className="sqs-btn sqs-btn-primary" type="submit" disabled={busy || !newQueueName.trim()}>
              Create
            </button>
          </form>

          {queues.length === 0 ? (
            <p className="sqs-queue-url">No queues found. Create one above.</p>
          ) : (
            <ul className="sqs-queue-list">
              {queues.map((url) => {
                const name = formatQueueNameFromUrl(url);
                const selected = url === selectedQueueUrl;
                return (
                  <li key={url}>
                    <button
                      type="button"
                      className={`sqs-queue-item${selected ? ' is-selected' : ''}`}
                      onClick={() => {
                        setSelectedQueueUrl(url);
                        setMessages([]);
                      }}
                    >
                      <span>{name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="sqs-panel" aria-label="Queue Details">
          {!selectedQueueUrl ? (
            <p className="sqs-queue-url">Select a queue to inspect attributes and manage messages.</p>
          ) : (
            <>
              <div className="sqs-panel-header">
                <div>
                  <h3 className="sqs-panel-title">{formatQueueNameFromUrl(selectedQueueUrl)}</h3>
                  <div className="sqs-queue-url">{selectedQueueUrl}</div>
                </div>
                <div className="sqs-actions">
                  <button
                    type="button"
                    className="sqs-btn sqs-btn-danger"
                    disabled={busy}
                    onClick={() => setConfirmAction('purge')}
                  >
                    PurgeQueue
                  </button>
                  <button
                    type="button"
                    className="sqs-btn sqs-btn-danger"
                    disabled={busy}
                    onClick={() => setConfirmAction('delete')}
                  >
                    DeleteQueue
                  </button>
                </div>
              </div>

              {attrEntries.length > 0 && (
                <div className="sqs-attrs-grid">
                  {attrEntries.map(([key, value]) => (
                    <div className="sqs-attr-cell" key={key}>
                      <div className="sqs-attr-key">{key}</div>
                      <div className="sqs-attr-val">{value}</div>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={(e) => void handleSendMessage(e)}>
                <div className="sqs-panel-header" style={{ marginBottom: 6 }}>
                  <h3 className="sqs-panel-title">SendMessage</h3>
                </div>
                <textarea
                  className="sqs-textarea"
                  value={sendBody}
                  onChange={(e) => setSendBody(e.target.value)}
                  placeholder="Message body"
                  aria-label="Message body"
                />
                <div className="sqs-actions" style={{ marginTop: 8 }}>
                  <button className="sqs-btn sqs-btn-primary" type="submit" disabled={busy || !sendBody.trim()}>
                    Send Message
                  </button>
                  <button
                    className="sqs-btn"
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReceiveMessages(true)}
                  >
                    Peek Messages
                  </button>
                  <button
                    className="sqs-btn"
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReceiveMessages(false)}
                  >
                    Receive Messages
                  </button>
                </div>
              </form>

              <div
                className={`sqs-dropzone${dragOver ? ' is-dragover' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => void handleDrop(e)}
              >
                Drop a <code>.json</code> file here to seed messages into this queue
              </div>

              <div className="sqs-messages">
                <h3 className="sqs-panel-title">Messages ({messages.length})</h3>
                {messages.length === 0 ? (
                  <p className="sqs-queue-url">No messages loaded. Click Peek or Receive Messages.</p>
                ) : (
                  messages.map((msg, idx) => (
                    <div className="sqs-message-card" key={msg.MessageId ?? msg.ReceiptHandle ?? idx}>
                      <div className="sqs-message-meta">
                        <span>ID: {msg.MessageId ?? 'unknown'}</span>
                        <button
                          type="button"
                          className="sqs-btn sqs-btn-danger"
                          disabled={busy || !msg.ReceiptHandle}
                          onClick={() => void handleDeleteMessage(msg.ReceiptHandle)}
                        >
                          DeleteMessage
                        </button>
                      </div>
                      <pre className="sqs-message-body">{msg.Body ?? ''}</pre>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <dialog
        ref={dialogRef}
        className="sqs-dialog"
        onCancel={() => setConfirmAction(null)}
        aria-labelledby="sqs-dialog-title"
      >
        <h3 id="sqs-dialog-title" className="sqs-dialog-title">
          {confirmAction === 'purge' ? 'Confirm PurgeQueue' : 'Confirm DeleteQueue'}
        </h3>
        <p className="sqs-dialog-text">
          {confirmAction === 'purge'
            ? `Permanently delete all messages in "${selectedQueueUrl ? formatQueueNameFromUrl(selectedQueueUrl) : ''}"?`
            : `Permanently delete queue "${selectedQueueUrl ? formatQueueNameFromUrl(selectedQueueUrl) : ''}" and all its messages?`}
        </p>
        <div className="sqs-dialog-actions">
          <button type="button" className="sqs-btn" onClick={() => setConfirmAction(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="sqs-btn sqs-btn-danger"
            onClick={() => void handleConfirmedAction()}
          >
            {confirmAction === 'purge' ? 'Purge Queue' : 'Delete Queue'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
