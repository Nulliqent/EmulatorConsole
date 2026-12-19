import { describe, expect, it } from 'vitest';
import {
  buildDockerActionRequest,
  buildShellExports,
  canPerformDockerAction,
  getConfirmationDialogCopy,
  InstanceManager,
  requiresConfirmation,
} from './InstanceManager';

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

describe('Docker lifecycle helpers', () => {
  const CID = 'aaaa1111bbbb2222cccc3333dddd4444';

  it('requires confirmation dialogs for stop, restart, and remove only', () => {
    expect(requiresConfirmation('stop')).toBe(true);
    expect(requiresConfirmation('restart')).toBe(true);
    expect(requiresConfirmation('remove')).toBe(true);
    expect(requiresConfirmation('start')).toBe(false);
    expect(requiresConfirmation('logs')).toBe(false);
  });

  it('warns about in-memory state wipe and key/CA rotation for stop, restart, and remove', () => {
    for (const action of ['stop', 'restart', 'remove'] as const) {
      const copy = getConfirmationDialogCopy(action, 'aws-emulator-4566');
      expect(copy.title.toLowerCase()).toContain(action);
      expect(copy.message).toMatch(/in-memory state/i);
      expect(copy.message).toMatch(/key\/CA rotation/i);
      expect(copy.message).toContain('aws-emulator-4566');
    }
  });

  it('builds RESTful requests targeting container IDs', () => {
    expect(buildDockerActionRequest(CID, 'start')).toEqual({
      url: `/api/instances/docker/containers/${CID}/start`,
      method: 'POST',
    });
    expect(buildDockerActionRequest(CID, 'stop')).toEqual({
      url: `/api/instances/docker/containers/${CID}/stop`,
      method: 'POST',
    });
    expect(buildDockerActionRequest(CID, 'restart')).toEqual({
      url: `/api/instances/docker/containers/${CID}/restart`,
      method: 'POST',
    });
    expect(buildDockerActionRequest(CID, 'remove')).toEqual({
      url: `/api/instances/docker/containers/${CID}`,
      method: 'DELETE',
    });
    expect(buildDockerActionRequest(CID, 'logs', 100)).toEqual({
      url: `/api/instances/docker/containers/${CID}/logs?tail=100`,
      method: 'GET',
    });
  });

  it('enables start only for stopped containers and stop/restart for running containers', () => {
    expect(canPerformDockerAction('exited', 'start')).toBe(true);
    expect(canPerformDockerAction('created', 'start')).toBe(true);
    expect(canPerformDockerAction('running', 'start')).toBe(false);

    expect(canPerformDockerAction('running', 'stop')).toBe(true);
    expect(canPerformDockerAction('exited', 'stop')).toBe(false);
    expect(canPerformDockerAction('running', 'restart')).toBe(true);
    expect(canPerformDockerAction('exited', 'restart')).toBe(false);

    expect(canPerformDockerAction('exited', 'remove')).toBe(true);
    expect(canPerformDockerAction('running', 'remove')).toBe(true);
    expect(canPerformDockerAction('exited', 'logs')).toBe(true);
    expect(canPerformDockerAction('running', 'logs')).toBe(true);
  });
});
