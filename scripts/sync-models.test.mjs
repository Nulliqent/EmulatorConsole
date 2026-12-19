import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  DEFAULT_API_MODELS_REF,
  DEFAULT_AWS_EMULATOR_REF,
  isValidGitRef,
  parseArgs,
} from './sync-models.mjs';

const DOCKERFILE_PATH = resolve('docker/aws-emulator.Dockerfile');

function extractVerificationScript() {
  const dockerfile = readFileSync(DOCKERFILE_PATH, 'utf8');
  assert.match(dockerfile, /^ARG AWS_EMULATOR_VERSION=[^\s]+$/m);
  assert.match(dockerfile, /^ARG AWS_EMULATOR_SHA256=""$/m);
  assert.doesNotMatch(dockerfile, /^ARG AWS_EMULATOR_VERSION=latest$/m);

  const match = dockerfile.match(/RUN set -eux;([\s\S]*?)dnf install -y --setopt=install_weak_deps=False/);
  assert.ok(match, 'Expected validation block before dnf install in aws-emulator.Dockerfile');

  return `set -eux;\n${match[1].replace(/\\\n/g, '\n')}`;
}

describe('scripts/sync-models.mjs supply-chain pinning', () => {
  it('uses pinned non-floating default refs', () => {
    const floatingRefs = new Set(['main', 'master', 'latest', 'HEAD', '']);
    assert.ok(!floatingRefs.has(DEFAULT_API_MODELS_REF));
    assert.ok(!floatingRefs.has(DEFAULT_AWS_EMULATOR_REF));
    assert.match(DEFAULT_API_MODELS_REF, /^[0-9a-f]{40}$/);
    assert.match(DEFAULT_AWS_EMULATOR_REF, /^v\d+\.\d+\.\d+/);
  });

  it('defaults parseArgs to pinned refs when env and flags are unset', () => {
    const parsed = parseArgs([], {});
    assert.equal(parsed.apiModelsRef, DEFAULT_API_MODELS_REF);
    assert.equal(parsed.emulatorRef, DEFAULT_AWS_EMULATOR_REF);
  });

  it('supports env overrides for API_MODELS_AWS_REF and AWS_EMULATOR_REF', () => {
    const parsed = parseArgs([], {
      API_MODELS_AWS_REF: '0123456789abcdef0123456789abcdef01234567',
      AWS_EMULATOR_REF: 'v1.0.1324',
    });
    assert.equal(parsed.apiModelsRef, '0123456789abcdef0123456789abcdef01234567');
    assert.equal(parsed.emulatorRef, 'v1.0.1324');
  });

  it('lets CLI flags override env vars', () => {
    const parsed = parseArgs(
      ['--api-models-ref', 'v2.0.0', '--emulator-ref', 'v1.0.1320'],
      {
        API_MODELS_AWS_REF: 'env-models',
        AWS_EMULATOR_REF: 'env-emulator',
      },
    );
    assert.equal(parsed.apiModelsRef, 'v2.0.0');
    assert.equal(parsed.emulatorRef, 'v1.0.1320');
  });

  it('validates git refs safely', () => {
    assert.equal(isValidGitRef('fb6d69ae26df239994b063525a94519af8ef1392'), true);
    assert.equal(isValidGitRef('v1.0.1325'), true);
    assert.equal(isValidGitRef('refs/tags/v1.0.0'), true);
    assert.equal(isValidGitRef(''), false);
    assert.equal(isValidGitRef('--upload-pack=evil'), false);
    assert.equal(isValidGitRef('ref with spaces'), false);
    assert.equal(isValidGitRef('bad..ref'), false);
    assert.equal(isValidGitRef('bad//ref'), false);
    assert.equal(isValidGitRef('bad.lock'), false);
    assert.equal(isValidGitRef('bad/'), false);
    assert.equal(isValidGitRef('bad@{0}'), false);
    assert.equal(isValidGitRef('bad:ref'), false);
    assert.equal(isValidGitRef('bad;rm -rf /'), false);
  });

  it('rejects non-integer SMOKE_MAX_ATTEMPTS and SMOKE_SLEEP_SECONDS in smoke-docker-compose.sh', () => {
    const scriptPath = resolve('scripts/smoke-docker-compose.sh');
    const badAttempts = spawnSync('bash', [scriptPath, '--no-up'], {
      env: { PATH: process.env.PATH, SMOKE_MAX_ATTEMPTS: 'abc' },
      encoding: 'utf8',
    });
    assert.equal(badAttempts.status, 2);
    assert.match(badAttempts.stderr, /SMOKE_MAX_ATTEMPTS/);

    const badSleep = spawnSync('bash', [scriptPath, '--no-up'], {
      env: { PATH: process.env.PATH, SMOKE_SLEEP_SECONDS: '-1' },
      encoding: 'utf8',
    });
    assert.equal(badSleep.status, 2);
    assert.match(badSleep.stderr, /SMOKE_SLEEP_SECONDS/);
  });
});

describe('docker/aws-emulator.Dockerfile fail-closed RPM verification', () => {
  it('exposes pinned AWS_EMULATOR_VERSION and AWS_EMULATOR_SHA256 build args', () => {
    const dockerfile = readFileSync(DOCKERFILE_PATH, 'utf8');
    assert.match(dockerfile, /^ARG AWS_EMULATOR_VERSION=1\.0\.1325$/m);
    assert.match(dockerfile, /^ARG AWS_EMULATOR_SHA256=""$/m);
    assert.match(dockerfile, /sha256sum -c -/);
  });

  it('fails closed when version is empty, latest, or invalid', () => {
    const script = extractVerificationScript();
    const validSha = '0'.repeat(64);

    for (const version of ['', 'latest', '1.0.0;rm -rf /']) {
      const result = spawnSync('sh', ['-c', script], {
        env: {
          PATH: process.env.PATH,
          TARGETARCH: 'amd64',
          AWS_EMULATOR_VERSION: version,
          AWS_EMULATOR_SHA256: validSha,
        },
        encoding: 'utf8',
      });
      assert.notEqual(result.status, 0, `Expected failure for version=${JSON.stringify(version)}`);
    }
  });

  it('fails closed when AWS_EMULATOR_SHA256 is missing or malformed', () => {
    const script = extractVerificationScript();

    for (const sha of ['', 'not-a-sha', 'abc123', 'g'.repeat(64)]) {
      const result = spawnSync('sh', ['-c', script], {
        env: {
          PATH: process.env.PATH,
          TARGETARCH: 'amd64',
          AWS_EMULATOR_VERSION: '1.0.1325',
          AWS_EMULATOR_SHA256: sha,
        },
        encoding: 'utf8',
      });
      assert.notEqual(result.status, 0, `Expected failure for sha=${JSON.stringify(sha)}`);
    }
  });

  it('passes validation when version and SHA-256 format are valid and verifies checksum via sha256sum', () => {
    const script = extractVerificationScript();
    const dir = mkdtempSync(join(tmpdir(), 'rpm-verify-'));
    try {
      const rpmPath = join(dir, 'aws-emulator.rpm');
      const payload = Buffer.from('fake-rpm-bytes');
      writeFileSync(rpmPath, payload);
      const digest = createHash('sha256').update(payload).digest('hex');

      const validation = spawnSync('sh', ['-c', script], {
        env: {
          PATH: process.env.PATH,
          TARGETARCH: 'amd64',
          AWS_EMULATOR_VERSION: '1.0.1325',
          AWS_EMULATOR_SHA256: digest,
        },
        encoding: 'utf8',
      });
      assert.equal(validation.status, 0, validation.stderr);

      const okCheck = spawnSync('sh', ['-c', `printf '%s  %s\\n' "$1" "$2" | sha256sum -c -`, '--', digest, rpmPath], {
        encoding: 'utf8',
      });
      assert.equal(okCheck.status, 0, okCheck.stderr);

      const badCheck = spawnSync('sh', ['-c', `printf '%s  %s\\n' "$1" "$2" | sha256sum -c -`, '--', '0'.repeat(64), rpmPath], {
        encoding: 'utf8',
      });
      assert.notEqual(badCheck.status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes node --check on sync-models.mjs', () => {
    execFileSync(process.execPath, ['--check', resolve('scripts/sync-models.mjs')]);
  });
});
