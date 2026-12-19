import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Database,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import './dynamodb-console.css';

export interface DynamoDbConsoleProps {
  port: number;
  region: string;
}

export type AttributeValue = Record<string, unknown>;
export type DynamoDbItem = Record<string, AttributeValue>;

export interface KeySchemaElement {
  AttributeName: string;
  KeyType: 'HASH' | 'RANGE';
}

export interface AttributeDefinition {
  AttributeName: string;
  AttributeType: 'S' | 'N' | 'B';
}

export interface TableDescription {
  TableName?: string;
  TableStatus?: string;
  ItemCount?: number;
  TableSizeBytes?: number;
  KeySchema?: KeySchemaElement[];
  AttributeDefinitions?: AttributeDefinition[];
  CreationDateTime?: number | string;
  BillingModeSummary?: { BillingMode?: string };
}

export const DYNAMODB_SERVICE_MODEL = {
  serviceShapeId: 'com.amazonaws.dynamodb#DynamoDB_20120810',
  serviceId: 'DynamoDB',
  sdkId: 'DynamoDB',
  arnNamespace: 'dynamodb',
  endpointPrefix: 'dynamodb',
  protocol: 'awsJson1_0' as const,
  targetPrefix: 'DynamoDB_20120810',
  apiVersion: '2012-08-10',
  operations: [
    { name: 'ListTables', http: { method: 'POST', uri: '/' }, input: 'ListTablesInput', output: 'ListTablesOutput', errors: [] },
    { name: 'CreateTable', http: { method: 'POST', uri: '/' }, input: 'CreateTableInput', output: 'CreateTableOutput', errors: [] },
    { name: 'DescribeTable', http: { method: 'POST', uri: '/' }, input: 'DescribeTableInput', output: 'DescribeTableOutput', errors: [] },
    { name: 'DeleteTable', http: { method: 'POST', uri: '/' }, input: 'DeleteTableInput', output: 'DeleteTableOutput', errors: [] },
    { name: 'Scan', http: { method: 'POST', uri: '/' }, input: 'ScanInput', output: 'ScanOutput', errors: [] },
    { name: 'Query', http: { method: 'POST', uri: '/' }, input: 'QueryInput', output: 'QueryOutput', errors: [] },
    { name: 'PutItem', http: { method: 'POST', uri: '/' }, input: 'PutItemInput', output: 'PutItemOutput', errors: [] },
    { name: 'DeleteItem', http: { method: 'POST', uri: '/' }, input: 'DeleteItemInput', output: 'DeleteItemOutput', errors: [] },
  ],
  shapes: {},
};

interface ProxyInvokeResponse {
  status?: number;
  data?: Record<string, unknown>;
  body?: Record<string, unknown>;
  error?: { message?: string; code?: string } | string;
  message?: string;
}

async function invokeDynamoDb(
  port: number,
  region: string,
  operationName: string,
  input: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await fetch('/api/proxy/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      port,
      region,
      service: DYNAMODB_SERVICE_MODEL,
      operationName,
      input,
    }),
  });

  const payload = (await response.json()) as ProxyInvokeResponse;

  if (!response.ok) {
    const msg =
      (typeof payload.error === 'string' ? payload.error : payload.error?.message) ??
      payload.message ??
      `HTTP ${response.status}`;
    throw new Error(msg);
  }

  if (payload.error) {
    const msg =
      typeof payload.error === 'string'
        ? payload.error
        : payload.error.message ?? payload.error.code ?? 'DynamoDB error';
    throw new Error(msg);
  }

  if (typeof payload.status === 'number' && payload.status >= 400) {
    const bodyObj = payload.data ?? payload.body ?? {};
    const msg =
      (typeof bodyObj.message === 'string' && bodyObj.message) ||
      (typeof bodyObj.Message === 'string' && bodyObj.Message) ||
      `DynamoDB returned status ${payload.status}`;
    throw new Error(msg);
  }

  return (payload.data ?? payload.body ?? (payload as Record<string, unknown>)) as Record<
    string,
    unknown
  >;
}

export function extractPrimaryKey(
  item: DynamoDbItem,
  keySchema: KeySchemaElement[] = [],
): DynamoDbItem {
  const key: DynamoDbItem = {};
  for (const element of keySchema) {
    if (element.AttributeName in item) {
      key[element.AttributeName] = item[element.AttributeName];
    }
  }
  return key;
}

export function summarizeKeySchema(keySchema: KeySchemaElement[] = []): string {
  if (keySchema.length === 0) return '—';
  return keySchema.map((k) => `${k.AttributeName} (${k.KeyType})`).join(', ');
}

export function formatAttributeValue(value: AttributeValue | undefined): string {
  if (!value || typeof value !== 'object') return '—';
  if ('S' in value) return String(value.S);
  if ('N' in value) return String(value.N);
  if ('BOOL' in value) return String(value.BOOL);
  if ('NULL' in value) return 'null';
  return JSON.stringify(value);
}

export function parseSeedItems(raw: string, filename = ''): DynamoDbItem[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const isJsonl = filename.toLowerCase().endsWith('.jsonl');
  if (isJsonl || (!trimmed.startsWith('[') && !trimmed.startsWith('{'))) {
    return trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, index) => {
        const parsed = JSON.parse(line) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(`Line ${index + 1} must be a JSON object`);
        }
        return parsed as DynamoDbItem;
      });
  }

  const parsed = JSON.parse(trimmed) as unknown;
  if (Array.isArray(parsed)) {
    return parsed.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error(`Item at index ${index} must be a JSON object`);
      }
      return entry as DynamoDbItem;
    });
  }

  if (parsed && typeof parsed === 'object') {
    return [parsed as DynamoDbItem];
  }

  throw new Error('Seed payload must be a JSON object, array, or JSONL lines');
}

function collectColumns(items: DynamoDbItem[], keySchema: KeySchemaElement[]): string[] {
  const keyNames = keySchema.map((k) => k.AttributeName);
  const rest = new Set<string>();
  for (const item of items) {
    for (const k of Object.keys(item)) {
      if (!keyNames.includes(k)) {
        rest.add(k);
      }
    }
  }
  return [...keyNames, ...Array.from(rest).sort()];
}

export function DynamoDbConsole({ port, region }: DynamoDbConsoleProps) {
  const [tables, setTables] = useState<string[]>([]);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [tableDesc, setTableDesc] = useState<TableDescription | null>(null);
  const [items, setItems] = useState<DynamoDbItem[]>([]);
  const [selectedItemIndex, setSelectedItemIndex] = useState<number | null>(null);

  const [itemEditorJson, setItemEditorJson] = useState('{\n  "id": { "S": "example-1" }\n}');
  const [queryPkValue, setQueryPkValue] = useState('');
  const [dragActive, setDragActive] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newTableName, setNewTableName] = useState('');
  const [newPkName, setNewPkName] = useState('id');
  const [newPkType, setNewPkType] = useState<'S' | 'N' | 'B'>('S');
  const [newSkName, setNewSkName] = useState('');
  const [newSkType, setNewSkType] = useState<'S' | 'N' | 'B'>('S');

  const createDialogRef = useRef<HTMLDialogElement | null>(null);
  const deleteDialogRef = useRef<HTMLDialogElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const clearStatus = () => {
    setError(null);
    setNotice(null);
  };

  const refreshTables = useCallback(async () => {
    setLoading(true);
    clearStatus();
    try {
      const result = await invokeDynamoDb(port, region, 'ListTables', {});
      const list = Array.isArray(result.TableNames)
        ? (result.TableNames as string[])
        : [];
      setTables(list);
      setSelectedTable((prev) => (prev && list.includes(prev) ? prev : list[0] ?? null));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [port, region]);

  const loadTableDetailsAndScan = useCallback(
    async (tableName: string) => {
      setLoading(true);
      clearStatus();
      try {
        const [descRes, scanRes] = await Promise.all([
          invokeDynamoDb(port, region, 'DescribeTable', { TableName: tableName }),
          invokeDynamoDb(port, region, 'Scan', { TableName: tableName, Limit: 100 }),
        ]);
        const desc = (descRes.Table as TableDescription | undefined) ?? null;
        const scanned = Array.isArray(scanRes.Items) ? (scanRes.Items as DynamoDbItem[]) : [];
        setTableDesc(desc);
        setItems(scanned);
        setSelectedItemIndex(scanned.length > 0 ? 0 : null);
        if (scanned.length > 0) {
          setItemEditorJson(JSON.stringify(scanned[0], null, 2));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [port, region],
  );

  useEffect(() => {
    void refreshTables();
  }, [refreshTables]);

  useEffect(() => {
    if (selectedTable) {
      void loadTableDetailsAndScan(selectedTable);
    } else {
      setTableDesc(null);
      setItems([]);
      setSelectedItemIndex(null);
    }
  }, [selectedTable, loadTableDetailsAndScan]);

  const handleCreateTable = async (e: React.FormEvent) => {
    e.preventDefault();
    const tableName = newTableName.trim();
    const pkName = newPkName.trim();
    const skName = newSkName.trim();
    if (!tableName || !pkName) return;

    const keySchema: KeySchemaElement[] = [{ AttributeName: pkName, KeyType: 'HASH' }];
    const attributeDefinitions: AttributeDefinition[] = [
      { AttributeName: pkName, AttributeType: newPkType },
    ];

    if (skName) {
      keySchema.push({ AttributeName: skName, KeyType: 'RANGE' });
      attributeDefinitions.push({ AttributeName: skName, AttributeType: newSkType });
    }

    setLoading(true);
    clearStatus();
    try {
      await invokeDynamoDb(port, region, 'CreateTable', {
        TableName: tableName,
        KeySchema: keySchema,
        AttributeDefinitions: attributeDefinitions,
        BillingMode: 'PAY_PER_REQUEST',
      });
      createDialogRef.current?.close();
      setNewTableName('');
      setNewSkName('');
      setNotice(`Created table "${tableName}"`);
      await refreshTables();
      setSelectedTable(tableName);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteTable = async () => {
    if (!selectedTable) return;
    const name = selectedTable;
    setLoading(true);
    clearStatus();
    try {
      await invokeDynamoDb(port, region, 'DeleteTable', { TableName: name });
      deleteDialogRef.current?.close();
      setNotice(`Deleted table "${name}"`);
      setSelectedTable(null);
      await refreshTables();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleScan = async () => {
    if (!selectedTable) return;
    setLoading(true);
    clearStatus();
    try {
      const scanRes = await invokeDynamoDb(port, region, 'Scan', {
        TableName: selectedTable,
        Limit: 100,
      });
      const scanned = Array.isArray(scanRes.Items) ? (scanRes.Items as DynamoDbItem[]) : [];
      setItems(scanned);
      setSelectedItemIndex(scanned.length > 0 ? 0 : null);
      if (scanned.length > 0) {
        setItemEditorJson(JSON.stringify(scanned[0], null, 2));
      }
      setNotice(`Scanned ${scanned.length} item(s)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleQuery = async () => {
    if (!selectedTable || !queryPkValue.trim()) return;
    const pkKey = tableDesc?.KeySchema?.find((k) => k.KeyType === 'HASH');
    if (!pkKey) {
      setError('Table key schema is not loaded yet.');
      return;
    }
    const pkDef = tableDesc?.AttributeDefinitions?.find(
      (d) => d.AttributeName === pkKey.AttributeName,
    );
    const attrType = pkDef?.AttributeType ?? 'S';

    setLoading(true);
    clearStatus();
    try {
      const res = await invokeDynamoDb(port, region, 'Query', {
        TableName: selectedTable,
        KeyConditionExpression: '#pk = :pk',
        ExpressionAttributeNames: { '#pk': pkKey.AttributeName },
        ExpressionAttributeValues: { ':pk': { [attrType]: queryPkValue.trim() } },
      });
      const matched = Array.isArray(res.Items) ? (res.Items as DynamoDbItem[]) : [];
      setItems(matched);
      setSelectedItemIndex(matched.length > 0 ? 0 : null);
      if (matched.length > 0) {
        setItemEditorJson(JSON.stringify(matched[0], null, 2));
      }
      setNotice(`Query returned ${matched.length} item(s)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handlePutItem = async () => {
    if (!selectedTable) return;
    clearStatus();
    let parsed: DynamoDbItem;
    try {
      parsed = JSON.parse(itemEditorJson) as DynamoDbItem;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Item must be a JSON object of DynamoDB AttributeValues');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }

    setLoading(true);
    try {
      await invokeDynamoDb(port, region, 'PutItem', {
        TableName: selectedTable,
        Item: parsed,
      });
      setNotice('Item saved with PutItem');
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  };

  const handleDeleteItem = async () => {
    if (!selectedTable || selectedItemIndex === null) return;
    const item = items[selectedItemIndex];
    if (!item) return;

    const key = extractPrimaryKey(item, tableDesc?.KeySchema);
    if (Object.keys(key).length === 0) {
      setError('Could not derive primary key from table key schema.');
      return;
    }

    setLoading(true);
    clearStatus();
    try {
      await invokeDynamoDb(port, region, 'DeleteItem', {
        TableName: selectedTable,
        Key: key,
      });
      setNotice('Item deleted with DeleteItem');
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  };

  const handleSeedFile = async (file: File | undefined) => {
    if (!file || !selectedTable) return;
    clearStatus();
    try {
      const text = await file.text();
      const seedItems = parseSeedItems(text, file.name);
      if (seedItems.length === 0) {
        setError('No items found in seed file.');
        return;
      }
      setLoading(true);
      for (const item of seedItems) {
        await invokeDynamoDb(port, region, 'PutItem', {
          TableName: selectedTable,
          Item: item,
        });
      }
      setNotice(`Seeded ${seedItems.length} item(s) from ${file.name}`);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  };

  const keySchema = tableDesc?.KeySchema ?? [];
  const columns = collectColumns(items, keySchema);
  const selectedItem = selectedItemIndex !== null ? items[selectedItemIndex] ?? null : null;

  return (
    <section className="ddb-console" aria-label="DynamoDB Interactive Console">
      <aside className="ddb-sidebar">
        <div className="ddb-sidebar-header">
          <div>
            <h2 className="ddb-title">DynamoDB</h2>
            <div className="ddb-subtitle">{region} · :{port}</div>
          </div>
          <button
            type="button"
            className="ddb-btn"
            onClick={() => void refreshTables()}
            disabled={loading}
            title="Refresh tables"
          >
            <RefreshCw size={14} />
          </button>
        </div>

        <button
          type="button"
          className="ddb-btn ddb-btn-primary"
          onClick={() => createDialogRef.current?.showModal()}
        >
          <Plus size={14} />
          Create table
        </button>

        {tables.length === 0 ? (
          <div className="ddb-empty">No tables found.</div>
        ) : (
          <ul className="ddb-table-list">
            {tables.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  className="ddb-table-item"
                  data-active={selectedTable === name}
                  onClick={() => setSelectedTable(name)}
                >
                  <span>{name}</span>
                  <Database size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <main className="ddb-main">
        <header className="ddb-toolbar">
          <div className="ddb-toolbar-group">
            <strong>{selectedTable ?? 'Select a table'}</strong>
          </div>
          {selectedTable && (
            <div className="ddb-toolbar-group">
              <button
                type="button"
                className="ddb-btn"
                onClick={() => void handleScan()}
                disabled={loading}
              >
                <Play size={14} />
                Scan
              </button>
              <button
                type="button"
                className="ddb-btn ddb-btn-danger"
                onClick={() => deleteDialogRef.current?.showModal()}
                disabled={loading}
              >
                <Trash2 size={14} />
                Delete table
              </button>
            </div>
          )}
        </header>

        <div className="ddb-content">
          {error && <div className="ddb-banner ddb-banner-error">{error}</div>}
          {notice && <div className="ddb-banner ddb-banner-ok">{notice}</div>}

          {!selectedTable ? (
            <div className="ddb-empty">Select or create a DynamoDB table to begin.</div>
          ) : (
            <>
              <div className="ddb-panel">
                <div className="ddb-panel-header">
                  <h3 className="ddb-panel-title">Table Description</h3>
                </div>
                <div className="ddb-meta-grid">
                  <div className="ddb-meta-cell">
                    <div className="ddb-meta-label">Status</div>
                    <div className="ddb-meta-value">{tableDesc?.TableStatus ?? '—'}</div>
                  </div>
                  <div className="ddb-meta-cell">
                    <div className="ddb-meta-label">Key Schema</div>
                    <div className="ddb-meta-value">{summarizeKeySchema(keySchema)}</div>
                  </div>
                  <div className="ddb-meta-cell">
                    <div className="ddb-meta-label">Item Count</div>
                    <div className="ddb-meta-value">{tableDesc?.ItemCount ?? items.length}</div>
                  </div>
                  <div className="ddb-meta-cell">
                    <div className="ddb-meta-label">Billing Mode</div>
                    <div className="ddb-meta-value">
                      {tableDesc?.BillingModeSummary?.BillingMode ?? '—'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="ddb-panel">
                <div className="ddb-panel-header">
                  <h3 className="ddb-panel-title">Query by Partition Key</h3>
                  <div className="ddb-toolbar-group">
                    <input
                      type="text"
                      className="ddb-input"
                      placeholder="Partition key value"
                      value={queryPkValue}
                      onChange={(e) => setQueryPkValue(e.target.value)}
                    />
                    <button
                      type="button"
                      className="ddb-btn"
                      onClick={() => void handleQuery()}
                      disabled={loading || !queryPkValue.trim()}
                    >
                      <Search size={14} />
                      Query
                    </button>
                  </div>
                </div>
              </div>

              <div className="ddb-items-layout">
                <div className="ddb-panel">
                  <div className="ddb-panel-header">
                    <h3 className="ddb-panel-title">Items ({items.length})</h3>
                  </div>
                  {items.length === 0 ? (
                    <div className="ddb-empty">No items in view. Run Scan or add an item.</div>
                  ) : (
                    <div className="ddb-table-scroll">
                      <table className="ddb-data-table">
                        <thead>
                          <tr>
                            {columns.map((col) => (
                              <th key={col}>{col}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {items.map((item, idx) => (
                            <tr
                              key={idx}
                              data-selected={selectedItemIndex === idx}
                              onClick={() => {
                                setSelectedItemIndex(idx);
                                setItemEditorJson(JSON.stringify(item, null, 2));
                              }}
                            >
                              {columns.map((col) => (
                                <td key={col}>{formatAttributeValue(item[col])}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="ddb-panel">
                  <div className="ddb-panel-header">
                    <h3 className="ddb-panel-title">AttributeValue JSON Inspector & Editor</h3>
                    <div className="ddb-toolbar-group">
                      <button
                        type="button"
                        className="ddb-btn ddb-btn-primary"
                        onClick={() => void handlePutItem()}
                        disabled={loading}
                      >
                        PutItem
                      </button>
                      <button
                        type="button"
                        className="ddb-btn ddb-btn-danger"
                        onClick={() => void handleDeleteItem()}
                        disabled={loading || selectedItemIndex === null}
                      >
                        DeleteItem
                      </button>
                    </div>
                  </div>
                  <textarea
                    className="ddb-textarea"
                    aria-label="AttributeValue JSON editor"
                    value={itemEditorJson}
                    onChange={(e) => setItemEditorJson(e.target.value)}
                  />
                  {selectedItem && (
                    <pre className="ddb-code-block">
                      {JSON.stringify(selectedItem, null, 2)}
                    </pre>
                  )}
                </div>
              </div>

              <div className="ddb-panel">
                <div className="ddb-panel-header">
                  <h3 className="ddb-panel-title">Seed Items (.json / .jsonl)</h3>
                </div>
                <div
                  className="ddb-dropzone"
                  data-drag-active={dragActive}
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    const file = e.dataTransfer.files?.[0];
                    void handleSeedFile(file);
                  }}
                >
                  <Upload size={16} />
                  <div>Drop a .json or .jsonl file here, or click to browse</div>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.jsonl,application/json"
                  hidden
                  onChange={(e) => {
                    void handleSeedFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </div>
            </>
          )}
        </div>
      </main>

      <dialog ref={createDialogRef} className="ddb-dialog">
        <form onSubmit={(e) => void handleCreateTable(e)}>
          <h3 className="ddb-title">Create DynamoDB Table</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
            <label className="ddb-field">
              Table Name
              <input
                type="text"
                className="ddb-input"
                required
                value={newTableName}
                onChange={(e) => setNewTableName(e.target.value)}
              />
            </label>
            <label className="ddb-field">
              Partition Key Name
              <input
                type="text"
                className="ddb-input"
                required
                value={newPkName}
                onChange={(e) => setNewPkName(e.target.value)}
              />
            </label>
            <label className="ddb-field">
              Partition Key Type
              <select
                className="ddb-select"
                value={newPkType}
                onChange={(e) => setNewPkType(e.target.value as 'S' | 'N' | 'B')}
              >
                <option value="S">String (S)</option>
                <option value="N">Number (N)</option>
                <option value="B">Binary (B)</option>
              </select>
            </label>
            <label className="ddb-field">
              Sort Key Name (optional)
              <input
                type="text"
                className="ddb-input"
                value={newSkName}
                onChange={(e) => setNewSkName(e.target.value)}
              />
            </label>
            {newSkName.trim() && (
              <label className="ddb-field">
                Sort Key Type
                <select
                  className="ddb-select"
                  value={newSkType}
                  onChange={(e) => setNewSkType(e.target.value as 'S' | 'N' | 'B')}
                >
                  <option value="S">String (S)</option>
                  <option value="N">Number (N)</option>
                  <option value="B">Binary (B)</option>
                </select>
              </label>
            )}
          </div>
          <div className="ddb-dialog-actions">
            <button
              type="button"
              className="ddb-btn"
              onClick={() => createDialogRef.current?.close()}
            >
              Cancel
            </button>
            <button type="submit" className="ddb-btn ddb-btn-primary" disabled={loading}>
              Create
            </button>
          </div>
        </form>
      </dialog>

      <dialog ref={deleteDialogRef} className="ddb-dialog">
        <h3 className="ddb-title">Delete Table</h3>
        <p style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
          Are you sure you want to delete <strong>{selectedTable}</strong>? This action cannot be
          undone.
        </p>
        <div className="ddb-dialog-actions">
          <button
            type="button"
            className="ddb-btn"
            onClick={() => deleteDialogRef.current?.close()}
          >
            Cancel
          </button>
          <button
            type="button"
            className="ddb-btn ddb-btn-danger"
            onClick={() => void handleDeleteTable()}
            disabled={loading}
          >
            Delete
          </button>
        </div>
      </dialog>
    </section>
  );
}
