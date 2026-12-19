import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Database,
  Download,
  File,
  Folder,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import './s3-console.css';

export interface S3ConsoleProps {
  port: number;
  region: string;
}

export interface S3Bucket {
  name: string;
  creationDate: string;
}

export interface S3Object {
  key: string;
  size: number;
  lastModified: string;
  etag: string;
}

export interface S3ListObjectsResult {
  prefixes: string[];
  objects: S3Object[];
  isTruncated: boolean;
}

interface RawProxyResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  bodyEncoding: 'utf8' | 'base64';
}

interface ObjectInspectorState {
  key: string;
  contentType: string;
  contentLength: string;
  etag: string;
  lastModified: string;
  preview: string | null;
  previewNote: string | null;
  loading: boolean;
}

type ConfirmAction =
  | { kind: 'delete-bucket'; bucket: string }
  | { kind: 'delete-object'; bucket: string; key: string };

const DEFAULT_CREDS = { accessKeyId: 'test', secretAccessKey: 'test' };
const MAX_PREVIEW_BYTES = 128 * 1024;

function extractTagValue(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`);
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function parseListBucketsXml(xml: string): S3Bucket[] {
  const buckets: S3Bucket[] = [];
  const bucketRe = /<Bucket(?:\s[^>]*)?>([\s\S]*?)<\/Bucket>/g;
  let match: RegExpExecArray | null;
  while ((match = bucketRe.exec(xml)) !== null) {
    const name = extractTagValue(match[1], 'Name');
    if (name) {
      buckets.push({
        name,
        creationDate: extractTagValue(match[1], 'CreationDate'),
      });
    }
  }
  return buckets;
}

export function parseListObjectsV2Xml(xml: string): S3ListObjectsResult {
  const prefixes: string[] = [];
  const prefixRe = /<CommonPrefixes(?:\s[^>]*)?>([\s\S]*?)<\/CommonPrefixes>/g;
  let match: RegExpExecArray | null;
  while ((match = prefixRe.exec(xml)) !== null) {
    const prefix = extractTagValue(match[1], 'Prefix');
    if (prefix) prefixes.push(prefix);
  }

  const objects: S3Object[] = [];
  const contentRe = /<Contents(?:\s[^>]*)?>([\s\S]*?)<\/Contents>/g;
  while ((match = contentRe.exec(xml)) !== null) {
    const block = match[1];
    const key = extractTagValue(block, 'Key');
    if (!key) continue;
    const sizeText = extractTagValue(block, 'Size');
    objects.push({
      key,
      size: Number.isFinite(Number(sizeText)) ? Number(sizeText) : 0,
      lastModified: extractTagValue(block, 'LastModified'),
      etag: extractTagValue(block, 'ETag').replace(/^"|"$/g, ''),
    });
  }

  const isTruncated = extractTagValue(xml, 'IsTruncated') === 'true';
  return { prefixes, objects, isTruncated };
}

export function parseS3ErrorXml(xml: string): { code?: string; message?: string } {
  const code = extractTagValue(xml, 'Code') || undefined;
  const message = extractTagValue(xml, 'Message') || undefined;
  return { code, message };
}

export function encodeS3Key(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function buildS3Path(bucket: string, key?: string): string {
  const encodedBucket = encodeURIComponent(bucket);
  if (!key) return `/${encodedBucket}`;
  return `/${encodedBucket}/${encodeS3Key(key)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unitIndex]}`;
}

export function isTextContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  if (!lower) return true;
  if (lower.startsWith('text/')) return true;
  return (
    lower.includes('json') ||
    lower.includes('xml') ||
    lower.includes('javascript') ||
    lower.includes('yaml') ||
    lower.includes('x-www-form-urlencoded') ||
    lower.includes('svg')
  );
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBlob(base64: string, contentType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: contentType || 'application/octet-stream' });
}

function formatDate(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function S3Console({ port, region }: S3ConsoleProps) {
  const [buckets, setBuckets] = useState<S3Bucket[]>([]);
  const [selectedBucket, setSelectedBucket] = useState<string | null>(null);
  const [prefix, setPrefix] = useState('');
  const [prefixes, setPrefixes] = useState<string[]>([]);
  const [objects, setObjects] = useState<S3Object[]>([]);
  const [loadingBuckets, setLoadingBuckets] = useState(false);
  const [loadingObjects, setLoadingObjects] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inspector, setInspector] = useState<ObjectInspectorState | null>(null);
  const [newBucketName, setNewBucketName] = useState('');
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [isUploadDragOver, setIsUploadDragOver] = useState(false);
  const [dropTargetBucket, setDropTargetBucket] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const createDialogRef = useRef<HTMLDialogElement>(null);
  const confirmDialogRef = useRef<HTMLDialogElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const s3Request = useCallback(
    async (req: {
      method: string;
      path: string;
      query?: Record<string, string>;
      headers?: Record<string, string>;
      body?: string;
      bodyEncoding?: 'utf8' | 'base64';
    }): Promise<RawProxyResponse> => {
      const res = await fetch('/api/proxy/raw', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          port,
          method: req.method,
          path: req.path,
          query: req.query,
          headers: req.headers,
          body: req.body,
          bodyEncoding: req.bodyEncoding,
          sigv4: {
            service: 's3',
            region,
            credentials: DEFAULT_CREDS,
          },
        }),
      });

      const payload = (await res.json()) as RawProxyResponse & { message?: string };
      if (!res.ok) {
        throw new Error(payload.message ?? `Proxy HTTP ${res.status}`);
      }
      return payload;
    },
    [port, region],
  );

  const formatHttpError = (resp: RawProxyResponse, fallback: string): string => {
    const parsed = resp.bodyEncoding === 'utf8' ? parseS3ErrorXml(resp.body) : {};
    if (parsed.code || parsed.message) {
      return `${parsed.code ?? `HTTP ${resp.status}`}: ${parsed.message ?? fallback}`;
    }
    return `${fallback} (HTTP ${resp.status})`;
  };

  const loadBuckets = useCallback(async () => {
    setLoadingBuckets(true);
    setError(null);
    try {
      const resp = await s3Request({ method: 'GET', path: '/' });
      if (resp.status >= 400) {
        throw new Error(formatHttpError(resp, 'Failed to list buckets'));
      }
      const next = parseListBucketsXml(resp.body);
      setBuckets(next);
      setSelectedBucket((prev) => {
        if (prev && next.some((b) => b.name === prev)) return prev;
        return next[0]?.name ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingBuckets(false);
    }
  }, [s3Request]);

  const loadObjects = useCallback(
    async (bucket: string, currentPrefix: string) => {
      setLoadingObjects(true);
      setError(null);
      try {
        const query: Record<string, string> = {
          'list-type': '2',
          delimiter: '/',
        };
        if (currentPrefix) {
          query.prefix = currentPrefix;
        }
        const resp = await s3Request({
          method: 'GET',
          path: buildS3Path(bucket),
          query,
        });
        if (resp.status >= 400) {
          throw new Error(formatHttpError(resp, `Failed to list objects in ${bucket}`));
        }
        const parsed = parseListObjectsV2Xml(resp.body);
        setPrefixes(parsed.prefixes);
        setObjects(parsed.objects.filter((obj) => obj.key !== currentPrefix));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingObjects(false);
      }
    },
    [s3Request],
  );

  useEffect(() => {
    void loadBuckets();
  }, [loadBuckets]);

  useEffect(() => {
    if (!selectedBucket) {
      setPrefixes([]);
      setObjects([]);
      return;
    }
    void loadObjects(selectedBucket, prefix);
  }, [selectedBucket, prefix, loadObjects]);

  useEffect(() => {
    const dialog = confirmDialogRef.current;
    if (!dialog) return;
    if (confirmAction && !dialog.open) {
      dialog.showModal();
    } else if (!confirmAction && dialog.open) {
      dialog.close();
    }
  }, [confirmAction]);

  const openCreateBucketDialog = () => {
    setNewBucketName('');
    createDialogRef.current?.showModal();
  };

  const handleCreateBucket = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newBucketName.trim();
    if (!trimmed) return;
    setError(null);
    setNotice(null);
    try {
      const resp = await s3Request({
        method: 'PUT',
        path: buildS3Path(trimmed),
      });
      if (resp.status >= 400) {
        throw new Error(formatHttpError(resp, `Failed to create bucket ${trimmed}`));
      }
      createDialogRef.current?.close();
      setNotice(`Created bucket "${trimmed}"`);
      await loadBuckets();
      setSelectedBucket(trimmed);
      setPrefix('');
      setInspector(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirm = async () => {
    if (!confirmAction) return;
    const action = confirmAction;
    setConfirmAction(null);
    setError(null);
    setNotice(null);
    try {
      if (action.kind === 'delete-bucket') {
        const resp = await s3Request({
          method: 'DELETE',
          path: buildS3Path(action.bucket),
        });
        if (resp.status >= 400) {
          throw new Error(formatHttpError(resp, `Failed to delete bucket ${action.bucket}`));
        }
        setNotice(`Deleted bucket "${action.bucket}"`);
        if (selectedBucket === action.bucket) {
          setSelectedBucket(null);
          setPrefix('');
          setInspector(null);
        }
        await loadBuckets();
      } else {
        const resp = await s3Request({
          method: 'DELETE',
          path: buildS3Path(action.bucket, action.key),
        });
        if (resp.status >= 400) {
          throw new Error(formatHttpError(resp, `Failed to delete object ${action.key}`));
        }
        setNotice(`Deleted "${action.key}"`);
        if (inspector?.key === action.key) {
          setInspector(null);
        }
        await loadObjects(action.bucket, prefix);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!selectedBucket || !fileList || fileList.length === 0) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const files = Array.from(fileList);
      for (const file of files) {
        const key = `${prefix}${file.name}`;
        const buffer = await file.arrayBuffer();
        const resp = await s3Request({
          method: 'PUT',
          path: buildS3Path(selectedBucket, key),
          headers: {
            'content-type': file.type || 'application/octet-stream',
          },
          body: arrayBufferToBase64(buffer),
          bodyEncoding: 'base64',
        });
        if (resp.status >= 400) {
          throw new Error(formatHttpError(resp, `Failed to upload ${file.name}`));
        }
      }
      setNotice(
        `Uploaded ${files.length} ${files.length === 1 ? 'object' : 'objects'} to ${selectedBucket}`,
      );
      await loadObjects(selectedBucket, prefix);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleInspectObject = async (obj: S3Object) => {
    if (!selectedBucket) return;
    setInspector({
      key: obj.key,
      contentType: '—',
      contentLength: formatBytes(obj.size),
      etag: obj.etag || '—',
      lastModified: formatDate(obj.lastModified),
      preview: null,
      previewNote: null,
      loading: true,
    });
    try {
      const head = await s3Request({
        method: 'HEAD',
        path: buildS3Path(selectedBucket, obj.key),
      });
      if (head.status >= 400) {
        throw new Error(formatHttpError(head, `Failed to inspect ${obj.key}`));
      }
      const contentType = head.headers['content-type'] ?? 'application/octet-stream';
      const contentLength = head.headers['content-length']
        ? formatBytes(Number(head.headers['content-length']))
        : formatBytes(obj.size);
      const etag = (head.headers['etag'] ?? obj.etag).replace(/^"|"$/g, '') || '—';
      const lastModified = formatDate(head.headers['last-modified'] ?? obj.lastModified);

      let preview: string | null = null;
      let previewNote: string | null = null;

      if (obj.size > MAX_PREVIEW_BYTES) {
        previewNote = `Object exceeds ${formatBytes(MAX_PREVIEW_BYTES)} preview limit. Download to view.`;
      } else if (!isTextContentType(contentType)) {
        previewNote = `Binary content (${contentType}). Download to view.`;
      } else {
        const getResp = await s3Request({
          method: 'GET',
          path: buildS3Path(selectedBucket, obj.key),
        });
        if (getResp.status >= 400) {
          previewNote = formatHttpError(getResp, 'Failed to fetch object content');
        } else if (getResp.bodyEncoding === 'base64') {
          previewNote = 'Binary response body. Download to view.';
        } else {
          preview = getResp.body;
        }
      }

      setInspector({
        key: obj.key,
        contentType,
        contentLength,
        etag,
        lastModified,
        preview,
        previewNote,
        loading: false,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setInspector((prev) => (prev ? { ...prev, loading: false } : null));
    }
  };

  const handleDownloadObject = async (key: string) => {
    if (!selectedBucket) return;
    setError(null);
    try {
      const resp = await s3Request({
        method: 'GET',
        path: buildS3Path(selectedBucket, key),
      });
      if (resp.status >= 400) {
        throw new Error(formatHttpError(resp, `Failed to download ${key}`));
      }
      const contentType = resp.headers['content-type'] ?? 'application/octet-stream';
      const blob =
        resp.bodyEncoding === 'base64'
          ? base64ToBlob(resp.body, contentType)
          : new Blob([resp.body], { type: contentType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = key.split('/').pop() || key;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyObject = async (srcBucket: string, key: string, destBucket: string) => {
    if (srcBucket === destBucket) return;
    setError(null);
    setNotice(null);
    try {
      const resp = await s3Request({
        method: 'PUT',
        path: buildS3Path(destBucket, key),
        headers: {
          'x-amz-copy-source': buildS3Path(srcBucket, key),
        },
      });
      if (resp.status >= 400) {
        throw new Error(formatHttpError(resp, `Failed to copy ${key} to ${destBucket}`));
      }
      setNotice(`Copied "${key}" from ${srcBucket} to ${destBucket}`);
      if (selectedBucket === destBucket) {
        await loadObjects(destBucket, prefix);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const prefixSegments = prefix.split('/').filter(Boolean);

  return (
    <section className="s3-console" aria-label="S3 Interactive Console">
      <header className="s3-header">
        <div className="s3-title-group">
          <Database size={18} aria-hidden="true" />
          <h2 className="s3-title">S3 Object Storage</h2>
          <span className="s3-badge">{region}</span>
          <span className="s3-badge">:{port}</span>
        </div>
        <div className="s3-actions">
          <button
            type="button"
            className="s3-btn"
            onClick={() => {
              void loadBuckets();
              if (selectedBucket) void loadObjects(selectedBucket, prefix);
            }}
            disabled={loadingBuckets || loadingObjects}
          >
            <RefreshCw size={13} aria-hidden="true" />
            Refresh
          </button>
          <button type="button" className="s3-btn s3-btn-primary" onClick={openCreateBucketDialog}>
            <Plus size={13} aria-hidden="true" />
            Create bucket
          </button>
        </div>
      </header>

      {error && (
        <div className="s3-banner s3-banner-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="s3-btn s3-btn-icon"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {notice && (
        <div className="s3-banner s3-banner-ok" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="s3-btn s3-btn-icon"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notice"
          >
            <X size={12} />
          </button>
        </div>
      )}

      <div className="s3-layout">
        <aside className="s3-panel" aria-label="Buckets">
          <div className="s3-panel-header">
            <span>Buckets ({buckets.length})</span>
          </div>
          {buckets.length === 0 ? (
            <div className="s3-empty">
              {loadingBuckets ? 'Loading buckets…' : 'No buckets found. Create one to start.'}
            </div>
          ) : (
            <ul className="s3-bucket-list">
              {buckets.map((bucket) => {
                const isSelected = bucket.name === selectedBucket;
                const isDropTarget = bucket.name === dropTargetBucket;
                return (
                  <li
                    key={bucket.name}
                    className={`s3-bucket-item${isSelected ? ' is-selected' : ''}${
                      isDropTarget ? ' is-drop-target' : ''
                    }`}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('application/x-s3-object')) {
                        e.preventDefault();
                        setDropTargetBucket(bucket.name);
                      }
                    }}
                    onDragLeave={() => {
                      if (dropTargetBucket === bucket.name) setDropTargetBucket(null);
                    }}
                    onDrop={(e) => {
                      setDropTargetBucket(null);
                      const raw = e.dataTransfer.getData('application/x-s3-object');
                      if (!raw) return;
                      e.preventDefault();
                      const parsed = JSON.parse(raw) as { bucket: string; key: string };
                      void handleCopyObject(parsed.bucket, parsed.key, bucket.name);
                    }}
                  >
                    <button
                      type="button"
                      className="s3-bucket-select"
                      onClick={() => {
                        setSelectedBucket(bucket.name);
                        setPrefix('');
                        setInspector(null);
                      }}
                      title={`Drop an object here to copy to ${bucket.name}`}
                    >
                      <Database size={13} aria-hidden="true" />
                      <span className="s3-bucket-name">{bucket.name}</span>
                    </button>
                    <button
                      type="button"
                      className="s3-btn s3-btn-danger s3-btn-icon"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmAction({ kind: 'delete-bucket', bucket: bucket.name });
                      }}
                      aria-label={`Delete bucket ${bucket.name}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <div className="s3-panel">
          <div className="s3-panel-header">
            <span>{selectedBucket ? `Objects — s3://${selectedBucket}/${prefix}` : 'Objects'}</span>
            {selectedBucket && (
              <span className="s3-mono">
                {prefixes.length + objects.length} item{prefixes.length + objects.length === 1 ? '' : 's'}
              </span>
            )}
          </div>

          {!selectedBucket ? (
            <div className="s3-empty">Select a bucket on the left to browse or upload objects.</div>
          ) : (
            <div className="s3-main-body">
              <nav className="s3-breadcrumbs" aria-label="Object prefix path">
                <button
                  type="button"
                  className="s3-crumb-btn"
                  onClick={() => {
                    setPrefix('');
                    setInspector(null);
                  }}
                >
                  {selectedBucket}
                </button>
                {prefixSegments.map((segment, index) => {
                  const nextPrefix = `${prefixSegments.slice(0, index + 1).join('/')}/`;
                  return (
                    <span key={nextPrefix}>
                      /
                      <button
                        type="button"
                        className="s3-crumb-btn"
                        onClick={() => {
                          setPrefix(nextPrefix);
                          setInspector(null);
                        }}
                      >
                        {segment}
                      </button>
                    </span>
                  );
                })}
              </nav>

              <div
                className={`s3-dropzone${isUploadDragOver ? ' is-dragover' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    setIsUploadDragOver(true);
                  }
                }}
                onDragLeave={() => setIsUploadDragOver(false)}
                onDrop={(e) => {
                  setIsUploadDragOver(false);
                  if (e.dataTransfer.files?.length) {
                    e.preventDefault();
                    void handleUploadFiles(e.dataTransfer.files);
                  }
                }}
              >
                <div className="s3-dropzone-label">
                  <Upload size={14} aria-hidden="true" />
                  <span>
                    {uploading
                      ? 'Uploading…'
                      : `Drop files here to PutObject into ${selectedBucket}/${prefix}, or click to browse`}
                  </span>
                </div>
                <span className="s3-mono">Tip: drag object rows onto another bucket to copy</span>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="s3-sr-only"
                  onChange={(e) => void handleUploadFiles(e.target.files)}
                />
              </div>

              <div className="s3-table-wrap">
                {loadingObjects ? (
                  <div className="s3-empty">Loading objects…</div>
                ) : prefixes.length === 0 && objects.length === 0 ? (
                  <div className="s3-empty">No objects under this prefix.</div>
                ) : (
                  <table className="s3-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Size</th>
                        <th>Last Modified</th>
                        <th>ETag</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {prefixes.map((p) => {
                        const label = p.slice(prefix.length);
                        return (
                          <tr key={p}>
                            <td>
                              <button
                                type="button"
                                className="s3-key-btn"
                                onClick={() => {
                                  setPrefix(p);
                                  setInspector(null);
                                }}
                              >
                                <Folder size={13} aria-hidden="true" />
                                {label}
                              </button>
                            </td>
                            <td className="s3-mono">—</td>
                            <td className="s3-mono">—</td>
                            <td className="s3-mono">—</td>
                            <td />
                          </tr>
                        );
                      })}
                      {objects.map((obj) => {
                        const displayName = obj.key.slice(prefix.length) || obj.key;
                        const isSelected = inspector?.key === obj.key;
                        return (
                          <tr
                            key={obj.key}
                            draggable
                            className={`s3-row-draggable${isSelected ? ' is-selected' : ''}`}
                            onDragStart={(e) => {
                              e.dataTransfer.setData(
                                'application/x-s3-object',
                                JSON.stringify({ bucket: selectedBucket, key: obj.key }),
                              );
                              e.dataTransfer.effectAllowed = 'copy';
                            }}
                          >
                            <td>
                              <button
                                type="button"
                                className="s3-key-btn"
                                onClick={() => void handleInspectObject(obj)}
                              >
                                <File size={13} aria-hidden="true" />
                                {displayName}
                              </button>
                            </td>
                            <td className="s3-mono">{formatBytes(obj.size)}</td>
                            <td className="s3-mono">{formatDate(obj.lastModified)}</td>
                            <td className="s3-mono">{obj.etag ? obj.etag.slice(0, 12) : '—'}</td>
                            <td>
                              <div className="s3-row-actions">
                                <button
                                  type="button"
                                  className="s3-btn s3-btn-icon"
                                  onClick={() => void handleDownloadObject(obj.key)}
                                  aria-label={`Download ${obj.key}`}
                                >
                                  <Download size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="s3-btn s3-btn-danger s3-btn-icon"
                                  onClick={() =>
                                    setConfirmAction({
                                      kind: 'delete-object',
                                      bucket: selectedBucket,
                                      key: obj.key,
                                    })
                                  }
                                  aria-label={`Delete ${obj.key}`}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {inspector && (
                <div className="s3-inspector" aria-label="Object inspector">
                  <div className="s3-inspector-header">
                    <span className="s3-mono">{inspector.key}</span>
                    <div className="s3-actions">
                      <button
                        type="button"
                        className="s3-btn"
                        onClick={() => void handleDownloadObject(inspector.key)}
                      >
                        <Download size={12} aria-hidden="true" />
                        Download
                      </button>
                      <button
                        type="button"
                        className="s3-btn s3-btn-icon"
                        onClick={() => setInspector(null)}
                        aria-label="Close inspector"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                  <div className="s3-inspector-meta">
                    <div>
                      <div className="s3-meta-label">Content-Type</div>
                      <div className="s3-meta-value">{inspector.contentType}</div>
                    </div>
                    <div>
                      <div className="s3-meta-label">Size</div>
                      <div className="s3-meta-value">{inspector.contentLength}</div>
                    </div>
                    <div>
                      <div className="s3-meta-label">ETag</div>
                      <div className="s3-meta-value">{inspector.etag}</div>
                    </div>
                    <div>
                      <div className="s3-meta-label">Last Modified</div>
                      <div className="s3-meta-value">{inspector.lastModified}</div>
                    </div>
                  </div>
                  {inspector.loading ? (
                    <div className="s3-empty">Loading object metadata &amp; preview…</div>
                  ) : inspector.preview !== null ? (
                    <pre className="s3-preview">{inspector.preview}</pre>
                  ) : inspector.previewNote ? (
                    <div className="s3-empty">{inspector.previewNote}</div>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <dialog ref={createDialogRef} className="s3-dialog">
        <form className="s3-dialog-inner" onSubmit={(e) => void handleCreateBucket(e)}>
          <h3 className="s3-dialog-title">Create S3 Bucket</h3>
          <p className="s3-dialog-text">
            Enter a bucket name to create in <code>{region}</code>.
          </p>
          <input
            type="text"
            className="s3-input"
            placeholder="my-local-bucket"
            value={newBucketName}
            onChange={(e) => setNewBucketName(e.target.value)}
            required
          />
          <div className="s3-dialog-actions">
            <button
              type="button"
              className="s3-btn"
              onClick={() => createDialogRef.current?.close()}
            >
              Cancel
            </button>
            <button type="submit" className="s3-btn s3-btn-primary">
              Create
            </button>
          </div>
        </form>
      </dialog>

      <dialog
        ref={confirmDialogRef}
        className="s3-dialog"
        onCancel={(e) => {
          e.preventDefault();
          setConfirmAction(null);
        }}
      >
        <div className="s3-dialog-inner">
          <h3 className="s3-dialog-title">
            {confirmAction?.kind === 'delete-bucket' ? 'Delete bucket?' : 'Delete object?'}
          </h3>
          <p className="s3-dialog-text">
            {confirmAction?.kind === 'delete-bucket'
              ? `Permanently delete bucket "${confirmAction.bucket}"? This cannot be undone.`
              : confirmAction
                ? `Permanently delete "${confirmAction.key}" from "${confirmAction.bucket}"?`
                : ''}
          </p>
          <div className="s3-dialog-actions">
            <button type="button" className="s3-btn" onClick={() => setConfirmAction(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="s3-btn s3-btn-danger"
              onClick={() => void handleConfirm()}
            >
              Delete
            </button>
          </div>
        </div>
      </dialog>
    </section>
  );
}
