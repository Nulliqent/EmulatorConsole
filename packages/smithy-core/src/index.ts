export const SMITHY_CORE_VERSION = '0.1.0';

export const SUPPORTED_PROTOCOLS = [
  'restJson1',
  'awsJson1_0',
  'awsJson1_1',
  'restXml',
  'awsQuery',
  'ec2Query',
  'rpcv2Cbor',
] as const;

export type SupportedProtocol = (typeof SUPPORTED_PROTOCOLS)[number];

export * from './model.js';
export * from './catalog.js';
