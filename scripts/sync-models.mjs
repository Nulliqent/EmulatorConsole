#!/usr/bin/env node
/**
 * Build-time Smithy Model & Service Catalog Sync.
 *
 * Fetches pinned refs of `aws/api-models-aws` and `aws/aws-emulator` (including
 * `scores.json.gz`), parses Smithy JSON AST models, and compiles the Service
 * Catalog and Smithy Model Bundle into `.cache/models/`.
 *
 * Supports `--input-dir <dir>` and `--scores-file <file>` for offline/local runs.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const DEFAULT_OUT_DIR = resolve('.cache/models');
export const DEFAULT_API_MODELS_REF = 'fb6d69ae26df239994b063525a94519af8ef1392';
export const DEFAULT_AWS_EMULATOR_REF = 'v1.0.1325';

const VALID_GIT_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

export function isValidGitRef(ref) {
  return (
    typeof ref === 'string' &&
    VALID_GIT_REF_RE.test(ref) &&
    !ref.includes('..') &&
    !ref.includes('//') &&
    !ref.endsWith('/') &&
    !ref.endsWith('.lock')
  );
}

export function parseArgs(argv, env = process.env) {
  const args = {
    outDir: DEFAULT_OUT_DIR,
    apiModelsRef: env.API_MODELS_AWS_REF || DEFAULT_API_MODELS_REF,
    emulatorRef: env.AWS_EMULATOR_REF || DEFAULT_AWS_EMULATOR_REF,
    inputDir: null,
    scoresFile: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir' && argv[i + 1]) args.outDir = resolve(argv[++i]);
    else if (arg === '--api-models-ref' && argv[i + 1]) args.apiModelsRef = argv[++i];
    else if (arg === '--emulator-ref' && argv[i + 1]) args.emulatorRef = argv[++i];
    else if (arg === '--input-dir' && argv[i + 1]) args.inputDir = resolve(argv[++i]);
    else if (arg === '--scores-file' && argv[i + 1]) args.scoresFile = resolve(argv[++i]);
  }
  return args;
}

function findJsonFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) findJsonFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full);
  }
  return out;
}

function loadScores(scoresPath) {
  if (!scoresPath || !existsSync(scoresPath)) return {};
  const raw = readFileSync(scoresPath);
  const text = scoresPath.endsWith('.gz')
    ? gunzipSync(raw, { maxOutputLength: 50 * 1024 * 1024 }).toString('utf8')
    : raw.toString('utf8');
  const parsed = JSON.parse(text);
  const scores = {};
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item && typeof item.serviceId === 'string') {
        scores[item.serviceId.toLowerCase()] = item;
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    for (const [key, value] of Object.entries(parsed)) {
      if (value && typeof value === 'object') {
        scores[key.toLowerCase()] = { serviceId: key, ...value };
      }
    }
  }
  return scores;
}

export function shallowClone(repoUrl, ref, dest) {
  if (!isValidGitRef(ref)) {
    throw new Error(`Invalid git ref: ${String(ref)}`);
  }
  // Use init + fetch --depth 1 so commit SHAs work alongside tags and branches.
  mkdirSync(dest, { recursive: true });
  execFileSync('git', ['init', '--', dest], { stdio: 'inherit' });
  execFileSync('git', ['-C', dest, 'remote', 'add', 'origin', repoUrl], {
    stdio: 'inherit',
  });
  execFileSync('git', ['-C', dest, 'fetch', '--depth', '1', 'origin', ref], {
    stdio: 'inherit',
  });
  execFileSync('git', ['-C', dest, 'checkout', '--detach', 'FETCH_HEAD'], {
    stdio: 'inherit',
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { parseSmithyModel, buildServiceCatalog } = await import(
    '../packages/smithy-core/dist/index.js'
  );

  const tmpDir = resolve('.cache/tmp-sync');
  let modelsDir = args.inputDir;
  let scoresPath = args.scoresFile;

  try {
    if (!modelsDir) {
      rmSync(tmpDir, { recursive: true, force: true });
      mkdirSync(tmpDir, { recursive: true });

      const apiModelsClone = join(tmpDir, 'api-models-aws');
      const emulatorClone = join(tmpDir, 'aws-emulator');
      shallowClone('https://github.com/aws/api-models-aws.git', args.apiModelsRef, apiModelsClone);
      shallowClone('https://github.com/aws/aws-emulator.git', args.emulatorRef, emulatorClone);

      modelsDir = join(apiModelsClone, 'models');
      if (!scoresPath) {
        const candidate = join(emulatorClone, 'scores.json.gz');
        if (existsSync(candidate)) scoresPath = candidate;
      }
    }

    const bundleDir = join(args.outDir, 'bundle');
    rmSync(args.outDir, { recursive: true, force: true });
    mkdirSync(bundleDir, { recursive: true });

    const files = findJsonFiles(modelsDir);
    const parsedModels = [];
    for (const file of files) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        const parsed = parseSmithyModel(raw);
        parsedModels.push(parsed);
        const id = (parsed.endpointPrefix || parsed.serviceId).toLowerCase().replace(/[^a-z0-9-]/g, '');
        writeFileSync(join(bundleDir, `${id}.json`), JSON.stringify(parsed));
      } catch {
        // Skip non-service or unsupported protocol JSON files.
      }
    }

    const scores = loadScores(scoresPath);
    const catalog = buildServiceCatalog(parsedModels, {
      refs: {
        apiModelsAws: args.apiModelsRef,
        awsEmulator: args.emulatorRef,
      },
      scores,
    });

    writeFileSync(join(args.outDir, 'catalog.json'), JSON.stringify(catalog, null, 2));
    console.log(
      `Synced ${catalog.services.length} services into ${args.outDir} (catalog.json + bundle/).`,
    );
  } finally {
    if (!args.inputDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error('sync-models failed:', err);
    process.exit(1);
  });
}
