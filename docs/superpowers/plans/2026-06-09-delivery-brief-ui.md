# Delivery Brief UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the launch experience with a focused creator surface: main-area conversation, structured delivery brief card, slim navigation rail, and workbench handoff.

**Architecture:** Keep the existing React single-file app structure for now, but introduce delivery-brief helpers and a `DeliveryBriefCard` component inside `src/app/app.tsx`. Use CSS class changes in `src/app/styles.css` to make the first screen read as a centered creator, with secondary history/templates below the first decision path.

**Tech Stack:** React 19, TypeScript, Testing Library, Vitest, Vite, existing local API client.

---

### Task 1: Lock The New Product Behavior With Tests

**Files:**
- Modify: `src/app/app.test.ts`

- [ ] Replace tests that expect the left rail to be a conversation coach with tests that expect the left rail to be navigation-only.
- [ ] Add tests for the main-area delivery brief card:
  - It appears in the launch screen.
  - It includes project judgment, page scope, deliverables, execution mode, and result preferences.
  - It contains PRD, HTML prototype, technical design, development plan, acceptance checklist, and local CLI task package.
  - One-line website input exposes website page defaults such as 首页, 产品中心, 资质认证, 联系我们, 产品详情.
- [ ] Run `pnpm vitest src/app/app.test.ts --run` and confirm the new tests fail before implementation.

### Task 2: Implement Delivery Brief Helpers And Component

**Files:**
- Modify: `src/app/app.tsx`

- [ ] Add `getDeliveryBriefSections(...)` to centralize delivery brief copy.
- [ ] Replace the old main `LaunchBriefThread` with `DeliveryBriefCard`.
- [ ] Remove `SidebarConversationCoach` from the left rail render while preserving the compact navigation buttons.
- [ ] Keep product type tabs near the prompt input.
- [ ] Keep recent projects/examples below the core creator path.

### Task 3: Rework Launch Styles

**Files:**
- Modify: `src/app/styles.css`

- [ ] Add delivery brief card styles.
- [ ] Keep desktop left rail at `72px`.
- [ ] Remove narrow-screen requirements that force the sidebar dialogue back into view.
- [ ] Make the launch hero visually calmer: central input, compact tabs, delivery brief, then below-fold history/templates.

### Task 4: Verify In Browser And Tests

**Files:**
- No source edits unless verification reveals layout bugs.

- [ ] Run `pnpm vitest src/app/app.test.ts --run`.
- [ ] Run `pnpm run verify`.
- [ ] Open `http://127.0.0.1:5192/` in the in-app browser.
- [ ] Test desktop and narrow viewport visually.
- [ ] Enter `我想要一个网络安全公司的官网` and confirm the launch screen remains coherent and generation still reaches the workbench.
