# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

React + Vite + TypeScript frontend with a Node.js/TypeScript (Fastify) local backend proxy (executes SigV4-signed AWS requests against `https://127.0.0.1:<port>` using `~/.aws/emulator/<port>/ca.pem` and `emulator_credentials`, loads `aws/api-models-aws` Smithy models, and manages local Docker `aws-emulator` containers).

## Users

Software and cloud developers running `aws/aws-emulator` locally (via Docker or native process) to develop and test AWS-backed applications without an AWS account or real cloud credentials.

## Product Purpose

EmulatorConsole is a local-first **AWS Management Console UI for `aws/aws-emulator`**. It gives developers a fast, visual console to browse and operate emulated AWS services and resources, execute schema-validated API operations powered by `aws/api-models-aws` Smithy models, and manage their local Docker `aws-emulator` instances and environment wiring in one place.

## Positioning

Purpose-built around the two official open-source AWS building blocks:
1. **`aws/aws-emulator`** — 400+ local emulated AWS services served over HTTPS on `127.0.0.1:<port>` with mandatory SigV4 (`EMULATOR*` ephemeral keys), per-run self-signed `ca.pem`, `/__admin/health`, and in-memory state.
2. **`aws/api-models-aws`** — Official Smithy JSON AST models for all public AWS services, enabling universal operation discovery, typed request forms, protocol serialization, and error inspection across every service the emulator supports.

## Operating Context

- Local-first developer workstation running `aws/aws-emulator` (in Docker or as a local process) alongside the developer's IDE, terminal, and test suites.
- Each `aws-emulator` instance binds to `https://127.0.0.1:<port>` and writes `emulator_credentials`, `config`, `ca.pem`, and `truststore.p12` to `~/.aws/emulator/<port>/`.
- Emulated state is memory-only; stopping or restarting an instance wipes all emulated resources and rotates keys and TLS certificates.

## Capabilities and Constraints

- **Priority 1 — AWS Emulator Console UI (Services & Resources)**:
  - **Service Catalog & Quick Switcher**: Search and browse all 459 AWS services supported by `aws/aws-emulator`, with pinned favorites, category grouping, and per-service emulation metadata.
  - **Per-Service Emulation Info & Limitations**: Every service surfaces a structured **Service Info** strip/drawer stating:
    - **Emulation Mode**: `Interactive` (real local data plane / execution), `Control Plane` (stateful CRUD metadata only, no cloud hardware), or `Response Emulation` (schema-shaped synthetic responses / stubs, with `501 NotImplemented` visibility).
    - **What Works Locally**: Concise summary of supported local behavior (e.g. local Lambda execution, in-memory S3 bytes, synthetic Bedrock responses).
    - **Known Limitations**: Explicit guardrails (in-memory only, IAM policies not evaluated for security testing, single account `000000000000`, unimplemented ops return `501 NotImplemented`).
    - **Model & Source Metadata**: `aws/aws-emulator` crate name, `aws/api-models-aws` Smithy protocol (`restJson1`, `awsJson1_0`, `restXml`, `awsQuery`), and link to upstream fidelity scores.
  - **Purpose-Built Resource Views for Core Services**:
    - **S3**: List/create/delete buckets, browse prefixes, upload/inspect/download/delete objects.
    - **DynamoDB**: List/create/delete tables, inspect schema/keys, scan/query items, create/edit/delete JSON items.
    - **SQS**: List/create/delete queues, send/receive/peek/purge messages, inspect attributes.
    - **Secrets Manager / SSM / IAM / STS**: Inspect and manage secrets, parameters, identities, and verify `GetCallerIdentity` (`000000000000`).
  - **Universal Smithy API Explorer (`aws/api-models-aws`)**:
    - Select any of the 400+ AWS services and operations from Smithy models.
    - Auto-generated typed input form + raw JSON payload editor with Smithy docs & required-field validation.
    - Execute SigV4-signed requests through the local backend proxy (using the active instance's `ca.pem` and `emulator_credentials`) and inspect status, latency, headers, and formatted response/error payloads.
  - **Console Request History**: Inspect recent API calls executed from the console (service, operation, HTTP status, latency, request/response).
  - **Live Traffic Inspector & Application Debug Proxy**: A loopback debug tap proxy (`http://127.0.0.1:<tapPort>` → `https://127.0.0.1:<emulatorPort>`) that forwards an external application's AWS SDK/CLI traffic verbatim (preserving SigV4 signatures and trusting the emulator's `ca.pem`) while streaming every request, service response, latency, and error (`4xx`/`5xx`/`501 NotImplemented`) in real time via SSE to the UI for debugging.
  - **UI / Split / CLI Console Toggle**: Developers can toggle between visual **UI** mode, **Split** (UI + bottom CLI drawer), and full **CLI Console** mode to run `aws ...` CLI commands directly against the active `127.0.0.1:<port>` emulator with `AWS_ENDPOINT_URL`, `AWS_CA_BUNDLE`, `AWS_SHARED_CREDENTIALS_FILE`, and `AWS_CONFIG_FILE` pre-wired automatically.
- **Priority 2 — Integrated Docker & Instance Manager**:
  - Multi-port / multi-region `aws-emulator` target switcher (`127.0.0.1:9297`, `9298`, etc.) in the global top bar.
  - Start/stop/restart/remove Docker `aws-emulator` containers (`127.0.0.1:<port>:<port>`, `--memory=2g`, `EMULATOR_TELEMETRY=off`), view live `/__admin/health`, memory usage, container logs, `~/.aws/emulator/<port>/` credentials & `ca.pem` fingerprint, and copyable shell exports (`bash/zsh`, `fish`, `PowerShell`, `.env`).
- **Constraints**:
  - Backend binds strictly to `127.0.0.1`; never expose emulator ports to `0.0.0.0`.
  - Never disable TLS verification globally; use per-request `https.Agent({ ca })` loaded from `~/.aws/emulator/<validated-port>/ca.pem`.
  - Validate all Docker CLI args, ports (`1024–65535`), and filesystem paths strictly on the backend.

## Product Principles

1. **Service-first developer workflow**: Open directly into live AWS services and resources, with the active emulator target (`127.0.0.1:9297`) always visible and one click away.
2. **Universal coverage via Smithy**: Pair rich, hand-crafted views for high-frequency services (S3, DynamoDB, SQS, Secrets) with a schema-driven Smithy API Explorer that covers all 400+ `aws-emulator` services.
3. **Zero-guesswork local wiring**: Keep credentials, `ca.pem`, health, and shell exports immediately accessible so CLI/SDK code and the web console stay in sync.
4. **Ephemeral state clarity**: Make in-memory state and restart consequences unmistakable before destructive container or resource actions.
