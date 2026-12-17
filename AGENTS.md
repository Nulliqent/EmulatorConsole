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
4. **Fix & Re-Review Loop**:
   - Any issues found by `code-reviewer` or `security-engineer` are handed back to `senior-engineer` to fix.
   - Once fixed, the changes are sent back to `code-reviewer` and/or `security-engineer` to review again until all issues are resolved and approved.
5. **Documentation**:
   - `document-maintainer` updates project documentation to reflect the completed and approved feature.
