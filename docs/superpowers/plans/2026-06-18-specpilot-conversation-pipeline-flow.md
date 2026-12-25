# SpecPilot Conversation Pipeline Flow Implementation Plan

> Historical plan: retained for traceability and not the active implementation plan. The current direction is defined in [`../../conversation-workspace.md`](../../conversation-workspace.md); do not execute the tasks below without reconciling them with the current product focus and blueprint.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Change the first-stage product flow from parallel tool pages to a conversation-led project pipeline based on the 2026-06-18 flow design.

**Architecture:** Keep the existing React app and WorkbenchService intact for this phase. Add a lightweight project stage model and adjust visible UI routing: launch conversation first, understanding confirmation before analysis, workbench after draft generation, CLI actions only inside the generated task/execution area.

**Tech Stack:** React, TypeScript, Vitest, Testing Library, Vite.

---

### Task 1: Stage Model and Navigation Contract

**Files:**
- Modify: `src/app/app.tsx`
- Test: `src/app/app.test.ts`

- [ ] **Step 1: Write failing tests**

Add tests asserting:
- `getProjectStage` returns `empty`, `confirming`, and `reviewing`.
- First launch sidebar contains `当前项目` and `项目库`, and does not expose `材料` or `执行`.

- [ ] **Step 2: Verify red**

Run: `pnpm vitest src/app/app.test.ts --run --testNamePattern "conversation pipeline|stage model"`

- [ ] **Step 3: Implement minimal stage helpers and sidebar gating**

Add exported `ProjectStage`, `getProjectStage`, and render `执行`/`材料` only after a generated result exists.

- [ ] **Step 4: Verify green**

Run: `pnpm vitest src/app/app.test.ts --run --testNamePattern "conversation pipeline|stage model"`

### Task 2: Launch Conversation and Understanding Confirmation

**Files:**
- Modify: `src/app/app.tsx`
- Modify: `src/app/styles.css`
- Test: `src/app/app.test.ts`

- [ ] **Step 1: Write failing tests**

Add tests asserting:
- First screen asks `你想做什么项目？`.
- First screen has one primary input and no `生成工作台`.
- After entering one-line website input, the same launch page shows `项目草稿`, `系统理解`, `项目判断`, `页面范围`, `待确认`, and `先按默认生成草案`.
- Clicking `先按默认生成草案` calls `/api/analyze` and opens generated workbench.

- [ ] **Step 2: Verify red**

Run: `pnpm vitest src/app/app.test.ts --run --testNamePattern "conversation pipeline"`

- [ ] **Step 3: Implement minimal UI**

Rename the launch heading and run CTA, add `LaunchUnderstandingPanel`, and wire its draft-generation button to `runAnalysis`.

- [ ] **Step 4: Verify green**

Run: `pnpm vitest src/app/app.test.ts --run --testNamePattern "conversation pipeline"`

### Task 3: Execution Entry After Delivery

**Files:**
- Modify: `src/app/app.tsx`
- Test: `src/app/app.test.ts`

- [ ] **Step 1: Write failing tests**

Add tests asserting:
- Generated topbar does not show `只读任务包` or `导出草案` as primary topbar actions.
- Task package and export remain reachable from workbench tabs/summary after generation.

- [ ] **Step 2: Verify red**

Run: `pnpm vitest src/app/app.test.ts --run --testNamePattern "conversation pipeline|generated workbench"`

- [ ] **Step 3: Implement minimal UI**

Remove task/export from topbar actions and keep them in workbench summary and tabs.

- [ ] **Step 4: Verify app tests**

Run: `pnpm vitest src/app/app.test.ts --run`

### Task 4: Final Verification

**Files:**
- Verify only.

- [ ] **Step 1: Run full verification**

Run: `pnpm run verify`

- [ ] **Step 2: Browser smoke test**

Open `http://127.0.0.1:5192/`, enter `我想要一个医疗器械的官网`, confirm that understanding appears before generated workbench, then generate draft.
