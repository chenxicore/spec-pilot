# Prototype craft quality

Use these reusable craft checks to complement—not replace—the project's product facts and selected design system. A selected design system owns brand identity, tokens, typography, and component styling. Craft rules improve behavior, clarity, accessibility, and implementation quality; do not overwrite a supplied system with a competing visual language. Treat external examples as methods, never as content or layouts to copy wholesale.

## Select only relevant rules

Start from the product type, primary task, Brief, and actual interaction contract. Apply the checks that matter to those screens instead of adding every possible pattern. Keep one coherent visual direction across the product. If exploration is requested, compare directions for one named component or one bounded screen region; do not generate whole-site variants by default.

## States and controls

- For each core workflow, make the relevant initial, populated, empty, loading, error, success, and disabled states distinguishable. Do not invent asynchronous loading where the prototype has no asynchronous work.
- Forms need persistent labels, appropriate input types, visible validation, preserved user input after errors, and a clear successful result. Buttons, links, menus, and selection controls must use their native semantics.
- Every primary operation must have a visible result in the interface. Keep the result and any dependent counts, rows, summaries, or status labels in sync.
- Keyboard users must be able to reach and operate interactive controls in a sensible order. Preserve visible focus, meaningful accessible names, and sufficient text/control contrast. Honor `prefers-reduced-motion` and keep motion brief, purposeful, and nonessential to understanding.

## Dense and responsive data views

- For tables or record lists, define one source of truth and a clear row/card structure. At a narrow breakpoint choose the presentation that fits the task—such as a compact table with deliberate overflow handling or a card list with essential fields—and keep secondary details reachable.
- If desktop and mobile presentations coexist in the DOM, make their visibility mutually exclusive at every breakpoint. Never show duplicate representations of the same record at once. Keep each interaction target unique in the active viewport; prefer stable, semantic IDs or `data-*` selectors and scope repeated controls to a record container.
- Test empty and populated lists, filtering to zero results and recovering, and adding/updating a record when those actions are in scope. Do not claim a list works based only on a static sample row.
- Reflow the task hierarchy for narrow screens rather than merely shrinking desktop columns. Keep the primary action and essential context visible, prevent page-level horizontal overflow, and avoid overlapping or clipped controls.

## Motion and visual restraint

Use animation only when it clarifies a state change, hierarchy, or spatial relationship. Avoid decorative motion that competes with the main task, blocks input, or creates layout shifts. Keep transitions consistent and respect reduced-motion preferences. Prefer a few deliberate, product-relevant visual decisions over generic ornament or extra dashboard metrics.

## Contextual recommendations — Open Design tokens and component composition

Use the selected company template/design system first. If no basis is selected, Open Design tokens and component anatomy can supply a coherent fallback. Class names such as `.panel`, `.btn` or `.metric` are examples, not acceptance requirements. Preserve existing component APIs instead of requiring these class names.

For operations with meaningful lifecycle stages, a table/kanban toggle may help. Use a slide-over drawer only when keeping list context matters; use a full detail page when the workflow needs more space. Sparklines require real time-series data. Toasts supplement, rather than replace, an observable business result. Search shortcuts are optional and must not intercept typing in form fields.

## Optional style — micro-interactions

When supported by the chosen visual language, `transform: scale(0.98)` can express a button press; it is not mandatory. Keep hover/focus/disabled feedback accessible regardless of style. Motion must respect `prefers-reduced-motion`. Soft elevation and `tabular-nums` are useful for certain surfaces and numeric columns; do not impose them globally.

Colors, border treatments, layout, radius and animation timing belong to the selected design system. Neither a particular brand color nor absence of motion is a failure. User requirements and existing engineering constraints take precedence, followed by the selected template/design system, contextual recommendations and finally optional defaults.

