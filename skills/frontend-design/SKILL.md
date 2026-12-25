---
name: frontend-design
version: 1
description: 按项目形态组织可运行界面，继承已选模板并验证完整交互。
stages: prototype,implementation,repair
capabilities: ui
---

# Contextual frontend design

Use the approved brief and existing UI as the contract, not a universal dashboard recipe.

1. Preserve selected template structure, shared tokens and user-requested visual language.
2. Make the primary task discoverable; keep navigation and feedback consistent across the pages that actually exist.
3. Implement the full journey, including intermediate state changes and visible results, not just clickable controls or success toasts.
4. Use native controls, keyboard focus, readable type and appropriate responsive layouts. Respect reduced motion.
5. Drawers, card reflow, animation, search shortcuts and sparklines are optional patterns. Use them only when the task and selected design support them.
6. Prototype local adapters demonstrate interactions only. Implementation acceptance requires real tests of the requested data, permission and persistence behavior.
