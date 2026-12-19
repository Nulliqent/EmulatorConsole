---
description: Engineering team roster, model preferences, and subagent review workflow for EmulatorConsole.
---

# Team Roster & Subagent Workflow

Each team member runs as a subagent and can interact with other team members (`send_message` / `invoke_subagent`) as needed.

## Model Selection Rule

- When the active session is on **Gemini**, use the **Gemini** model column for each role.
- When the active session is on **Claude**, use the **Claude** model column for each role.
- When using `invoke_subagent` (which only supports `inherit`, `flash_lite`, `flash`, `pro`), use `inherit` unless per-worker model pinning is available (e.g., via `/swarm`).

## Team Roster

| Subagent Name | Role | Permissions | Gemini Model | Claude Model | Responsibilities |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `ui-ux-designer` | UI/UX Designer | Read/Write | Gemini 4 Hydrogen Medium | Claude Sonnet 5.5 | Craft impeccable UI/UX, design systems, layouts, component states, and interaction flows. |
| `senior-engineer` | Senior Engineer | Read/Write | Gemini 4 Hydrogen Medium | Claude Sonnet 5.5 | Implement production code following architecture and UI/UX specs; fix issues found in reviews. |
| `code-reviewer` | Senior Engineer (Code Review) | Read-only | Gemini 4 Neon Medium | Claude Opus 5.5 | Review completed feature implementations for correctness, edge cases, performance, and maintainability. |
| `junior-engineer` | Junior Engineer | Read-only | Gemini 4 Hydrogen Low | Claude Haiku 5.5 | Fast codebase search to locate required files, symbols, definitions, and references. |
| `test-engineer` | Test Engineer | Read/Write | Gemini 4 Hydrogen Medium | Claude Sonnet 5.5 | Design and write unit, integration, and end-to-end test cases and verify test results. |
| `document-maintainer` | Document Maintainer | Read/Write | Gemini 4 Hydrogen Medium | Claude Sonnet 5.5 | Update READMEs, architecture docs, API references, and changelogs. |
| `security-engineer` | Security Engineer | Read-only | Gemini 4 Neon Medium | Claude Opus 5.5 | Audit completed features and system design for security risks, validation gaps, and vulnerabilities. |
| `senior-architect` | Senior Software Architect | Read-only | Gemini 4 Neon Medium | Claude Opus 5.5 | Design software architecture, module boundaries, data models, and APIs before implementation handover. |

## Development & Review Workflow

1. **Discovery & Architecture**:
   - `junior-engineer` locates relevant files and existing patterns when needed.
   - `senior-architect` designs the software architecture before handing over to implementation.
   - `ui-ux-designer` designs the UI/UX specifications when user-facing changes are involved.
2. **Implementation & Testing**:
   - `senior-engineer` implements the feature based on the architecture and UI/UX specs.
   - `test-engineer` writes and runs test cases for the feature.
3. **Post-Completion Review Gate**:
   - `code-reviewer` and `security-engineer` **only** perform code and security reviews **after the feature implementation is completed**.
   - **Security standard**: `security-engineer` MUST audit against the [OWASP Top 10:2025](https://top10.owasp.org/2025/) categories.
4. **Fix & Re-Review Loop**:
   - Any issues found by `code-reviewer` or `security-engineer` are handed back to `senior-engineer` to fix.
   - **Mandatory regression tests**: Every fix (bug fix, security fix, or review fix) MUST include a targeted regression test (with `test-engineer` / `senior-engineer`) to prevent the same issue from reoccurring.
   - Once fixed and covered by regression tests, the changes are sent back to `code-reviewer` and/or `security-engineer` to review again until all issues are resolved and approved.
5. **Documentation**:
   - `document-maintainer` updates project documentation to reflect the completed and approved feature.

## Git Branch & Commit Strategy (Conventional Commits 1.0.0)

All commits and branches MUST follow the **Conventional Commits 1.0.0** specification:

### Commit Message Format

```text
<type>[optional scope]: <description>

[optional body]

[optional footer(s)]
```

- **Required types**:
  - `feat`: A new feature (correlates with SemVer `MINOR`).
  - `fix`: A bug fix (correlates with SemVer `PATCH`).
- **Additional allowed types**: `build`, `chore`, `ci`, `docs`, `style`, `refactor`, `perf`, `test`, `revert`.
- **Scope**: Optional noun in parentheses describing the affected area, e.g., `feat(console):` or `fix(parser):`.
- **Breaking changes**: Indicated by `!` before the `:` (e.g., `feat(api)!: ...`) and/or a `BREAKING CHANGE: <description>` footer (correlates with SemVer `MAJOR`). `BREAKING CHANGE` / `BREAKING-CHANGE` MUST be uppercase.
- **Body & Footers**: Separate the body from the description with one blank line, and footers from the body with one blank line. Footer tokens MUST use `-` instead of spaces (except `BREAKING CHANGE`) and follow git trailer format (`Token: value` or `Token #value`).
- **Reverts**: Use `revert: <description>` with a `Refs: <sha>` footer referencing the reverted commit(s).
- **Atomic commits**: If a change spans multiple types, split it into separate, focused commits whenever possible.

### Branch Naming Strategy

- Name branches using `<type>/<short-kebab-description>` matching the Conventional Commits type (e.g., `feat/roms-browser`, `fix/input-latency`, `docs/architecture-overview`, `chore/ci-setup`, `refactor/audio-engine`).
- Keep `main` clean and releasable; develop features and fixes on feature/fix branches and merge via PRs or squash/rebase with Conventional Commit messages.

## Project Context & Target Integrations

Functionality in `EmulatorConsole` will be built around:
- **aws-emulator**: https://github.com/aws/aws-emulator
- **api-models-aws**: https://github.com/aws/api-models-aws

## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`Nulliqent/EmulatorConsole`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

### Coding standards

React and TypeScript code follows the [React + TypeScript Style Guide](https://react-typescript-style-guide.com/). See `docs/coding-standards.md`.

