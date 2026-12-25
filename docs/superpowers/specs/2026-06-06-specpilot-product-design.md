# SpecPilot Product Design

## Goal

Build a locally runnable SpecPilot workbench that turns mixed product inputs into a structured project context, PRD, prototype, development plan, and local `.specpilot` artifacts.

## Product Scope

The deliverable is a complete local product slice, not a static mockup. It supports:

- Adding idea, requirement, prototype, frontend, backend, API, database, and test materials.
- Automatically classifying materials and extracting structured signals.
- Building a unified `ProjectContext`.
- Showing completeness scores, missing questions, conflicts, assumptions, PRD, pages, prototype, and development plan.
- Detecting local Coding CLI tools through a Local Bridge API.
- Exporting `.specpilot`, `prototype`, and `reports` files into the current workspace.

The first version does not automatically modify arbitrary user projects. It prepares safe, reviewable context and includes the adapter boundary needed for future Codex CLI execution.

## Architecture

SpecPilot is a TypeScript monorepo-style single app:

- `src/domain`: pure business logic for input analysis, context building, completeness, and document generation.
- `src/services`: application service that coordinates domain operations.
- `src/server`: Express Local Bridge API for CLI detection and artifact export.
- `src/app`: React workbench UI.

Domain logic is isolated and tested with Vitest. The server and UI call the same service so the product behavior is consistent.

## UX

The first screen is the usable workbench. It has a compact operational layout:

- Left rail: input materials and workflow actions.
- Main panel: project state, completeness, PRD, prototype preview, and development plan tabs.
- Right rail: missing questions, conflicts, CLI status, and artifact export status.

The UI uses restrained product-tool styling, icons for actions, stable tab controls, dense but readable panels, and no marketing landing page.

## Error Handling

All API errors return structured JSON with `code`, `message`, and optional `details`. UI actions show inline status messages. Export creates deterministic files and reports the written paths.

## Testing

Core behavior is covered by Vitest:

- Material classification.
- Project context generation.
- Completeness scoring.
- PRD, prototype, and development plan generation.
- Artifact manifest generation.

Build verification covers TypeScript compilation and Vite production output.

