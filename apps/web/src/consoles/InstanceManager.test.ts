import { describe, expect, it } from 'vitest';
import { buildShellExports, InstanceManager } from './InstanceManager';

describe('InstanceManager', () => {
  it('exports the InstanceManager component', () => {
    expect(typeof InstanceManager).toBe('function');
  });
});

describe('buildShellExports', () => {
  it('builds bash/zsh exports with default ca.pem path', () => {
    const out = buildShellExports('bash', 4566, 'us-east-1');
    expect(out).toContain('export AWS_ENDPOINT_URL="http://127.0.0.1:4566"');
    expect(out).toContain('export AWS_REGION="us-east-1"');
    expect(out).toContain('export AWS_ACCESS_KEY_ID="test"');
    expect(out).toContain('export AWS_SECRET_ACCESS_KEY="test"');
    expect(out).toContain('export AWS_CA_BUNDLE="~/.aws/emulator/4566/ca.pem"');
  });

  it('builds fish exports with custom ca.pem path', () => {
    const out = buildShellExports('fish', 4570, 'eu-west-1', '/home/u/.aws/emulator/4570/ca.pem');
    expect(out).toContain('set -gx AWS_ENDPOINT_URL "http://127.0.0.1:4570"');
    expect(out).toContain('set -gx AWS_REGION "eu-west-1"');
    expect(out).toContain('set -gx AWS_CA_BUNDLE "/home/u/.aws/emulator/4570/ca.pem"');
  });

  it('builds PowerShell exports', () => {
    const out = buildShellExports('powershell', 4566, 'ap-southeast-1');
    expect(out).toContain('$env:AWS_ENDPOINT_URL = "http://127.0.0.1:4566"');
    expect(out).toContain('$env:AWS_REGION = "ap-southeast-1"');
  });

  it('builds .env exports', () => {
    const out = buildShellExports('dotenv', 4566, 'us-west-2');
    expect(out).toContain('AWS_ENDPOINT_URL=http://127.0.0.1:4566');
    expect(out).toContain('AWS_REGION=us-west-2');
    expect(out).toContain('AWS_CA_BUNDLE=~/.aws/emulator/4566/ca.pem');
  });
});
