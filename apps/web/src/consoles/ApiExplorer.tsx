import { useEffect, useMemo, useState } from 'react';
import { Play, RotateCcw, Code2, ListFilter, Clock, AlertTriangle } from 'lucide-react';
import './api-explorer.css';

export type PayloadMode = 'form' | 'json';

export interface ExplorerField {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'json';
  required?: boolean;
  description?: string;
  defaultValue?: string;
}

export interface ExplorerOperation {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD';
  uri: string;
  description?: string;
  fields: ExplorerField[];
}

export interface ExplorerServiceSpec {
  serviceId: string;
  endpointPrefix: string;
  protocol: string;
  operations: ExplorerOperation[];
}

export type SmithyShapeSummary = {
  type?: string;
  members?: Record<string, { target: string; traits?: Record<string, unknown> }>;
  traits?: Record<string, unknown>;
};

export type SmithyOperationSummary = {
  name: string;
  shapeId?: string;
  input?: string;
  output?: string;
  errors?: string[];
  http?: { method: string; uri: string; code?: number };
  documentation?: string;
  readonly?: boolean;
  idempotent?: boolean;
};

export type SmithyModelBundle = {
  serviceShapeId?: string;
  serviceId: string;
  endpointPrefix: string;
  protocol: string;
  version?: string;
  operations: SmithyOperationSummary[];
  shapes?: Record<string, SmithyShapeSummary>;
};

export type ModelSpecSource = 'model' | 'fallback';

export type LoadedExplorerSpec = {
  spec: ExplorerServiceSpec;
  source: ModelSpecSource;
  bundle?: SmithyModelBundle;
};

export interface ExplorerResponse {
  status: number;
  latencyMs: number;
  headers: Record<string, string>;
  body: string;
  formattedBody: string;
  diagnosis: string | null;
}

export interface ExplorerHistoryEntry {
  id: string;
  serviceId: string;
  operation: string;
  status: number;
  latencyMs: number;
  timestamp: string;
  input: Record<string, unknown>;
}

export interface ApiExplorerProps {
  serviceId: string;
  operation?: string;
  port: number;
  region: string;
  onReplay?: (entry: ExplorerHistoryEntry) => void;
}

const FALLBACK_SERVICE_SPECS: Record<string, ExplorerServiceSpec> = {
  s3: {
    serviceId: 'S3',
    endpointPrefix: 's3',
    protocol: 'restXml',
    operations: [
      {
        name: 'ListBuckets',
        method: 'GET',
        uri: '/',
        description: 'Returns a list of all buckets owned by the authenticated sender.',
        fields: [],
      },
      {
        name: 'CreateBucket',
        method: 'PUT',
        uri: '/{Bucket}',
        description: 'Creates a new S3 bucket.',
        fields: [
          { name: 'Bucket', type: 'string', required: true, description: 'The name of the bucket to create.' },
        ],
      },
      {
        name: 'ListObjectsV2',
        method: 'GET',
        uri: '/{Bucket}?list-type=2',
        description: 'Returns some or all (up to 1,000) of the objects in a bucket.',
        fields: [
          { name: 'Bucket', type: 'string', required: true, description: 'Bucket name.' },
          { name: 'Prefix', type: 'string', description: 'Limits the response to keys beginning with this prefix.' },
        ],
      },
    ],
  },
  dynamodb: {
    serviceId: 'DynamoDB',
    endpointPrefix: 'dynamodb',
    protocol: 'awsJson1_0',
    operations: [
      {
        name: 'ListTables',
        method: 'POST',
        uri: '/',
        description: 'Returns an array of table names associated with the current account and endpoint.',
        fields: [
          { name: 'Limit', type: 'number', description: 'Maximum number of table names to return.' },
        ],
      },
      {
        name: 'DescribeTable',
        method: 'POST',
        uri: '/',
        description: 'Returns information about the table.',
        fields: [
          { name: 'TableName', type: 'string', required: true, description: 'The name of the table to describe.' },
        ],
      },
      {
        name: 'Scan',
        method: 'POST',
        uri: '/',
        description: 'Returns one or more items and item attributes by accessing every item in a table.',
        fields: [
          { name: 'TableName', type: 'string', required: true, description: 'The name of the table containing the requested items.' },
          { name: 'Limit', type: 'number', description: 'Maximum number of items to evaluate.' },
        ],
      },
    ],
  },
  sqs: {
    serviceId: 'SQS',
    endpointPrefix: 'sqs',
    protocol: 'awsJson1_0',
    operations: [
      {
        name: 'ListQueues',
        method: 'POST',
        uri: '/',
        description: 'Returns a list of your queues in the current region.',
        fields: [
          { name: 'QueueNamePrefix', type: 'string', description: 'Filter queues by name prefix.' },
        ],
      },
      {
        name: 'CreateQueue',
        method: 'POST',
        uri: '/',
        description: 'Creates a new standard or FIFO queue.',
        fields: [
          { name: 'QueueName', type: 'string', required: true, description: 'The name of the new queue.' },
        ],
      },
      {
        name: 'SendMessage',
        method: 'POST',
        uri: '/',
        description: 'Delivers a message to the specified queue.',
        fields: [
          { name: 'QueueUrl', type: 'string', required: true, description: 'The URL of the Amazon SQS queue.' },
          { name: 'MessageBody', type: 'string', required: true, description: 'The message to send.' },
        ],
      },
    ],
  },
};

export function getFallbackOperationsForService(serviceId: string): ExplorerServiceSpec {
  const key = serviceId.trim().toLowerCase();
  const known = FALLBACK_SERVICE_SPECS[key];
  if (known) return known;
  return {
    serviceId: serviceId || 'UnknownService',
    endpointPrefix: key || 'unknown',
    protocol: 'awsJson1_1',
    operations: [
      {
        name: 'InvokeOperation',
        method: 'POST',
        uri: '/',
        description: `Generic Smithy operation template for ${serviceId}. Switch to JSON mode to provide a custom payload.`,
        fields: [
          { name: 'Payload', type: 'json', description: 'JSON request payload for the operation.' },
        ],
      },
    ],
  };
}

const NUMERIC_SMITHY_TYPES = new Set([
  'byte',
  'short',
  'integer',
  'long',
  'float',
  'double',
  'bigInteger',
  'bigDecimal',
]);

const JSON_SMITHY_TYPES = new Set([
  'list',
  'set',
  'map',
  'structure',
  'union',
  'document',
]);

const ALLOWED_METHODS = new Set<ExplorerOperation['method']>([
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'HEAD',
]);

function mapSmithyTypeToFieldType(shapeType?: string): ExplorerField['type'] {
  if (!shapeType) return 'string';
  if (NUMERIC_SMITHY_TYPES.has(shapeType)) return 'number';
  if (shapeType === 'boolean') return 'boolean';
  if (JSON_SMITHY_TYPES.has(shapeType)) return 'json';
  return 'string';
}

function stripHtmlTags(text?: string): string | undefined {
  if (!text) return undefined;
  const cleaned = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || undefined;
}

function normalizeHttpMethod(method?: string): ExplorerOperation['method'] {
  const upper = (method ?? 'POST').toUpperCase() as ExplorerOperation['method'];
  return ALLOWED_METHODS.has(upper) ? upper : 'POST';
}

function extractOperationFields(
  inputShapeId: string | undefined,
  shapes: Record<string, SmithyShapeSummary>,
): ExplorerField[] {
  if (!inputShapeId) return [];
  const members = shapes[inputShapeId]?.members;
  if (!members) return [];

  return Object.entries(members).map(([name, ref]) => {
    const targetShape = shapes[ref.target];
    const traits = ref.traits ?? {};
    const doc =
      typeof traits['smithy.api#documentation'] === 'string'
        ? traits['smithy.api#documentation']
        : typeof targetShape?.traits?.['smithy.api#documentation'] === 'string'
          ? (targetShape.traits['smithy.api#documentation'] as string)
          : undefined;
    return {
      name,
      type: mapSmithyTypeToFieldType(targetShape?.type),
      required: 'smithy.api#required' in traits,
      description: stripHtmlTags(doc),
    };
  });
}

function isSmithyModelBundle(value: unknown): value is SmithyModelBundle {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.serviceId === 'string' &&
    typeof candidate.protocol === 'string' &&
    Array.isArray(candidate.operations)
  );
}

export function modelBundleToExplorerSpec(bundle: SmithyModelBundle): ExplorerServiceSpec {
  const shapes = bundle.shapes ?? {};
  const operations: ExplorerOperation[] = bundle.operations.map((op) => ({
    name: op.name,
    method: normalizeHttpMethod(op.http?.method),
    uri: op.http?.uri ?? '/',
    description: stripHtmlTags(op.documentation),
    fields: extractOperationFields(op.input, shapes),
  }));

  return {
    serviceId: bundle.serviceId,
    endpointPrefix: bundle.endpointPrefix || bundle.serviceId.toLowerCase(),
    protocol: bundle.protocol,
    operations,
  };
}

export async function fetchServiceModelSpec(
  serviceId: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<LoadedExplorerSpec> {
  const normalized = serviceId.trim().toLowerCase();
  const fallback: LoadedExplorerSpec = {
    spec: getFallbackOperationsForService(serviceId),
    source: 'fallback',
  };
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(normalized)) {
    return fallback;
  }

  try {
    const res = await fetchFn(`/api/models/${encodeURIComponent(normalized)}`, { signal });
    if (!res.ok) return fallback;
    const data: unknown = await res.json();
    if (!isSmithyModelBundle(data) || data.operations.length === 0) {
      return fallback;
    }
    return {
      spec: modelBundleToExplorerSpec(data),
      source: 'model',
      bundle: data,
    };
  } catch {
    return fallback;
  }
}

export function filterOperations(
  operations: ExplorerOperation[],
  query: string,
): ExplorerOperation[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return operations;
  return operations.filter(
    (op) =>
      op.name.toLowerCase().includes(trimmed) ||
      op.method.toLowerCase().includes(trimmed) ||
      (op.description ?? '').toLowerCase().includes(trimmed),
  );
}

export function buildDefaultInput(operation: ExplorerOperation): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of operation.fields) {
    values[field.name] = field.defaultValue ?? '';
  }
  return values;
}

export function validateOperationInput(
  operation: ExplorerOperation,
  values: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  for (const field of operation.fields) {
    if (!field.required) continue;
    const raw = values[field.name];
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
      errors.push(`${field.name} is required.`);
    }
  }
  return errors;
}

export function formatResponseBody(raw: string, contentType = ''): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const looksJson =
    contentType.toLowerCase().includes('json') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[');
  if (looksJson) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return raw;
    }
  }
  const looksXml =
    contentType.toLowerCase().includes('xml') || trimmed.startsWith('<');
  if (looksXml) {
    return trimmed
      .replace(/>\s*</g, '>\n<')
      .replace(/(<[^/!?][^>]*>)/g, '$1')
      .trim();
  }
  return raw;
}

export function diagnoseError(status: number, body: string): string | null {
  if (status >= 200 && status < 300) return null;
  const lower = body.toLowerCase();
  if (status === 400) {
    return 'Bad Request (400): Check required parameters, field names, and payload types against the Smithy schema.';
  }
  if (status === 403 || lower.includes('signature')) {
    return 'Access / Signature Error (403): Verify SigV4 region, service signing prefix, and emulator credentials.';
  }
  if (status === 404) {
    return 'Not Found (404): The target resource or operation path does not exist on this emulator instance.';
  }
  if (status === 502 || status === 503) {
    return 'Proxy / Emulator Unavailable: Ensure aws-emulator is running on the configured local port.';
  }
  if (status >= 500) {
    return `Server Error (${status}): The emulator returned an internal error while handling this operation.`;
  }
  return `HTTP ${status}: Operation did not return a 2xx success response.`;
}

function buildTypedInput(
  operation: ExplorerOperation,
  formValues: Record<string, string>,
): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  for (const field of operation.fields) {
    const raw = formValues[field.name];
    if (raw === undefined || raw.trim() === '') continue;
    if (field.type === 'number') {
      const n = Number(raw);
      input[field.name] = Number.isNaN(n) ? raw : n;
    } else if (field.type === 'boolean') {
      input[field.name] = raw === 'true';
    } else if (field.type === 'json') {
      input[field.name] = JSON.parse(raw);
    } else {
      input[field.name] = raw;
    }
  }
  return input;
}

function getStatusClass(status: number): string {
  if (status >= 200 && status < 300) return 'api-explorer__status--ok';
  if (status >= 400 && status < 500) return 'api-explorer__status--warn';
  return 'api-explorer__status--danger';
}

interface ProxyInvokeEnvelope {
  ok?: boolean;
  status?: number;
  data?: unknown;
  error?: { code?: string; message?: string } | string;
  headers?: Record<string, string>;
}

function isProxyInvokeEnvelope(value: unknown): value is ProxyInvokeEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.status === 'number' &&
    (typeof candidate.ok === 'boolean' || 'data' in candidate || 'error' in candidate)
  );
}

function formatEnvelopePayload(envelope: ProxyInvokeEnvelope): string {
  if (envelope.error !== undefined) {
    return typeof envelope.error === 'string'
      ? envelope.error
      : JSON.stringify(envelope.error, null, 2);
  }
  if (envelope.data === undefined) return '';
  return typeof envelope.data === 'string'
    ? envelope.data
    : JSON.stringify(envelope.data, null, 2);
}

function formatRawEnvelopeFallback(rawText: string, httpHeaders: Record<string, string>): string {
  return formatResponseBody(rawText, httpHeaders['content-type'] ?? '');
}

export function unwrapProxyInvokeResponse(
  httpStatus: number,
  rawText: string,
  httpHeaders: Record<string, string>,
  latencyMs: number,
): ExplorerResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      status: httpStatus,
      latencyMs,
      headers: httpHeaders,
      body: rawText,
      formattedBody: formatRawEnvelopeFallback(rawText, httpHeaders),
      diagnosis: diagnoseError(httpStatus, rawText),
    };
  }

  if (!isProxyInvokeEnvelope(parsed)) {
    return {
      status: httpStatus,
      latencyMs,
      headers: httpHeaders,
      body: rawText,
      formattedBody: formatRawEnvelopeFallback(rawText, httpHeaders),
      diagnosis: diagnoseError(httpStatus, rawText),
    };
  }

  const effectiveStatus = parsed.status ?? httpStatus;
  const headers = parsed.headers && typeof parsed.headers === 'object' ? parsed.headers : httpHeaders;
  const bodyText = formatEnvelopePayload(parsed);
  const contentType = headers['content-type'] ?? httpHeaders['content-type'] ?? '';
  const formattedBody = formatResponseBody(bodyText, contentType);

  return {
    status: effectiveStatus,
    latencyMs,
    headers,
    body: bodyText,
    formattedBody,
    diagnosis: diagnoseError(effectiveStatus, bodyText),
  };
}

function buildInvokeServicePayload(
  spec: ExplorerServiceSpec,
  bundle: SmithyModelBundle | undefined,
  selectedOp: ExplorerOperation,
) {
  return {
    serviceShapeId:
      bundle?.serviceShapeId ?? `com.amazonaws.${spec.endpointPrefix}#${spec.serviceId}`,
    serviceId: spec.serviceId,
    endpointPrefix: spec.endpointPrefix,
    protocol: spec.protocol,
    ...(bundle?.version ? { version: bundle.version } : {}),
    operations: [
      bundle?.operations.find((op) => op.name === selectedOp.name) ?? {
        name: selectedOp.name,
        http: { method: selectedOp.method, uri: selectedOp.uri },
      },
    ],
    shapes: bundle?.shapes ?? {},
  };
}

export function ApiExplorer({
  serviceId,
  operation: initialOperation,
  port,
  region,
  onReplay,
}: ApiExplorerProps) {
  const [loaded, setLoaded] = useState<LoadedExplorerSpec>(() => ({
    spec: getFallbackOperationsForService(serviceId),
    source: 'fallback',
  }));
  const [loadingModel, setLoadingModel] = useState(false);
  const spec = loaded.spec;
  const [search, setSearch] = useState('');
  const [selectedOpName, setSelectedOpName] = useState<string>(
    initialOperation && spec.operations.some((op) => op.name === initialOperation)
      ? initialOperation
      : spec.operations[0]?.name ?? '',
  );
  const [mode, setMode] = useState<PayloadMode>('form');
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [jsonText, setJsonText] = useState('{}');
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [invoking, setInvoking] = useState(false);
  const [response, setResponse] = useState<ExplorerResponse | null>(null);
  const [history, setHistory] = useState<ExplorerHistoryEntry[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    setLoaded({
      spec: getFallbackOperationsForService(serviceId),
      source: 'fallback',
    });
    setLoadingModel(true);

    fetchServiceModelSpec(serviceId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setLoaded(result);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingModel(false);
        }
      });

    return () => controller.abort();
  }, [serviceId]);

  const filteredOps = useMemo(
    () => filterOperations(spec.operations, search),
    [spec.operations, search],
  );

  const selectedOp = useMemo(
    () => spec.operations.find((op) => op.name === selectedOpName) ?? spec.operations[0],
    [spec.operations, selectedOpName],
  );

  useEffect(() => {
    if (initialOperation && spec.operations.some((op) => op.name === initialOperation)) {
      setSelectedOpName(initialOperation);
    } else if (!spec.operations.some((op) => op.name === selectedOpName)) {
      setSelectedOpName(spec.operations[0]?.name ?? '');
    }
  }, [initialOperation, spec.operations, selectedOpName]);

  useEffect(() => {
    if (!selectedOp) return;
    const defaults = buildDefaultInput(selectedOp);
    setFormValues(defaults);
    setJsonText('{}');
    setValidationErrors([]);
  }, [selectedOp]);

  async function handleInvoke() {
    if (!selectedOp) return;
    let parsedInput: Record<string, unknown> = {};
    try {
      parsedInput =
        mode === 'json'
          ? (JSON.parse(jsonText.trim() || '{}') as Record<string, unknown>)
          : buildTypedInput(selectedOp, formValues);
    } catch (err) {
      setValidationErrors([
        err instanceof Error ? `Invalid JSON: ${err.message}` : 'Invalid JSON payload.',
      ]);
      return;
    }

    const errors = validateOperationInput(selectedOp, parsedInput);
    if (errors.length > 0) {
      setValidationErrors(errors);
      return;
    }

    setValidationErrors([]);
    setInvoking(true);
    const startedAt = performance.now();

    try {
      const res = await fetch('/api/proxy/invoke', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          port,
          region,
          operationName: selectedOp.name,
          input: parsedInput,
          service: buildInvokeServicePayload(spec, loaded.bundle, selectedOp),
        }),
      });

      const latencyMs = Math.round(performance.now() - startedAt);
      const rawText = await res.text();
      const headersObj: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headersObj[key] = value;
      });
      const unwrapped = unwrapProxyInvokeResponse(res.status, rawText, headersObj, latencyMs);
      setResponse(unwrapped);

      const entry: ExplorerHistoryEntry = {
        id: `${Date.now()}-${selectedOp.name}`,
        serviceId: spec.serviceId,
        operation: selectedOp.name,
        status: unwrapped.status,
        latencyMs,
        timestamp: new Date().toISOString(),
        input: parsedInput,
      };
      setHistory((prev) => [entry, ...prev].slice(0, 20));
    } catch (err) {
      const latencyMs = Math.round(performance.now() - startedAt);
      const message = err instanceof Error ? err.message : String(err);
      setResponse({
        status: 502,
        latencyMs,
        headers: {},
        body: message,
        formattedBody: message,
        diagnosis: diagnoseError(502, message),
      });
    } finally {
      setInvoking(false);
    }
  }

  function handleReplay(entry: ExplorerHistoryEntry) {
    setSelectedOpName(entry.operation);
    setMode('json');
    setJsonText(JSON.stringify(entry.input, null, 2));
    onReplay?.(entry);
  }

  return (
    <section className="api-explorer" aria-label="Universal Smithy API Explorer">
      <header className="api-explorer__toolbar">
        <span className="api-explorer__service-badge">{spec.serviceId}</span>
        <span className="api-explorer__meta">
          <span>{spec.protocol}</span>
          <span>•</span>
          <span>{region}</span>
          <span>•</span>
          <span>127.0.0.1:{port}</span>
          <span>•</span>
          <span>
            {loadingModel
              ? 'Loading model...'
              : loaded.source === 'model'
                ? 'Smithy model'
                : 'Built-in fallback'}
          </span>
        </span>
        <div className="api-explorer__spacer" />
        <div className="api-explorer__mode-toggle" role="group" aria-label="Payload mode">
          <button
            type="button"
            className={`api-explorer__mode-btn ${mode === 'form' ? 'api-explorer__mode-btn--active' : ''}`}
            onClick={() => setMode('form')}
          >
            Form
          </button>
          <button
            type="button"
            className={`api-explorer__mode-btn ${mode === 'json' ? 'api-explorer__mode-btn--active' : ''}`}
            onClick={() => setMode('json')}
          >
            JSON
          </button>
        </div>
      </header>

      <div className="api-explorer__grid">
        <aside className="api-explorer__panel">
          <div className="api-explorer__panel-header">
            <span>
              <ListFilter size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
              Operations ({filteredOps.length})
            </span>
          </div>
          <div className="api-explorer__panel-body">
            <input
              type="search"
              className="api-explorer__search"
              placeholder="Filter operations..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Filter operations"
            />
            <ul className="api-explorer__op-list">
              {filteredOps.map((op) => (
                <li key={op.name}>
                  <button
                    type="button"
                    className={`api-explorer__op-item ${selectedOp?.name === op.name ? 'api-explorer__op-item--active' : ''}`}
                    onClick={() => setSelectedOpName(op.name)}
                  >
                    <span>{op.name}</span>
                    <span className="api-explorer__method">{op.method}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        <div className="api-explorer__panel">
          <div className="api-explorer__panel-header">
            <span>
              <Code2 size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
              {selectedOp ? `${selectedOp.name} (${selectedOp.method} ${selectedOp.uri})` : 'Request'}
            </span>
          </div>
          <div className="api-explorer__panel-body">
            {selectedOp?.description && (
              <p className="api-explorer__help" style={{ marginTop: 0, marginBottom: 12 }}>
                {selectedOp.description}
              </p>
            )}

            {validationErrors.length > 0 && (
              <div className="api-explorer__diagnosis" role="alert">
                {validationErrors.map((err) => (
                  <div key={err}>{err}</div>
                ))}
              </div>
            )}

            {mode === 'form' ? (
              selectedOp && selectedOp.fields.length > 0 ? (
                selectedOp.fields.map((field) => (
                  <div className="api-explorer__field" key={field.name}>
                    <label className="api-explorer__label" htmlFor={`ae-field-${field.name}`}>
                      <span>{field.name}</span>
                      {field.required && <span className="api-explorer__required">*required</span>}
                    </label>
                    {field.type === 'json' ? (
                      <textarea
                        id={`ae-field-${field.name}`}
                        className="api-explorer__textarea"
                        value={formValues[field.name] ?? ''}
                        onChange={(e) =>
                          setFormValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                        }
                        placeholder="{}"
                      />
                    ) : field.type === 'boolean' ? (
                      <select
                        id={`ae-field-${field.name}`}
                        className="api-explorer__select"
                        value={formValues[field.name] ?? ''}
                        onChange={(e) =>
                          setFormValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                        }
                      >
                        <option value="">Unset</option>
                        <option value="true">true</option>
                        <option value="false">false</option>
                      </select>
                    ) : (
                      <input
                        id={`ae-field-${field.name}`}
                        type={field.type === 'number' ? 'number' : 'text'}
                        className="api-explorer__input"
                        value={formValues[field.name] ?? ''}
                        onChange={(e) =>
                          setFormValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                        }
                        placeholder={field.description ?? field.name}
                      />
                    )}
                    {field.description && (
                      <span className="api-explorer__help">{field.description}</span>
                    )}
                  </div>
                ))
              ) : (
                <p className="api-explorer__help">
                  This operation takes no required input fields. Click Invoke to send a SigV4-signed request.
                </p>
              )
            ) : (
              <div className="api-explorer__field">
                <label className="api-explorer__label" htmlFor="ae-json-editor">
                  Raw JSON Input
                </label>
                <textarea
                  id="ae-json-editor"
                  className="api-explorer__textarea"
                  value={jsonText}
                  onChange={(e) => setJsonText(e.target.value)}
                  spellCheck={false}
                />
              </div>
            )}
          </div>
          <div className="api-explorer__actions">
            <button
              type="button"
              className="api-explorer__btn api-explorer__btn--primary"
              onClick={handleInvoke}
              disabled={invoking || !selectedOp}
            >
              <Play size={14} />
              {invoking ? 'Invoking...' : 'Invoke'}
            </button>
            <button
              type="button"
              className="api-explorer__btn"
              onClick={() => {
                if (selectedOp) setFormValues(buildDefaultInput(selectedOp));
                setJsonText('{}');
                setValidationErrors([]);
              }}
            >
              <RotateCcw size={14} />
              Reset
            </button>
          </div>
        </div>

        <div className="api-explorer__panel">
          <div className="api-explorer__panel-header">
            <span>Response Inspector</span>
            {response && (
              <span className={`api-explorer__status ${getStatusClass(response.status)}`}>
                HTTP {response.status} • {response.latencyMs}ms
              </span>
            )}
          </div>
          <div className="api-explorer__panel-body">
            {!response ? (
              <p className="api-explorer__help">
                No response yet. Select an operation and click Invoke to inspect status, headers, and formatted payload.
              </p>
            ) : (
              <>
                {response.diagnosis && (
                  <div className="api-explorer__diagnosis">
                    <AlertTriangle size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
                    {response.diagnosis}
                  </div>
                )}

                {Object.keys(response.headers).length > 0 && (
                  <dl className="api-explorer__headers">
                    {Object.entries(response.headers).map(([key, value]) => (
                      <div key={key} style={{ display: 'contents' }}>
                        <dt>{key}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}

                <pre className="api-explorer__code">{response.formattedBody || '(empty body)'}</pre>
              </>
            )}

            {history.length > 0 && (
              <div style={{ marginTop: 16 }}>
                <div
                  className="api-explorer__label"
                  style={{ marginBottom: 8, color: 'var(--ink-secondary)' }}
                >
                  <Clock size={12} />
                  <span>Recent Requests ({history.length})</span>
                </div>
                <ul className="api-explorer__history">
                  {history.map((entry) => (
                    <li key={entry.id}>
                      <button
                        type="button"
                        className="api-explorer__history-item"
                        onClick={() => handleReplay(entry)}
                      >
                        <span>{entry.operation}</span>
                        <span>
                          {entry.status} • {entry.latencyMs}ms
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
