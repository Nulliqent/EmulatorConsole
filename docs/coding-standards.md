# Coding Standards (React + TypeScript)

This repository adopts the [React + TypeScript Style Guide](https://react-typescript-style-guide.com/) as its coding standard for frontend React and TypeScript code.

## Core Principles

- **Minimal Mental Overhead**: Keep code easy to scan with predictable structure and naming.
- **Clarity Over Flexibility**: Prefer one clear, uniform pattern over supporting multiple styles.
- **Encapsulation**: Co-locate components, hooks, utilities, styles, and tests by feature.
- **No Unnecessary Abstraction**: Avoid premature wrappers, excessive prop drilling, and speculative abstractions.
- **Early Returns for Simplicity**: Return early for loading, error, and guard conditions to keep nesting flat.
- **Separation of Concerns**: Keep business logic in hooks or pure utility functions rather than inside JSX.

## Folder & Import Structure

- Organize features in self-contained folders (e.g., `consoles/`, `components/`, feature folders).
- Keep feature-specific hooks, constants, utilities, and types inside the feature folder; promote to shared directories only when reused across multiple features.
- Keep barrel files (`index.ts`) feature-scoped rather than app-wide to avoid circular dependencies and poor tree-shaking.
- **Avoid wildcard (`import * as ...`) imports**; prefer explicit named imports.

## Component Structure & Ordering

- Always use functional components (`export const MyComponent = (...) => { ... }`).
- Aim to keep components focused and under ~150 lines; split when handling multiple responsibilities or deeply nested JSX.
- Follow a consistent internal order:
  1. Hooks (`useState`, custom hooks, refs, etc.)
  2. Non-function variables & derived constants
  3. `useEffect` hooks (with a blank line separating them from other hooks)
  4. Event handlers & helper functions (separated by blank lines)
  5. Return statement (JSX), preceded by a blank line
- Use inline single-line early returns for loading/error/empty states without unnecessary braces.

## Functions & Return Placement

- Keep **max cyclomatic complexity at 20** per function; extract helper functions when branching grows beyond that.
- Keep functions flat with early returns instead of nested `if / else` blocks.
- Use `PascalCase` for component names and `camelCase` for functions, variables, and hooks.
- Add a blank line before a mid-function `if`, and before a JSX `return` after logic.

## Types & Interfaces

- Use `interface` for functional component props (`interface MyComponentProps { ... }`).
- Use `type` for everything else (utility types, hook return values, API payloads, unions).
- Use `Pick<>`, `Omit<>`, and `Extract<>` to derive subsets and narrow unions cleanly.

## Comments & Documentation

- Favor self-explanatory names over comments; refactor unclear logic before adding comments.
- Comment only **why** (non-obvious constraints, workarounds, browser/API quirks), never **what**.
- Use JSDoc `/** @todo ... */` for future work (not `// @todo`), and `/** @see ... */` for external references.
- Extract complex `useEffect` logic into named functions instead of cluttering effects with inline comments.
