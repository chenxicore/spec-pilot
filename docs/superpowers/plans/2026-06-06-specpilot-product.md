# SpecPilot Product Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a locally runnable SpecPilot workbench from the existing product proposal.

**Architecture:** Use pure TypeScript domain modules for analysis and generation, an Express Local Bridge for filesystem/CLI actions, and a React/Vite UI for the workbench. Keep generation deterministic so it can be tested and exported.

**Tech Stack:** Node.js, TypeScript, React, Vite, Express, Vitest, Testing Library, Lucide React.

---

### Task 1: Project Skeleton And Failing Domain Tests

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vite.config.ts`
- Create: `vitest.config.ts`
- Create: `index.html`
- Create: `src/domain/specpilot.test.ts`

- [x] **Step 1: Write tests first**

Add tests for input classification, context generation, completeness, PRD generation, prototype generation, development planning, and artifact manifests.

- [x] **Step 2: Run tests to verify they fail**

Run: `npm test -- --run`

Expected: fail because domain modules are not implemented yet.

### Task 2: Core Domain Engine

**Files:**
- Create: `src/domain/types.ts`
- Create: `src/domain/input-analyzer.ts`
- Create: `src/domain/context-builder.ts`
- Create: `src/domain/completeness.ts`
- Create: `src/domain/generators.ts`

- [ ] **Step 1: Implement minimal domain logic**

Implement deterministic extraction heuristics for roles, modules, pages, fields, workflows, APIs, database hints, assumptions, missing questions, and conflicts.

- [ ] **Step 2: Run tests**

Run: `npm test -- --run`

Expected: all domain tests pass.

### Task 3: Local Bridge Service

**Files:**
- Create: `src/services/workbench-service.ts`
- Create: `src/server/index.ts`
- Create: `src/server/cli-adapters.ts`
- Create: `src/server/artifact-writer.ts`

- [ ] **Step 1: Add API endpoints**

Expose `/api/analyze`, `/api/cli`, `/api/export`, and `/api/health`.

- [ ] **Step 2: Verify build**

Run: `npm run build`

Expected: TypeScript and Vite build succeed.

### Task 4: Workbench UI

**Files:**
- Create: `src/app/main.tsx`
- Create: `src/app/app.tsx`
- Create: `src/app/api-client.ts`
- Create: `src/app/styles.css`

- [ ] **Step 1: Implement the UI**

Build the actual workbench first screen with input material management, analysis, tabs, prototype preview, CLI detection, and export.

- [ ] **Step 2: Verify UI build**

Run: `npm run build`

Expected: production build succeeds.

### Task 5: Runtime Verification

**Files:**
- Use app runtime and generated artifacts.

- [ ] **Step 1: Run automated tests**

Run: `npm test -- --run`

Expected: all tests pass.

- [ ] **Step 2: Run production build**

Run: `npm run build`

Expected: build succeeds.

- [ ] **Step 3: Start dev server and verify in browser**

Run: `npm run dev`

Expected: workbench renders, analysis works, export writes files.

