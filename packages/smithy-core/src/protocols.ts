import type { SupportedProtocol } from './index.js';
import type { ParsedOperation, ParsedServiceModel, SmithyMemberRef } from './model.js';
import { decodeCbor, encodeCbor } from './protocols/cbor.js';
import { parseXml, valueToXml } from './protocols/xml.js';

export interface SerializedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body?: Uint8Array | string;
}

export interface RawHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array | string;
}

export interface NormalizedAwsError {
  code: string;
  message: string;
  type?: string;
  requestId?: string;
  raw?: unknown;
}

export interface DeserializedResponse {
  ok: boolean;
  status: number;
  data?: unknown;
  error?: NormalizedAwsError;
  headers: Record<string, string>;
}

export interface SerializeOperationInput {
  protocol: SupportedProtocol;
  service: ParsedServiceModel;
  operation: ParsedOperation;
  input?: Record<string, unknown>;
}

function getServiceShortName(service: ParsedServiceModel): string {
  if (typeof service.serviceShapeId === 'string') {
    const hashIndex = service.serviceShapeId.indexOf('#');
    if (hashIndex >= 0) return service.serviceShapeId.slice(hashIndex + 1);
  }
  const targetPrefix = (service as { targetPrefix?: string }).targetPrefix;
  return typeof targetPrefix === 'string' && targetPrefix ? targetPrefix : service.serviceId;
}

function getInputMembers(
  service: ParsedServiceModel,
  operation: ParsedOperation,
): Record<string, SmithyMemberRef> {
  if (!operation.input) return {};
  const shape = service.shapes[operation.input];
  if (!shape || !('members' in shape) || !shape.members) return {};
  return shape.members;
}

function applyHttpBindings(
  operation: ParsedOperation,
  service: ParsedServiceModel,
  input: Record<string, unknown>,
): {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  bodyObj: Record<string, unknown>;
  hasPayload: boolean;
  payloadValue: unknown;
} {
  const method = operation.http?.method ?? 'POST';
  let path = operation.http?.uri ?? '/';
  const query: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const bodyObj: Record<string, unknown> = {};
  let hasPayload = false;
  let payloadValue: unknown;

  // Separate static query string from URI template if present
  const qIdx = path.indexOf('?');
  if (qIdx >= 0) {
    const staticQs = path.slice(qIdx + 1);
    path = path.slice(0, qIdx);
    const params = new URLSearchParams(staticQs);
    params.forEach((v, k) => {
      query[k] = v;
    });
  }

  const members = getInputMembers(service, operation);
  const consumed = new Set<string>();

  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    const member = members[key];
    const traits = member?.traits ?? {};

    if ('smithy.api#httpLabel' in traits) {
      consumed.add(key);
      const greedyPattern = `{${key}+}`;
      const plainPattern = `{${key}}`;
      if (path.includes(greedyPattern)) {
        path = path.replace(
          greedyPattern,
          String(value)
            .split('/')
            .map((s) => encodeURIComponent(s))
            .join('/'),
        );
      } else if (path.includes(plainPattern)) {
        path = path.replace(plainPattern, encodeURIComponent(String(value)));
      }
      continue;
    }

    if ('smithy.api#httpQuery' in traits) {
      consumed.add(key);
      const queryName = String(traits['smithy.api#httpQuery']);
      query[queryName] = String(value);
      continue;
    }

    if ('smithy.api#httpHeader' in traits) {
      consumed.add(key);
      const headerName = String(traits['smithy.api#httpHeader']).toLowerCase();
      headers[headerName] = String(value);
      continue;
    }

    if ('smithy.api#httpPayload' in traits) {
      consumed.add(key);
      hasPayload = true;
      payloadValue = value;
      continue;
    }

    if (!consumed.has(key)) {
      bodyObj[key] = value;
    }
  }

  return { method, path, query, headers, bodyObj, hasPayload, payloadValue };
}

function flattenQueryParams(
  target: URLSearchParams,
  prefix: string,
  value: unknown,
  ec2Mode: boolean,
): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      const idx = index + 1;
      const itemKey = ec2Mode ? `${prefix}.${idx}` : `${prefix}.member.${idx}`;
      flattenQueryParams(target, itemKey, item, ec2Mode);
    });
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const key = ec2Mode && k.length > 0 ? k[0].toUpperCase() + k.slice(1) : k;
      flattenQueryParams(target, prefix ? `${prefix}.${key}` : key, v, ec2Mode);
    }
    return;
  }
  target.set(prefix, String(value));
}

function responseBodyToString(body: Uint8Array | string): string {
  return typeof body === 'string' ? body : Buffer.from(body).toString('utf8');
}

function responseBodyToBytes(body: Uint8Array | string): Uint8Array {
  return typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
}

function lowercaseHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = v;
  }
  return out;
}

function extractRequestId(headers: Record<string, string>, parsed?: unknown): string | undefined {
  if (headers['x-amzn-requestid']) return headers['x-amzn-requestid'];
  if (headers['x-amz-request-id']) return headers['x-amz-request-id'];
  if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.RequestId === 'string') return rec.RequestId;
    if (rec.ErrorResponse && typeof rec.ErrorResponse === 'object') {
      const errResp = rec.ErrorResponse as Record<string, unknown>;
      if (typeof errResp.RequestId === 'string') return errResp.RequestId;
    }
  }
  return undefined;
}

function serializeRestJson1(
  service: ParsedServiceModel,
  operation: ParsedOperation,
  input: Record<string, unknown>,
): SerializedRequest {
  const { method, path, query, headers, bodyObj, hasPayload, payloadValue } =
    applyHttpBindings(operation, service, input);
  const outHeaders: Record<string, string> = { accept: 'application/json', ...headers };
  let body: Uint8Array | string | undefined;

  if (hasPayload) {
    if (payloadValue instanceof Uint8Array || typeof payloadValue === 'string') {
      body = payloadValue;
    } else {
      outHeaders['content-type'] = outHeaders['content-type'] ?? 'application/json';
      body = JSON.stringify(payloadValue);
    }
  } else if (
    (method !== 'GET' && method !== 'HEAD' && method !== 'DELETE') ||
    Object.keys(bodyObj).length > 0
  ) {
    outHeaders['content-type'] = outHeaders['content-type'] ?? 'application/json';
    body = JSON.stringify(bodyObj);
  }
  return { method, path, query, headers: outHeaders, body };
}

function serializeAwsJson(
  protocol: 'awsJson1_0' | 'awsJson1_1',
  serviceName: string,
  operation: ParsedOperation,
  input: Record<string, unknown>,
): SerializedRequest {
  const contentType =
    protocol === 'awsJson1_0' ? 'application/x-amz-json-1.0' : 'application/x-amz-json-1.1';
  return {
    method: 'POST',
    path: '/',
    query: {},
    headers: {
      'content-type': contentType,
      accept: contentType,
      'x-amz-target': `${serviceName}.${operation.name}`,
    },
    body: JSON.stringify(input),
  };
}

function serializeRestXml(
  service: ParsedServiceModel,
  operation: ParsedOperation,
  input: Record<string, unknown>,
): SerializedRequest {
  const { method, path, query, headers, bodyObj, hasPayload, payloadValue } =
    applyHttpBindings(operation, service, input);
  const outHeaders: Record<string, string> = { accept: 'application/xml', ...headers };
  let body: Uint8Array | string | undefined;

  if (hasPayload) {
    if (payloadValue instanceof Uint8Array || typeof payloadValue === 'string') {
      body = payloadValue;
    } else {
      outHeaders['content-type'] = outHeaders['content-type'] ?? 'application/xml';
      body = valueToXml(operation.name, payloadValue);
    }
  } else if (Object.keys(bodyObj).length > 0) {
    outHeaders['content-type'] = outHeaders['content-type'] ?? 'application/xml';
    body = valueToXml(operation.name, bodyObj);
  }
  return { method, path, query, headers: outHeaders, body };
}

function serializeQuery(
  protocol: 'awsQuery' | 'ec2Query',
  service: ParsedServiceModel,
  operation: ParsedOperation,
  input: Record<string, unknown>,
): SerializedRequest {
  const params = new URLSearchParams();
  params.set('Action', operation.name);
  if (service.version) {
    params.set('Version', service.version);
  }
  flattenQueryParams(params, '', input, protocol === 'ec2Query');
  return {
    method: 'POST',
    path: '/',
    query: {},
    headers: {
      'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
      accept: 'application/xml',
    },
    body: params.toString(),
  };
}

function serializeRpcv2Cbor(
  serviceName: string,
  operation: ParsedOperation,
  input: Record<string, unknown>,
): SerializedRequest {
  return {
    method: 'POST',
    path: `/service/${encodeURIComponent(serviceName)}/operation/${encodeURIComponent(operation.name)}`,
    query: {},
    headers: {
      'content-type': 'application/cbor',
      accept: 'application/cbor',
      'smithy-protocol': 'rpc-v2-cbor',
    },
    body: encodeCbor(input),
  };
}

/**
 * Serializes a Smithy operation invocation into an HTTP request according to
 * the specified AWS wire protocol.
 */
export function serializeOperation(args: SerializeOperationInput): SerializedRequest {
  const { protocol, service, operation } = args;
  const input = args.input ?? {};
  const serviceName = getServiceShortName(service);

  switch (protocol) {
    case 'restJson1':
      return serializeRestJson1(service, operation, input);
    case 'awsJson1_0':
    case 'awsJson1_1':
      return serializeAwsJson(protocol, serviceName, operation, input);
    case 'restXml':
      return serializeRestXml(service, operation, input);
    case 'awsQuery':
    case 'ec2Query':
      return serializeQuery(protocol, service, operation, input);
    case 'rpcv2Cbor':
      return serializeRpcv2Cbor(serviceName, operation, input);
    default: {
      const exhaustive: never = protocol;
      throw new Error(`Unsupported protocol: ${String(exhaustive)}`);
    }
  }
}

function deserializeJsonResponse(
  response: RawHttpResponse,
  headers: Record<string, string>,
  ok: boolean,
): DeserializedResponse {
  const text = responseBodyToString(response.body).trim();
  let parsed: unknown = {};
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (ok) {
    return { ok: true, status: response.status, data: parsed, headers };
  }

  const rec = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const headerErrorType = headers['x-amzn-errortype']?.split(':')[0];
  const bodyType = typeof rec.__type === 'string' ? rec.__type : undefined;
  const cleanBodyType = bodyType?.includes('#') ? bodyType.split('#')[1] : bodyType;
  const code =
    headerErrorType ??
    cleanBodyType ??
    (typeof rec.code === 'string' ? rec.code : undefined) ??
    `HTTP_${response.status}`;
  const message =
    (typeof rec.message === 'string' ? rec.message : undefined) ??
    (typeof rec.Message === 'string' ? rec.Message : undefined) ??
    (typeof parsed === 'string' ? parsed : code);

  return {
    ok: false,
    status: response.status,
    headers,
    error: {
      code,
      message,
      type: bodyType ?? headerErrorType,
      requestId: extractRequestId(headers, parsed),
      raw: parsed,
    },
  };
}

function unwrapXmlSuccess(
  protocol: 'restXml' | 'awsQuery' | 'ec2Query',
  operation: ParsedOperation,
  parsed: Record<string, unknown>,
): unknown {
  if (protocol === 'awsQuery') {
    const respKey = `${operation.name}Response`;
    const resKey = `${operation.name}Result`;
    const respNode = parsed[respKey];
    if (respNode && typeof respNode === 'object') {
      const respObj = respNode as Record<string, unknown>;
      return resKey in respObj ? respObj[resKey] : respObj;
    }
    return parsed;
  }
  if (protocol === 'ec2Query') {
    const respKey = `${operation.name}Response`;
    return respKey in parsed ? parsed[respKey] : parsed;
  }
  const keys = Object.keys(parsed);
  return keys.length === 1 ? parsed[keys[0]] : parsed;
}

function extractXmlErrorObj(parsed: Record<string, unknown>): Record<string, unknown> {
  if (parsed.ErrorResponse && typeof parsed.ErrorResponse === 'object') {
    const er = parsed.ErrorResponse as Record<string, unknown>;
    if (er.Error && typeof er.Error === 'object') return er.Error as Record<string, unknown>;
  }
  if (parsed.Response && typeof parsed.Response === 'object') {
    const r = parsed.Response as Record<string, unknown>;
    const errs = r.Errors as Record<string, unknown> | undefined;
    const firstErr = Array.isArray(errs?.Error) ? errs.Error[0] : errs?.Error;
    if (firstErr && typeof firstErr === 'object') return firstErr as Record<string, unknown>;
  }
  if (parsed.Error && typeof parsed.Error === 'object') {
    return parsed.Error as Record<string, unknown>;
  }
  return {};
}

function deserializeXmlResponse(
  protocol: 'restXml' | 'awsQuery' | 'ec2Query',
  operation: ParsedOperation,
  response: RawHttpResponse,
  headers: Record<string, string>,
  ok: boolean,
): DeserializedResponse {
  const text = responseBodyToString(response.body).trim();
  const parsed = text.length > 0 ? parseXml(text) : {};

  if (ok) {
    return {
      ok: true,
      status: response.status,
      data: unwrapXmlSuccess(protocol, operation, parsed),
      headers,
    };
  }

  const errObj = extractXmlErrorObj(parsed);
  const code =
    typeof errObj.Code === 'string' && errObj.Code ? errObj.Code : `HTTP_${response.status}`;
  const message =
    typeof errObj.Message === 'string' && errObj.Message
      ? errObj.Message
      : Object.keys(parsed).length === 0 && text.length > 0
        ? text
        : code;

  return {
    ok: false,
    status: response.status,
    headers,
    error: {
      code,
      message,
      type: typeof errObj.Type === 'string' ? errObj.Type : undefined,
      requestId: extractRequestId(headers, parsed),
      raw: Object.keys(parsed).length === 0 && text.length > 0 ? text : parsed,
    },
  };
}

function deserializeRpcv2CborResponse(
  response: RawHttpResponse,
  headers: Record<string, string>,
  ok: boolean,
): DeserializedResponse {
  const bytes = responseBodyToBytes(response.body);
  const parsed: unknown = bytes.byteLength > 0 ? decodeCbor(bytes) : {};

  if (ok) {
    return { ok: true, status: response.status, data: parsed, headers };
  }

  const rec = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const rawType = typeof rec.__type === 'string' ? rec.__type : undefined;
  const code = rawType?.includes('#')
    ? rawType.split('#')[1]
    : (rawType ?? `HTTP_${response.status}`);
  const message = typeof rec.message === 'string' ? rec.message : code;

  return {
    ok: false,
    status: response.status,
    headers,
    error: {
      code,
      message,
      type: rawType,
      requestId: extractRequestId(headers, parsed),
      raw: parsed,
    },
  };
}

/**
 * Deserializes an HTTP response according to the specified AWS wire protocol.
 */
export function deserializeOperation(
  protocol: SupportedProtocol,
  operation: ParsedOperation,
  response: RawHttpResponse,
): DeserializedResponse {
  const headers = lowercaseHeaders(response.headers);
  const ok = response.status >= 200 && response.status < 300;

  switch (protocol) {
    case 'restJson1':
    case 'awsJson1_0':
    case 'awsJson1_1':
      return deserializeJsonResponse(response, headers, ok);
    case 'restXml':
    case 'awsQuery':
    case 'ec2Query':
      return deserializeXmlResponse(protocol, operation, response, headers, ok);
    case 'rpcv2Cbor':
      return deserializeRpcv2CborResponse(response, headers, ok);
    default: {
      const exhaustive: never = protocol;
      throw new Error(`Unsupported protocol: ${String(exhaustive)}`);
    }
  }
}
