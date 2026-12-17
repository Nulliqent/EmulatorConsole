# EmulatorConsole UI/UX Specification & Surface Brief

**Mode:** Operate (Local-first AWS Management Console for `aws/aws-emulator` + `aws/api-models-aws`)
**Visual World:** **Swiss Dispatch** (Warm Charcoal Dark + Warm Ivory Light, changeable via top-bar Light/Dark toggle; persisted in `localStorage`)
**Target Stack:** React + Vite + TypeScript, `lucide-react` icons (1.75px stroke), Fastify 5 local backend proxy.

---

## 1. Color Scheme — Swiss Dispatch (Dark & Light Toggle)

**Palette Rationale:** Warm carbon-charcoal (`#131210` / `#1b1916`) in Dark Mode and warm bone-ivory (`#f2eee6` / `#fbf9f4`) in Light Mode with razor-sharp `1px` architectural hairlines and **Signal Vermilion** (`#e85a2a` dark / `#d94814` light) for active focus, primary actions, and selected service tabs. Avoids generic dark-grey+neon and purple/blue SaaS clichés while keeping dense monospace JSON, ARNs, and logs crisp at ≥ 4.5:1 contrast in both modes.

### CSS Custom Properties (`tokens.css`)

```css
/* Swiss Dispatch — Dark Mode (Default) */
:root,
[data-theme="dark"] {
  --font-display: 'Instrument Sans', 'Inter', -apple-system, sans-serif;
  --font-sans: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;

  --shell-bg: #0e0d0c;
  --shell-surface: #171513;
  --shell-border: #2c2824;
  --shell-text: #f3efe7;
  --shell-muted: #9e978c;

  --canvas: #131210;
  --surface: #1b1916;
  --surface-recessed: #161412;
  --code-bg: #100f0d;
  --line: #2e2a25;
  --line-strong: #443e37;

  --ink: #f3efe7;
  --ink-secondary: #c2bab0;
  --ink-muted: #8f877c;

  --accent: #e85a2a;
  --accent-hover: #f06d40;
  --accent-soft: rgba(232, 90, 42, 0.16);
  --accent-ink: #ff8c64;

  --ok: #4ade80;
  --ok-bg: rgba(21, 128, 61, 0.22);
  --warn: #fbbf24;
  --warn-bg: rgba(180, 83, 9, 0.22);
  --danger: #f87171;
  --danger-bg: rgba(185, 28, 28, 0.22);
  --info: #60a5fa;

  --radius: 4px;
  --radius-lg: 6px;
}

/* Swiss Dispatch — Light Mode */
[data-theme="light"] {
  --shell-bg: #161513;
  --shell-surface: #201e1b;
  --shell-border: #33302b;
  --shell-text: #f5f2eb;
  --shell-muted: #a39d92;

  --canvas: #f2eee6;
  --surface: #fbf9f4;
  --surface-recessed: #e7e2d7;
  --code-bg: #f6f3ec;
  --line: #d6cfc2;
  --line-strong: #b8afa0;

  --ink: #171614;
  --ink-secondary: #4c4841;
  --ink-muted: #767066;

  --accent: #d94814;
  --accent-hover: #b83b0e;
  --accent-soft: #fde8df;
  --accent-ink: #9a2f08;

  --ok: #15803d;
  --ok-bg: #dcfce7;
  --warn: #b45309;
  --warn-bg: #fef3c7;
  --danger: #b91c1c;
  --danger-bg: #fee2e2;
  --info: #1d4ed8;
}
```

---

## 2. Typography Scale

- **Display / Section Headings:** `Instrument Sans` (`600`–`700`, tight `-0.02em` tracking)
- **UI Body & Controls:** `Inter` (`400`–`600`)
- **Monospace Data:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` for ports (`127.0.0.1:9297`), ARNs, JSON payloads, HTTP status/latency, SHA-256 fingerprints, CLI commands, and env exports.
- **Fixed `rem` Scale:** `0.75rem` (meta/headers), `0.8125rem` (tables/code/tabs), `0.875rem` (body/controls), `0.9375rem` (panel headings), `1.35rem` (service title).

---

## 3. Responsive IDE Navigation Architecture

Designed for working effortlessly across **all 459 `aws/aws-emulator` services** on both desktop and small screens. **Responsiveness is 100% automatic/dynamic via CSS media queries (`1024px` breakpoint) — never include a manual Desktop/Auto/Mobile switch button in the app.**

### Desktop (`≥1024px`)
1. **Slim Global Header (`44px`, `--shell-bg`):**
   - Left: `EmulatorConsole` wordmark + **`⌘K` Quick Jump** search trigger (fuzzy-searches all 459 services by name, CLI prefix, or category).
   - Right: **`UI` | `Split` | `CLI`** mode toggle, **Active Emulator Target Switcher** (`127.0.0.1:9297 · us-east-1` + live `/__admin/health` LED), and **Light / Dark Theme Toggle** button (`Sun` / `Moon`).
2. **Left Activity Bar (`52px`, `--shell-bg`):**
   - 5 primary workbench switches: **Services Explorer** (toggles drawer), **Smithy API Explorer**, **Traffic Inspector** (live app-to-emulator tap with red error badge count), **Split CLI Console**, and **Emulator & Docker**.
3. **Collapsible Categorized Service Drawer (`256px`, `--surface`):**
   - Filter input + **Pinned Services** (drag-to-reorder + drag from catalog to pin) + collapsible AWS domain categories (`Storage`, `Databases`, `Compute`, `Messaging & APIs`, `Security & Identity`, `Networking`, `Management & Ops`, `AI / ML`, `Analytics & IoT`, `Developer & Media`).
   - Color-coded emulation tier dot on every service (`green` Interactive, `blue` Control Plane, `amber` Response Emulation).
   - Collapsible via `Hide` or Activity Bar icon for full-width workspace.
4. **IDE-Style Open Service Tabs:**
   - Opening any service adds a persistent, closable tab (`[Amazon S3 ×]` `[DynamoDB ×]` `[Bedrock Runtime ×]` `[+ Open Service (⌘K)]`) so developers switch between active services in 1 click without losing state.

### Tablet & Mobile (`<1024px`)
- Left Activity Bar transforms into a **fixed `54px` Bottom Navigation Bar** (`Services`, `Explorer`, `Traffic`, `CLI`, `Docker`), reclaiming `52px` of horizontal width.
- Service Drawer starts **closed by default** and opens as a **slide-over sheet** (`min(300px, 84vw)`) with a dimmed backdrop; selecting a service opens its tab and auto-closes the sheet.
- Compact single-row header (`Menu` button + flexible `⌘K` search + `UI | Split | CLI` + Light/Dark toggle).
- Split Deck stacks to 1 column with natural document scroll and `word-break: break-word` in tables.

---

## 4. Core Views & Capabilities

0. **Per-Service Emulation Info Strip & Details (Shown on Every Service Tab):**
   - **Header Emulation Badge:** Color-coded pill (`Interactive`, `Control Plane`, or `Response Emulation`) with a clickable **`Service Info`** disclosure toggle right in the service header (and shown inline by default for `Response Emulation` services so developers immediately see that it only emulates responses).
   - **Service Info Panel Contents:**
     - **What Works Locally** (plain-language summary of local behavior)
     - **Limitations & Guardrails** (e.g., *"No real ML inference / hardware"*, *"In-memory only"*, *"IAM policies not enforced"*, *"Unimplemented ops return `501 NotImplemented`"*)
     - **Technical Contract:** `aws-emulator` crate ID, Smithy protocol (`restJson1`, `awsJson1_0`, `restXml`, `awsQuery`), CLI prefix (`aws <svc>`), and upstream fidelity link (`github.com/aws/aws-emulator/releases`).
1. **Interactive Data-Plane Service Consoles** (`S3`, `DynamoDB`, `SQS`, `SNS`, `Lambda`, `Secrets Manager`, `SSM`, `KMS`, `EventBridge`, `Step Functions`, `CloudWatch Logs`, `CloudFormation`, `IAM/STS`, etc.):
   - Asymmetric Split Deck (`1.35fr / 0.95fr`): Left **Resource & Drag-Drop Plate** + Right **Live Wire & Smithy Response Inspector**.
   - S3 supports **file drag-and-drop (`PutObject`)** and **cross-bucket object drag-copy (`CopyObject`)**.
   - DynamoDB / SQS / Lambda support **`.json` / `.jsonl` drag-and-drop seeding/events** (always paired with click-to-browse fallback).
2. **Control-Plane CRUD Consoles** (`EC2`, `ECS`, `EKS`, `RDS`, `Route 53`, `CloudFront`, `ELBv2`, etc.):
   - Stateful in-memory resource tables with Create/Describe/Delete actions, CLI presets, and Smithy API Explorer links.
3. **Non-Interactive / Response Emulation Inspector** (`Bedrock Runtime`, `SageMaker`, `Rekognition`, `Textract`, `Transcribe`, `Translate`, `Polly`, `Comprehend`, `MediaLive`, `GameLift`, `GuardDuty`, `Security Hub`, `Cost Explorer`, `Pricing`, etc.):
   - Explicit **Response Emulation Mode** scope notice, Operation Contracts table, `200 Synthetic` / `400 Refusal` / `501 Unimplemented` tester, and drag-and-drop `.json` fixture input.
4. **Universal Smithy API Explorer (`aws/api-models-aws`)**:
   - Searchable across all 459 `aws/aws-emulator` services; executes SigV4-signed requests via local backend proxy using `~/.aws/emulator/<port>/ca.pem` and `emulator_credentials`.
5. **Live Traffic Inspector & Error Debugger (Application Debug Proxy)**:
   - **Tap Control Bar:** Start/stop loopback debug proxy (`http://127.0.0.1:<tapPort>` → `https://127.0.0.1:<emulatorPort>`), one-click `Copy App Debug Env` (`AWS_ENDPOINT_URL=http://127.0.0.1:<tapPort>`), `Pause`, `Clear`, and filters (`All` | `Errors Only (4xx/5xx)` | `501 NotImplemented` + service/text search).
   - **Live Stream & Split Message Inspector:** Real-time SSE table of captured app requests (timestamp, parsed AWS service & operation, HTTP status, latency `ms`, size) paired with a detailed inspector showing **Error Diagnosis** (highlights AWS `__type` / XML `<Code>`, explains `InvalidClientTokenId` / `ValidationException` / `501 NotImplemented` recovery), formatted **Response Body**, **Request Body**, **Headers & SigV4 metadata** (signature redacted), and **`Replay in API Explorer`**.
6. **Pre-Wired AWS CLI Console (`UI` | `Split` | `CLI` toggle)**:
   - Docked bottom drawer (`Split`) or full-screen (`CLI`) running `aws ...` via `execFile('aws', args, { shell: false })` with active emulator env vars auto-injected.
7. **Integrated Emulator & Docker Manager**:
   - Manage multi-port `127.0.0.1:<port>` containers (`--memory=2g`, `EMULATOR_TELEMETRY=off`), live `/__admin/health` & memory stats, `~/.aws/emulator/<port>/` credentials & `ca.pem` SHA-256 inspector, container logs, and copyable `bash/zsh`, `fish`, `PowerShell`, and `.env` exports.
   - Native `<dialog>` confirmation before destructive actions (`Stop`, `Restart`, `Remove`, `Delete Bucket`, `Purge Queue`) warning about in-memory state wipe and key/cert rotation.

---

## 5. Craft Floor Guardrails

- Zero eyebrow/kicker labels above headings.
- Zero one-sided vertical accent bars on rounded boxes.
- Zero nested cards or uniform icon+heading+text card grids as page structure.
- Zero emoji/unicode glyphs standing in for icons (`lucide-react` 1.75px stroke only).
- Geometry-matched loading skeletons (no centered spinners); native `<dialog>` reserved for destructive confirmations and `⌘K` palette.
