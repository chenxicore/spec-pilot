# Prototype output contract

原型交付必须同时包含入口 HTML、所有被入口引用的本地文件、结构化 Brief 和交互契约。交互步骤使用稳定选择器，结果断言使用可见文本、输入值或属性；不要依赖坐标点击或只有截图没有行为的展示。

## Behavior before evidence metadata

A fresh workspace starts with an empty interaction contract. Its starter pages,
styles and scripts provide structure, not evidence that project requirements
are implemented. Implement each in-scope frozen operation's real entry, inputs,
preconditions, state transition and visible business result before binding IDs
or writing assertions. Do not distribute requirement IDs over starter scenarios
by array position, reuse an unrelated sample action, or use viewing an existing
record to stand in for creating/submitting a new one. Local simulation is valid
for a prototype when inputs actually cause the agreed output/state; it does not
prove real API/database behavior. A whole journey follows the same newly created
objects through its operations. Preserve the contract of an existing candidate
when its frozen snapshot matches; a changed snapshot needs new verified mappings.

## Complete journeys and evidence scope

For a frozen Brief with `journeyCoverage: required`, include at least one continuous primary journey for each required viewport. Keep separate state scenarios as well. A journey declares `journey: {goal, outcome}`, maps real `requirementIds`, and starts from a fresh entry page. Put an `expected` assertion on an intermediate step, then assert a concrete final business result. Do not substitute a toast for changed business data.

Example (adapt selectors and facts to the project):
```json
{
  "id": "create-and-find",
  "label": "创建后查询结果",
  "description": "从空输入到结果，再找到刚创建的对象",
  "requirementIds": ["requirement-1"],
  "journey": {"goal": "完成核心操作", "outcome": "结果可重新查询"},
  "steps": [
    {"action": "input", "selector": "#name", "value": "Example"},
    {"action": "click", "selector": "#save", "expected": {"selector": "#records", "text": "Example"}},
    {"action": "input", "selector": "#search", "value": "Example"}
  ],
  "expected": {"selector": "#records", "text": "Example"}
}
```

The prototype may simulate data in a local adapter. This is prototype evidence only, not proof of implemented authorization, API or database persistence. Implementation replays the same journey against the real workspace and adds the requested test/API/database evidence. Non-UI projects use input → public call/command → output/error assertions in actual tests; they have no prototype journey obligation. A genuinely single-action project need not invent extra steps. New planning explicitly selects journeyRequirementIds from prototypeRequirements, rather than treating every analysis/core-loop requirement as one UI journey. Historical frozen Briefs retain their original obligations.

## Read-only assertions and strict bounds

Canonical actions are `click`, `input`, `select`, and `assert`. An independent
`assert` step has a `selector` and a complete `expected` object; it reads state
without clicking, filling, scrolling or requiring an enabled control. Use
`expected.hidden: true` to check hidden elements and `expected.value: ""` for an
empty input. Multiple assertions retain their original order and step indices.
Existing operation-level `steps[].expected` remains supported. Compact
`assert`/`assertVisible` predicates are accepted only when unambiguous;
`assertVisible` means `hidden: false`. Conflicting predicates, unknown assertion
fields, unknown actions and arbitrary `wait` steps are errors, not skipped checks.
A `click` with `value` is invalid: use an actual `input` operation instead.

Every `expected` object needs a CSS `selector`. Optional `text` and `value` are
strings (including an intentional empty string); `hidden` is a boolean.
Attribute assertions use exactly `attribute: {"name": "data-state", "value": "ready"}`,
not an attribute-name map such as `{"class": "sidebar open"}`. Boolean attributes
still use a string value, for example `{"name": "disabled", "value": ""}`.
All supplied predicates must hold. Use separate assertion steps for multiple
attributes, and replace example selectors and results with actual DOM facts.

An assertion-only scenario must declare its initial `stateId`; it is not evidence
that a business operation was executed. Assertions do not count as business
operations. A complete journey still needs
at least two real operations with an intermediate observable result. Ordered
`journey.checkpoints` use the unchanged 1-based step positions and must bind to
real operations. The terminal checkpoint binds to the last real operation;
read-only assertions may follow it but do not replace a required save/query/export.

When the frozen Brief declares `journeyRequirementIds`, each required viewport
needs one valid continuous journey covering that entire primary route in order,
even if `journeyCoverage` is absent. Separate subflows cannot pool their evidence
to replace it. Additional business branches may cover their own valid Brief
requirements, including requirements outside the primary route; do not expand
every branch into the global journey. Each branch's checkpoints must cover every
declared operation-level `requirementIds` entry exactly once, with no undeclared IDs. Requirement
mappings are a set; checkpoint positions express the branch's actual operation
order. A scene covering all primary-route requirements must preserve their frozen
order within its checkpoints. All nonterminal checkpoints need concrete operation
results, and all applicable scenes still need browser evidence at each viewport.
Briefs without ordered journey IDs keep their existing continuous-journey contract.

Keep at most 64 steps per interaction, 16 journey checkpoints and 64 artifact files (root
`specpilot-interactions.json` and `specpilot-brief.json` excluded). Exceeding bounds
is an explicit failure; no steps, requirement mappings or files are truncated.
Keep real mobile-menu, dialog, input, submit and query prerequisites rather than
compressing a long path into the former 12-step budget. Runner deadlines still
apply independently. A separate loading/error/empty state scene uses `stateId`,
real setup steps and a final assertion; it does not need `journey` or checkpoints
unless it genuinely proves a complete business path. Frozen journeys retain
their existing obligations.
Artifact directories contain regular files/directories only, without symlinks.

## Complete state scenarios

An interaction's `id`, `label` and `description` do not replace `stateId`.
Every required state has its own scenario with an exact frozen `stateId`, real
setup steps and a final `expected` asserting that state. In a v2 Brief, include
nonempty `requirementIds` for the actual operation being observed, the actual
frozen `moduleIds`, and real file dependencies. Select by behavior; do not assign every state to the first
requirement, infer mappings from array position, or use a primary-journey proof
as a standalone state requirement. Preserve custom state IDs exactly.

Each scenario starts at a fresh entry page. Empty steps only describe a state
naturally visible there; loading/error/empty/success/restricted states normally
need their real input, navigation or submit prerequisites. Do not create hidden
markers or special state-only buttons. Loading and success retain independent
final assertions. Read `stateScenarioProtocol` in the repair contract and local
check result; fix invalid state objects in place while preserving their IDs.
Those files provide field guidance, never proof of browser acceptance.

## Acceptance ownership in new plans

The platform inventories every analyzed scope/core-loop source without deleting
or truncating requirements. New planning must assign each required source through
`acceptancePlan`; explicit `out:` boundaries remain in the frozen source inventory.
`prototypeRequirements` are the UI simulation contract. `journeyRequirementIds`
select an ordered primary-path subset; independent UI requirements (for example
login or configuration) still need their own mapped interaction evidence. Do not
remove them just because the primary journey passes. A collection of independent
single-operation tools may declare an empty journey with an explicit
`journeyExclusionReason`; each tool still requires independent evidence, rather
than an artificial click sequence joining unrelated functions.

New requirements may declare `proof: "operation"` (also the default when omitted)
or `proof: "primary-journey"`. A primary-journey requirement proves the complete
ordered route, not another operation: retain its ID in the complete journey's
`requirementIds`, but never add it to `journeyRequirementIds` or a checkpoint.
Each source assignment containing that proof must also bind the full operation
route (at least two requirements). Every required viewport needs one valid
continuous journey containing all route operations and proof IDs, with real
intermediate/final results and current browser evidence. Isolated clicks,
separate fragments, or a desktop-only result cannot prove it. Do not reclassify
old frozen requirements from their wording or edit a frozen Brief during repair.

Sources without a prototype representation need an explicit exclusion rationale,
not a business-keyword blacklist. Real persistence, restore and health requirements
remain assigned to implementation tasks with appropriate test/API/database evidence;
a simulated button or toast does not satisfy those obligations. Prototype-only or
plan-only goals retain explicit reasons for deferring implementation rather than
inventing executable tasks. Non-UI projects have no prototype requirements.

The frozen Brief includes the source inventory and assignments. Artifact generation
and targeted repair must not rewrite that plan, change requirement IDs, or broaden
or shrink its journey. A task-package rebuild may change implementation assignments,
but must retain frozen prototype ownership and scope. Edited source or task text
invalidates old mappings; rebuilding a task package is not approval or proof that
its requirements have passed.
