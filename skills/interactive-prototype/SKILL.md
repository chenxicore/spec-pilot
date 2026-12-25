---
name: interactive-prototype
version: 3
description: 生成高保真、可点击、可作为前端实现依据的原型。
---

# Interactive prototype

先读取项目 Brief、资料、选定的样板/设计体系/资源和现有原型。原型要体现项目自身的目标、信息架构、视觉层级和核心路径，不套用无关的官网或通用 CRUD 壳。

## 实施顺序

显式选中的样板提供可编辑的结构和样式底稿。保留与需求匹配的布局、对齐、层级和组件样式。样板里的示例交互和空交互契约都不能作为本项目的行为证据。先按冻结需求实现真实入口、输入、处理和业务结果，再从最终行为编写交互映射与断言，最后完善视觉细节。不要按需求数组位置给模板搜索/导出/提示分配需求ID，也不要把查看旧对象当作新建提交。局部修复限于当前问题，保留未涉及行为与冻结快照。

## 输出契约

- 在 `artifact/` 生成真实可运行的 HTML 原型，入口为 `artifact/index.html`。
- 每个真实界面和关键状态都要可到达；核心操作必须有可见结果。
- 将最终 Brief 保存为 `artifact/specpilot-brief.json`，交互契约保存为 `artifact/specpilot-interactions.json`。
- 完成后按质量规则自检，并为后续前端实现保留页面结构、设计变量、组件状态和资源引用。

## 参考资料

交互协议以 `prototype-output-contract.md` 为准。遇到构图、组件细节或视觉修复问题时，再查看对应的 `composition-playbook.md`、`craft-quality.md` 或 `visual-review-loop.md` 章节。已选样板的适用构图优先于手册中的通用建议。
