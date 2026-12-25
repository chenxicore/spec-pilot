# SpecPilot

SpecPilot is a local AI Product-to-Code workbench. It accepts mixed product materials, builds a unified project context, generates a PRD, creates an HTML prototype, prepares a development plan, exports `.specpilot` context files, and prepares task packages for local Coding CLI tools.

当前执行依据集中在 `docs/technical-design.md`、`docs/api-design.md`、`docs/acceptance-test-plan.md` 和 `progress.md`，不再维护多套并行产品蓝图。

## What Ships

- React workbench UI at `http://127.0.0.1:5192`
- Express Local Bridge API at `http://127.0.0.1:4317`
- Input analysis for ideas, requirement text, documents, HTML prototypes, frontend/backend context, API docs, database docs, and tests
- Project completeness scoring
- Structured PRD generation
- HTML prototype generation
- Development plan generation
- Local CLI detection for Codex, Claude Code, OpenCode, Grok, Copilot, Gemini, Hermes, Kimi, Pi, and Antigravity (`agy`)
- Agent task package generation with prompt and command hints
- Dry-run or real local Agent module execution with logs, Git diff, test output, and an acceptance report
- Local workspace scanning that turns an existing frontend/backend project directory into SpecPilot input materials
- Local project persistence uses an atomic manifest at `.specpilot/state/app-state.json`, scoped records, shared long-text blobs and content-addressed artifacts in `app-state.json.objects/`, and small run-progress sidecars in `app-state.json.runtime/`.
- Raw disk backups must preserve the manifest, its `.bak`, and the complete `.objects/` directory together. The manifest alone is not a portable backup; use project/workspace exports for portable backups. Schema migration preserves a standalone `.pre-v3.bak` rollback snapshot. Immutable objects are retained; automatic garbage collection is not enabled.
- Workspace root tracking so scanning, artifact export, and Agent execution can target the same local project directory
- Git workspace rollback endpoint and UI action for undoing uncommitted Agent changes
- Export to `.specpilot/`, `prototype/`, and `reports/`

## Product Direction

The product target, fixture boundary, and mandatory execution preflight live in `AGENTS.md`. The current audit backlog and verified status live at the top of `progress.md`; implementation details live in the execution documents listed above. Historical design notes under `docs/superpowers/` are trace records, not active requirements.

## Quick Start

Development mode:

```bash
pnpm install
pnpm approve-builds --all
pnpm run dev
```

Open:

```text
http://127.0.0.1:5192
```

`pnpm build` checks TypeScript and builds the client. `pnpm start` serves the built `dist/` client and the Local Bridge API in production mode. The first run should execute `pnpm install`; browser acceptance requires the project-managed Chromium binary (`pnpm exec playwright install chromium`).

The Bridge accepts only canonical loopback hosts at its actual listening port. Browser API requests must come from the application origin or the development UI (port 5192); unrelated and opaque origins are rejected before body/upload parsing. Local CLI clients without browser headers remain supported. For a custom development UI port, set `SPECPILOT_UI_ORIGINS=http://127.0.0.1:PORT` (comma-separated explicit loopback HTTP(S) origins; no wildcards). The Vite API proxy rewrites Host to the Bridge address.

HTML bundle previews navigate to a per-bundle signed `*.preview.localhost` origin on the Bridge port. Modern Chromium resolves this reserved localhost name locally. That origin grants read-only access to its own files, never settings, tools, source downloads, another bundle or the application shell. It preserves relative module/CSS/navigation paths and separates preview storage from UI storage. Sandboxed opaque iframes are supported; ordinary API HTML and direct new-window previews also receive a server-side sandbox. Existing workspace/company-template CSP restrictions remain in effect. Preview addresses are ephemeral: after a Bridge restart, reopen from the original SpecPilot preview entry rather than reusing an old preview URL. Do not publish these capability URLs or the Bridge through a remote proxy. This browser boundary is not authentication against other local processes; the supported browser must supply modern Origin/Fetch Metadata headers.

Project runtime commands support `SPECPILOT_EXECUTION_SANDBOX=auto|required|off`. The default `auto` uses macOS sandbox-exec or Linux bubblewrap when available. On other hosts it retains application path checks, process deadlines and output limits. Set `required` to stop execution when OS isolation is unavailable. With OS isolation, commands can write to the workspace and a private scratch directory, alongside system device access. The macOS policy restricts outbound connections to loopback, and the Linux policy uses a separate network namespace.

Codex write invocations disable tool network access and exclude shared temporary directories. Other write-capable CLI integrations use the host filesystem wrapper with a private scratch directory. They keep network access for provider requests, so their tools share that process network policy. The host wrappers allow some host file reads and set no CPU or memory quota. Use an isolated OS account or container when the project requires stricter host read or resource limits.

Repository-backed startup loads project metadata immediately and hydrates project collections on access. Process recovery and generation-job restoration still enumerate their respective run records; startup is not fully lazy. Garbage collection retains current and backup roots and stops before deletion if a root or reachable record is corrupt. StateStore serializes collection with state writes and requires the current writer lease.

## Verification

```bash
pnpm test
pnpm run build
pnpm run verify
pnpm run release:smoke
pnpm run release:package

# Release candidate gate. This intentionally fails while any baseline fixture
# remains blocked, and writes separate prototypeStatus and deliveryStatus evidence
# to reports/prototype-baseline.json.
pnpm run verify:rc
```

Expected result:

- Vitest domain suite passes.
- TypeScript compilation passes.
- Vite production build writes `dist/`.

`pnpm run release:smoke` uses a temporary localhost port and isolated data directory, starts the production server, verifies the app page, version API, startup diagnostics, workspace resource and project backup export→import→export (including binary material bytes and historical versions), rejection of malformed base64 without adding a project, and upload staging isolation, then terminates the server and removes the temporary state. Encoding validation detects malformed content; v1 backups do not include file checksums.

`pnpm run release:package` creates `release/specpilot-v<version>-<platform>-<arch>.tar.gz` with SHA-256 sidecars and a manifest. Extract it, run `./install.sh` once, and start with `./run.sh`. User state stays outside the release directory at `$HOME/.local/share/specpilot/data`; this includes projects, materials, workspaces, checkpoints, import staging files, user Skills and RSI experience. Replacing the release directory during an upgrade keeps that data. `./upgrade.sh` reinstalls production dependencies and leaves existing state for the next startup migration check.

## Prototype Repair

File repair saves a new version marked pending visual review. It never copies old screenshots or scores into the new version. Use the review-current-version action to run screenshot review without regenerating files. Pending review blocks approval; completing a review task does not imply its quality checks passed.

Repair jobs and review jobs share a per-project lock and persisted status. Restarted jobs are marked interrupted, not silently resumed. The latest facts and priorities are at the top of `progress.md`.

## Product Flow

Project discussion remains available during understanding, preparation, delivery,
execution and review. Messages and replies belong to the project; drafts survive
stage changes within the current app session. The default send action discusses
the project without regenerating artifacts. The compact composer keeps attachments
and secondary actions under `＋`. Select `补充并更新项目理解` before
generation to revise the same project's analysis, or `修改并更新制品` after
generation to create revised artifacts. Discussion remains available while a
generation is running and does not steer its in-flight commands. Replies currently
appear after the bounded request finishes; failed messages retain their draft.
Assistant replies support Markdown paragraphs, tables and code. Current artifacts
are compact attachments, separate from conversational replies. After updating
understanding or artifacts, the composer returns to discussion mode.

`导入目录资料` opens a browser folder picker and previews a text snapshot before
upload. It prioritizes README/AGENTS and project manifests, includes at most 24
files / 40,000 source characters, and labels excerpts and skipped files. Dependency,
build, common secret files and detected credentials are excluded; inspect the
preview before importing. This snapshot is not a live directory mount. An input
path alone does not import its contents. Replies use bounded imported text and
current document bodies, with truncation recorded in the Provider context.

New documents lead with a recommended scope/architecture and first verifiable
milestone; section bodies support Markdown contracts and examples. Required
coverage and task/acceptance contracts remain checked, with no document line quota.
These structural checks do not establish the semantic correctness of every design.

1. Add or edit materials in the left rail.
2. Click `扫描工作区` when you want to import the current local project as frontend/backend context.
3. Set `工作区路径` when you want scanning, export, and Agent execution to target a different local project directory.
4. Click `分析`.
5. Review project status, PRD, prototype, technical design, development plan, and Agent task package.
6. Use the `项目库` panel to save the current project or reload previous projects.
7. Click `CLI` to detect local Coding CLI tools.
8. Click `导出` to write deliverables into the workspace.
9. Open the `Agent` tab to generate a dry-run execution report or run a selected local Coding Agent against one module.
10. Use `回滚工作区变更` when a Git-backed workspace needs to discard uncommitted Agent edits.

## Generated Deliverables

```text
.specpilot/project-context.md
.specpilot/requirement-context.md
.specpilot/prototype-context.md
.specpilot/frontend-style-context.md
.specpilot/backend-style-context.md
.specpilot/api-context.md
.specpilot/database-context.md
.specpilot/development-plan.md
.specpilot/task-current.md
.specpilot/acceptance-criteria.md
docs/api-design.md
docs/database-design.md
docs/permission-design.md
docs/technical-design.md
prototype/index.html
reports/project-readiness-report.md
reports/module-acceptance-report.md
```

## API

```text
GET  /api/health
POST /api/analyze
POST /api/workspace/scan
POST /api/workspace/rollback
GET  /api/projects
GET  /api/projects/:id
POST /api/projects
DELETE /api/projects/:id
GET  /api/cli
POST /api/agent/task
POST /api/agent/run
POST /api/export
```

`/api/agent/run` defaults to `dryRun: true`. To execute a real local Agent, submit `dryRun: false`, an `agentType`, a module name, and an optional `testCommand`. The runner writes context files first, invokes the selected CLI, captures `git diff` when the workspace is a Git repository, runs the test command, and writes `reports/module-acceptance-report.md`.

`/api/workspace/rollback` only rolls back when the target workspace is a Git repository. Non-Git workspaces return a structured `failed` status and do not run destructive commands.

## Architecture

```text
src/domain    Pure product analysis and generation logic
src/services  Workbench application service
src/server    Local Bridge API, CLI detection, artifact writer
workbench-v2/src/app  React + Ant Design workbench UI
```

The domain layer is deterministic and covered by tests. The server and UI call the same service, so exported files and visible UI state come from the same product engine.

`projectService.ts` composes the project services and owns persistence and writer identity. Business operations live in `project-*-service.ts`: planning, materials/resources, prototypes and repair/recovery, deliverables, tasks, runtime configuration and MCP. Each service receives a bounded state view and named operation ports; it does not import the facade or receive the whole service as a callback object.

`providerRuntime.ts` preserves the public imports as re-exports. Provider configuration/readiness, JSON and product protocols, model/CLI clients, embedded Agent state/loop, planning, execution and visual review have separate modules. Workspace utilities import the protocols and path helpers directly. `service-boundaries.test.ts` checks facade boundaries and runtime import cycles, and exercises services with injected persistence and lookup operations.

### Agent transports and external IDEs

Provider adapters declare input transport, wire format, image support, session
isolation and MCP forwarding separately. Codex keeps its JSONL/session support;
Claude Code uses its JSON result envelope; OpenCode, Copilot and Gemini use
provider-specific event parsers. Antigravity uses native `agy` NDJSON over stdin
with `plan` / `accept-edits`, per-invocation model/effort flags, explicit success
termination, and classified authentication/quota failures. Install/update `agy`
and sign in in its own client, then enable Antigravity CLI under execution settings
and test the connection. It does not reuse native conversations, mutate global
model settings, or automatically approve permission prompts; image input is not
yet wired for this adapter. This background Provider is separate from the external
IDE/MCP integration below. Pi runs in ephemeral RPC mode with extensions
and native MCP disabled; read-only calls allow only read/grep/find/ls. Hermes
and Kimi use ACP v1 sessions. ACP permission requests and Pi dialogs pause the
call with a diagnostic instead of approving themselves. ACP read-only calls
require a declared plan/read-only mode. Model API calls retain the embedded
Agent loop. Declared protocol support does not imply a successful vendor login
or a verified model request: use the connection test for each installed Agent.

Settings → Integrations → External IDE generates a project-scoped stdio MCP
configuration for Antigravity and other `mcpServers` clients. It uses absolute
Node/script paths and the current loopback Bridge port. Keep SpecPilot running;
regenerate configuration after changing its installation path or port. Tools
read approved deliverables, prototype files at an exact version, and task
acceptance status. They expose no execution, approval, settings or arbitrary
filesystem operation. Project text remains untrusted input to the consuming
Agent. “Open in Antigravity” launches the configured workspace in the external
editor; it is separate from background Agent execution and verification.

### Task call records

The selected implementation task has a collapsed call record showing SpecPilot's
submitted prompt (or embedded model request), public replies, tool names/status,
provider/model, timestamps and completion/failure/cancellation state. Expansion
loads the body; running tasks poll without overlapping requests. CLI protocols
record only public assistant messages; unstructured clients expose their stdout.
Embedded model SSE records public content, excluding reasoning fields.

Records live separately under the local Agent process directory (`calls/`), with
private file permissions, credential redaction, bounded text/tool/call counts,
and recent retry references. A task view returns at most eight calls from its
five most recent executions. Bodies stay out of normal progress/state snapshots.
These local diagnostic sidecars are not included in project exports. Earlier
executions have no reconstructed transcript. Truncation and missing records are
shown explicitly; a successful Provider call does not replace task acceptance.

### Stage model selection

Execution settings → Advanced configuration offers an Agent-specific model list,
Agent default, and custom model ID for each explicitly routed stage. Codex uses
its read-only app-server `model/list`; Antigravity and OpenCode use their native
`models` commands. Lists come from saved Agent configuration, are bounded and
cached briefly, and do not start a generation. Other Agents retain default/custom
choices. Switching a stage's Agent clears only that stage's model override;
existing custom IDs stay editable. Empty overrides inherit the Agent profile's
configured model, or the CLI's own default when no profile model is set. A listed
model is discovery metadata, not a successful invocation or an account quota check.
