import { Flex, Popover, Spin, Tag } from "antd";
import { ArrowUp, Plus, Sparkles } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { findActiveSlashTrigger, insertSkillMention, searchInvocableSkills, type InvocableSkillMeta } from "../../../src/services/skill-mention-dispatch";
import { getWorkflowSkills } from "./api";
import { ComposerToolDialog } from "./ComposerToolDialog";
import { WorkbenchButton, WorkbenchForm, WorkbenchInput, WorkbenchTextArea } from "./antd-controls";
import "./project-message-composer.css";

type ComposerProps = {
  label: string;
  inputLabel: string;
  submitLabel: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  loading?: boolean;
  maxLength?: number;
  placeholder: string;
  toolsLabel?: string;
  toolsPlacement?: "topLeft" | "bottomLeft";
  submitTitle?: string;
  attachments?: ReactNode;
  feedback?: ReactNode;
  actions?: ReactNode;
  toolbar?: ReactNode;
  enableSkills?: boolean;
};

export function MessageComposer({ label, inputLabel, submitLabel, value, onChange, onSubmit,
  disabled, loading, maxLength, placeholder, toolsLabel = "添加项目内容或操作", toolsPlacement = "topLeft", submitTitle,
  attachments, feedback, actions, toolbar, enableSkills = true }: ComposerProps) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const [skillDialogOpen, setSkillDialogOpen] = useState(false);
  const [skillQuery, setSkillQuery] = useState("");
  const [skillsCatalog, setSkillsCatalog] = useState<InvocableSkillMeta[] | null>(null);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [cursor, setCursor] = useState<number>(value.length);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const loadingSkillsRef = useRef(false);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const toolsId = useId();
  const listboxId = useId();
  const composing = useRef(false);

  async function ensureSkillsLoaded() {
    if (!enableSkills || skillsCatalog !== null || loadingSkillsRef.current) return;
    loadingSkillsRef.current = true;
    setSkillsLoading(true);
    try {
      const result = await getWorkflowSkills();
      setSkillsCatalog(Array.isArray(result.skills) ? result.skills : []);
    } catch {
      setSkillsCatalog([]);
    } finally {
      loadingSkillsRef.current = false;
      setSkillsLoading(false);
    }
  }

  const activeTrigger = enableSkills ? findActiveSlashTrigger(value, cursor) : null;
  useEffect(() => {
    if (activeTrigger && skillsCatalog === null) void ensureSkillsLoaded();
    if (!activeTrigger || activeTrigger.start !== dismissedAt) setDismissedAt(null);
  }, [activeTrigger?.start, activeTrigger?.query]);

  const inlineMatch = activeTrigger && activeTrigger.start !== dismissedAt && skillsCatalog
    ? searchInvocableSkills(skillsCatalog, activeTrigger.query, 8)
    : null;
  const slashMenuOpen = Boolean(inlineMatch && inlineMatch.items.length > 0 && !skillDialogOpen);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [activeTrigger?.start, activeTrigger?.query, inlineMatch?.items.length]);

  useEffect(() => {
    if (!toolsOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setToolsOpen(false);
      toolsTrigger.current?.focus();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [toolsOpen]);

  function applySkill(skillId: string, useTrigger = true) {
    const position = textareaRef.current?.selectionStart ?? cursor;
    const inserted = insertSkillMention(value, skillId, useTrigger ? activeTrigger : null, position);
    onChange(inserted.value);
    setCursor(inserted.cursor);
    setDismissedAt(null);
    setSkillDialogOpen(false);
    setSkillQuery("");
    queueMicrotask(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      try { node.setSelectionRange(inserted.cursor, inserted.cursor); } catch { /* Ignore non-selectable test stubs. */ }
    });
  }

  function openSkillDialog() {
    setToolsOpen(false);
    setSkillQuery("");
    setSkillDialogOpen(true);
    void ensureSkillsLoaded();
  }

  function submit() {
    if (disabled) return;
    setToolsOpen(false);
    onSubmit();
  }

  const dialogMatches = skillsCatalog ? searchInvocableSkills(skillsCatalog, skillQuery, 50) : { items: [], total: 0 };

  return <WorkbenchForm className="project-message-composer" aria-label={label} onSubmit={event => { event.preventDefault(); submit(); }}>
    {slashMenuOpen && inlineMatch && (
      <div id={listboxId} className="composer-skill-popover" role="listbox" aria-label="选择本轮技能">
        {inlineMatch.items.map((skill, index) => (
          <button
            key={skill.id}
            type="button"
            role="option"
            aria-selected={index === highlightedIndex}
            className="composer-skill-option"
            onMouseDown={event => { event.preventDefault(); applySkill(skill.id); }}
          >
            <span className="composer-skill-main">
              <strong>/{skill.id}</strong>
              <small>{skill.description}</small>
            </span>
            <Tag variant="filled">{skill.source === "built-in" ? "官方" : "我的"}</Tag>
          </button>
        ))}
        <div className="composer-skill-footer">
          {inlineMatch.total > inlineMatch.items.length
            ? `已显示 ${inlineMatch.items.length} / 共 ${inlineMatch.total} 项启用技能，继续输入可筛选`
            : "↑↓ 选择 · Enter 插入本轮技能 · Esc 关闭"}
        </div>
      </div>
    )}
    <WorkbenchTextArea
      ref={textareaRef}
      autoSize={{ minRows: 2, maxRows: 7 }}
      rows={2}
      aria-label={inputLabel}
      aria-controls={slashMenuOpen ? listboxId : undefined}
      aria-expanded={slashMenuOpen ? true : undefined}
      value={value}
      maxLength={maxLength}
      onChange={event => {
        onChange(event.target.value);
        setCursor(event.target.selectionStart ?? event.target.value.length);
      }}
      onClick={event => setCursor(event.currentTarget.selectionStart ?? value.length)}
      onKeyUp={event => setCursor(event.currentTarget.selectionStart ?? value.length)}
      placeholder={placeholder}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={event => {
        const ime = composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
        if (ime) return;
        if (slashMenuOpen && inlineMatch) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setHighlightedIndex(index => (index + 1) % inlineMatch.items.length);
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setHighlightedIndex(index => (index - 1 + inlineMatch.items.length) % inlineMatch.items.length);
            return;
          }
          if ((event.key === "Enter" && !event.shiftKey && !event.altKey) || event.key === "Tab") {
            event.preventDefault();
            const chosen = inlineMatch.items[highlightedIndex] || inlineMatch.items[0];
            if (chosen) applySkill(chosen.id);
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            if (activeTrigger) setDismissedAt(activeTrigger.start);
            return;
          }
        }
        if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
        event.preventDefault();
        submit();
      }}
    />
    {feedback}
    <Flex className="project-message-send" align="center" gap={8}>
      {(attachments || enableSkills) && <Popover fresh open={toolsOpen} onOpenChange={next => { setToolsOpen(next); if (next) void ensureSkillsLoaded(); }} trigger="click" placement={toolsPlacement} arrow={false}
        classNames={{ root: "composer-add-popover-shell" }}
        content={<div id={toolsId} className="composer-add-popover" aria-label="项目消息操作"
          onClick={event => { if ((event.target as Element).closest("[data-composer-action]")) setToolsOpen(false); }}>
          {attachments}
          {enableSkills && <WorkbenchButton type="button" data-composer-action onClick={openSkillDialog}><Sparkles size={15} />使用技能</WorkbenchButton>}
        </div>}>
        <WorkbenchButton ref={toolsTrigger} type="button" className="composer-add-button" aria-label={toolsLabel}
          title="添加资料、技能或工具" aria-expanded={toolsOpen} aria-controls={toolsOpen ? toolsId : undefined}><Plus size={18} /></WorkbenchButton>
      </Popover>}
      {toolbar && <div className="composer-inline-controls">{toolbar}</div>}
      <div className="composer-send-actions">
        {actions}
        <WorkbenchButton type="submit" className="composer-send-button" aria-label={submitLabel}
          title={submitTitle || submitLabel} disabled={disabled}>
          {loading ? <Spin size="small" aria-hidden /> : <ArrowUp size={18} />}
        </WorkbenchButton>
      </div>
    </Flex>
    {enableSkills && <ComposerToolDialog title="选择本轮技能" open={skillDialogOpen} onClose={() => setSkillDialogOpen(false)}>
      <div className="composer-skill-dialog">
        <WorkbenchInput
          aria-label="搜索技能"
          placeholder="按名称、描述或来源搜索技能…"
          value={skillQuery}
          onChange={event => setSkillQuery(event.target.value)}
        />
        {skillsLoading ? <p role="status">正在读取启用技能…</p>
          : dialogMatches.items.length === 0 ? <p role="status">没有匹配到可用技能</p>
          : <div className="composer-skill-dialog-list">
              {dialogMatches.items.map(skill => (
                <button key={skill.id} type="button" className="composer-skill-option" onClick={() => applySkill(skill.id, false)}>
                  <span className="composer-skill-main">
                    <strong>/{skill.id}</strong>
                    <small>{skill.description}</small>
                  </span>
                  <Tag variant="filled">{skill.source === "built-in" ? "官方" : "我的"}</Tag>
                </button>
              ))}
            </div>}
      </div>
    </ComposerToolDialog>}
  </WorkbenchForm>;
}
