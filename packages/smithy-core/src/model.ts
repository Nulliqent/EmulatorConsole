import type { SupportedProtocol } from './index.js';

export type SmithyTraitMap = Record<string, unknown>;

export interface SmithyMemberRef {
  target: string;
  traits?: SmithyTraitMap;
}

export interface SmithyServiceShape {
  type: 'service';
  version?: string;
  operations?: Array<{ target: string }>;
  resources?: Array<{ target: string }>;
  traits?: SmithyTraitMap;
}

export interface SmithyOperationShape {
  type: 'operation';
  input?: { target: string };
  output?: { target: string };
  errors?: Array<{ target: string }>;
  traits?: SmithyTraitMap;
}

export interface SmithyGenericShape {
  type: string;
  members?: Record<string, SmithyMemberRef>;
  member?: SmithyMemberRef;
  key?: SmithyMemberRef;
  value?: SmithyMemberRef;
  traits?: SmithyTraitMap;
  [key: string]: unknown;
}

export type SmithyShape = SmithyServiceShape | SmithyOperationShape | SmithyGenericShape;

export interface SmithyModel {
  smithy: string;
  metadata?: Record<string, unknown>;
  shapes: Record<string, SmithyShape>;
}

export interface HttpBinding {
  method: string;
  uri: string;
  code?: number;
}

export interface ParsedOperation {
  name: string;
  shapeId: string;
  input?: string;
  output?: string;
  errors: string[];
  http?: HttpBinding;
  documentation?: string;
  readonly: boolean;
  idempotent: boolean;
}

export interface ParsedServiceModel {
  serviceShapeId: string;
  serviceId: string;
  endpointPrefix: string;
  arnNamespace?: string;
  sdkId?: string;
  version?: string;
  protocol: SupportedProtocol;
  protocols: SupportedProtocol[];
  operations: ParsedOperation[];
  shapes: Record<string, SmithyShape>;
}

const PROTOCOL_TRAIT_MAP: ReadonlyArray<[string, SupportedProtocol]> = [
  ['aws.protocols#restJson1', 'restJson1'],
  ['aws.protocols#awsJson1_0', 'awsJson1_0'],
  ['aws.protocols#awsJson1_1', 'awsJson1_1'],
  ['aws.protocols#restXml', 'restXml'],
  ['aws.protocols#awsQuery', 'awsQuery'],
  ['aws.protocols#ec2Query', 'ec2Query'],
  ['smithy.protocols#rpcv2Cbor', 'rpcv2Cbor'],
];

/**
 * Extracts all supported AWS wire protocols present on a Smithy service's traits,
 * ordered by canonical priority.
 */
export function resolveProtocols(traits?: SmithyTraitMap): SupportedProtocol[] {
  if (!traits) return [];
  const found: SupportedProtocol[] = [];
  for (const [traitKey, protocol] of PROTOCOL_TRAIT_MAP) {
    if (traitKey in traits) {
      found.push(protocol);
    }
  }
  return found;
}

/**
 * Resolves the primary supported AWS wire protocol from a Smithy service's traits.
 */
export function resolveProtocol(traits?: SmithyTraitMap): SupportedProtocol | null {
  const protocols = resolveProtocols(traits);
  return protocols[0] ?? null;
}

function extractShapeName(shapeId: string): string {
  const hashIndex = shapeId.indexOf('#');
  return hashIndex >= 0 ? shapeId.slice(hashIndex + 1) : shapeId;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function parseHttpTrait(traits?: SmithyTraitMap): HttpBinding | undefined {
  const raw = traits?.['smithy.api#http'];
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const method = asString(obj.method);
  const uri = asString(obj.uri);
  if (!method || !uri) return undefined;
  const binding: HttpBinding = { method: method.toUpperCase(), uri };
  if (typeof obj.code === 'number') {
    binding.code = obj.code;
  }
  return binding;
}

function collectOperationIds(
  serviceShape: SmithyServiceShape,
  shapes: Record<string, SmithyShape>,
): string[] {
  const ids = new Set<string>();
  for (const op of serviceShape.operations ?? []) {
    ids.add(op.target);
  }

  const visitedResources = new Set<string>();
  const stack = (serviceShape.resources ?? []).map((r) => r.target);
  while (stack.length > 0) {
    const resId = stack.pop()!;
    if (visitedResources.has(resId)) continue;
    visitedResources.add(resId);
    const res = shapes[resId] as Record<string, unknown> | undefined;
    if (!res || res.type !== 'resource') continue;
    for (const key of ['create', 'put', 'read', 'update', 'delete', 'list']) {
      const ref = res[key] as { target?: string } | undefined;
      if (ref?.target) ids.add(ref.target);
    }
    for (const op of (res.operations as Array<{ target: string }> | undefined) ?? []) {
      ids.add(op.target);
    }
    for (const op of (res.collectionOperations as Array<{ target: string }> | undefined) ?? []) {
      ids.add(op.target);
    }
    for (const child of (res.resources as Array<{ target: string }> | undefined) ?? []) {
      stack.push(child.target);
    }
  }

  return Array.from(ids);
}

/**
 * Parses a Smithy JSON AST v2 model and extracts service metadata, wire protocol,
 * operations, and shape definitions.
 */
export function parseSmithyModel(model: SmithyModel): ParsedServiceModel {
  if (!model || typeof model !== 'object' || !model.shapes) {
    throw new Error('Invalid Smithy AST model: missing shapes map');
  }

  const serviceEntry = Object.entries(model.shapes).find(
    (entry): entry is [string, SmithyServiceShape] => entry[1]?.type === 'service',
  );
  if (!serviceEntry) {
    throw new Error('Invalid Smithy AST model: no service shape found');
  }

  const [serviceShapeId, serviceShape] = serviceEntry;
  const serviceTraits = serviceShape.traits ?? {};
  const awsServiceTrait = (serviceTraits['aws.api#service'] ?? {}) as Record<string, unknown>;

  const protocols = resolveProtocols(serviceTraits);
  if (protocols.length === 0) {
    throw new Error(`Unsupported or missing AWS wire protocol on service ${serviceShapeId}`);
  }

  const fallbackName = extractShapeName(serviceShapeId);
  const sdkId = asString(awsServiceTrait.sdkId);
  const arnNamespace = asString(awsServiceTrait.arnNamespace);
  const serviceId = sdkId ?? asString(awsServiceTrait.cloudFormationName) ?? fallbackName;
  const endpointPrefix =
    asString(awsServiceTrait.endpointPrefix) ??
    arnNamespace ??
    serviceId.toLowerCase().replace(/[^a-z0-9-]/g, '');

  const operationIds = collectOperationIds(serviceShape, model.shapes);
  const operations: ParsedOperation[] = [];
  for (const opId of operationIds) {
    const shape = model.shapes[opId];
    if (!shape || shape.type !== 'operation') continue;
    const opShape = shape as SmithyOperationShape;
    const opTraits = opShape.traits ?? {};
    operations.push({
      name: extractShapeName(opId),
      shapeId: opId,
      input: opShape.input?.target,
      output: opShape.output?.target,
      errors: (opShape.errors ?? []).map((e) => e.target),
      http: parseHttpTrait(opTraits),
      documentation: asString(opTraits['smithy.api#documentation']),
      readonly: 'smithy.api#readonly' in opTraits,
      idempotent: 'smithy.api#idempotent' in opTraits,
    });
  }
  operations.sort((a, b) => a.name.localeCompare(b.name));

  return {
    serviceShapeId,
    serviceId,
    endpointPrefix,
    arnNamespace,
    sdkId,
    version: serviceShape.version,
    protocol: protocols[0],
    protocols,
    operations,
    shapes: model.shapes,
  };
}
