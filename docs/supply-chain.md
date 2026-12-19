# Supply-Chain Pinning & Upgrade Workflow

EmulatorConsole pins upstream dependencies instead of using floating `latest` or `main` references.

## Pinned Defaults & Overrides

| Component | Variable / Build Arg | Default | Notes |
| --- | --- | --- | --- |
| `aws-emulator` RPM version | `AWS_EMULATOR_VERSION` | `1.0.1325` | Rejects empty values, `latest`, and unsafe characters. |
| `aws-emulator` RPM checksum | `AWS_EMULATOR_SHA256` | `""` (required) | Must be a 64-character hex SHA-256 digest; build fails closed if missing or mismatched. |
| `aws/api-models-aws` ref | `API_MODELS_AWS_REF` (or `--api-models-ref`) | `fb6d69ae26df239994b063525a94519af8ef1392` | Commit SHA (`api-models-aws` publishes no git tags). |
| `aws/aws-emulator` ref | `AWS_EMULATOR_REF` (or `--emulator-ref`) | `v1.0.1325` | Release tag (`scores.json.gz` source). |

> **Note on `AWS_EMULATOR_SHA256`:** Recent `aws/aws-emulator` GitHub releases (including `v1.0.1325`) only publish `scores.json.gz` as a release asset rather than prebuilt RPMs, so no default RPM digest is embedded. Supply the verified architecture-specific RPM SHA-256 explicitly when building the container image.

## Build & Sync Examples

```bash
# Build aws-emulator container with explicit checksum verification
AWS_EMULATOR_VERSION=1.0.1325 \
AWS_EMULATOR_SHA256=<64-hex-sha256> \
docker compose build aws-emulator

# Sync models with default pinned refs
pnpm sync:models

# Override refs for testing or upgrades
API_MODELS_AWS_REF=<commit-sha> AWS_EMULATOR_REF=<tag-or-sha> pnpm sync:models
```

## Upgrade Workflow

1. **Find new upstream refs:**
   ```bash
   git ls-remote https://github.com/aws/api-models-aws.git HEAD
   gh api repos/aws/aws-emulator/releases/latest --jq '{tag_name, assets: [.assets[] | {name, digest}]}'
   ```
2. **Compute/verify the RPM SHA-256** from the target release asset (for each target architecture: `x86_64` / `aarch64`):
   ```bash
   sha256sum aws-emulator-x86_64.rpm
   ```
3. **Update defaults** in:
   - `docker/aws-emulator.Dockerfile` (`AWS_EMULATOR_VERSION`)
   - `docker-compose.yml` (`AWS_EMULATOR_VERSION`)
   - `scripts/sync-models.mjs` (`DEFAULT_API_MODELS_REF`, `DEFAULT_AWS_EMULATOR_REF`)
4. **Verify:**
   ```bash
   node --test scripts/sync-models.test.mjs
   docker compose config -q
   ```
