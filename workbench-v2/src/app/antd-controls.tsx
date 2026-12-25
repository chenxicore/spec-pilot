import { Button, Card, Checkbox, Collapse, Empty, Form, Input, InputNumber, Modal, Radio, Segmented, Select, Spin, Upload, type UploadRef } from "antd";
import { Children, Suspense, isValidElement, useCallback, useEffect, useEffectEvent, useId, useRef, useState, type ComponentPropsWithRef, type ReactNode, type Ref } from "react";

function useNativeRef<Element>(ref: Ref<Element> | undefined) {
  return useCallback((element: Element | null) => {
    if (typeof ref === "function") return ref(element);
    if (ref) ref.current = element;
  }, [ref]);
}

export function WorkbenchSurface({ children, ...props }: ComponentPropsWithRef<"div">) {
  return <Card size="small" styles={{ body: { display: "contents" } }} {...props}>{children}</Card>;
}

export function WorkbenchEmpty({ description, className, ...props }: Omit<ComponentPropsWithRef<"div">, "children" | "ref"> & { description: ReactNode }) {
  return <Empty {...props} className={className} image={false}
    styles={{ image: { display: "none" }, root: { marginInline: 0 } }}
    description={description} />;
}

export function WorkbenchButton({ type = "submit", ref, className, children, color: _color, ...props }: ComponentPropsWithRef<"button">) {
  const nativeRef = useNativeRef(ref);
  const classes = className?.split(/\s+/) ?? [];
  const primary = classes.includes("primary-button");
  return <Button
    {...props}
    ref={element => nativeRef(element instanceof HTMLButtonElement ? element : null)}
    type={primary ? "primary" : classes.includes("text-button") ? "text" : "default"}
    danger={classes.includes("danger")}
    className={className}
    htmlType={type}
    autoInsertSpace={false}
  >{children}</Button>;
}

export function WorkbenchInput({ ref, size, ...props }: ComponentPropsWithRef<"input">) {
  const nativeRef = useNativeRef(ref);
  return <Input {...props} ref={element => nativeRef(element?.input || null)} htmlSize={size} />;
}

export function WorkbenchTextArea({ ref, ...props }: ComponentPropsWithRef<"textarea"> & { autoSize?: { minRows?: number; maxRows?: number } }) {
  const nativeRef = useNativeRef(ref);
  return <Input.TextArea {...props} ref={element => nativeRef(element?.resizableTextArea?.textArea || null)} />;
}

export function DeferredPanel({ children, label = "正在加载面板…" }: { children: ReactNode; label?: string }) {
  return <Suspense fallback={<div className="deferred-panel-loading" role="status"><Spin size="small" aria-hidden />{label}</div>}>
    {children}
  </Suspense>;
}

const viewportLabels = { desktop: "桌面", tablet: "平板", mobile: "手机" } as const;

export function WorkbenchViewport<T extends keyof typeof viewportLabels>({
  label, value, onChange, devices,
}: { label: string; value: T; onChange: (value: T) => void; devices: readonly T[] }) {
  return <Segmented<T> size="small" className="workbench-segmented" aria-label={label}
    value={value} options={devices.map(device => ({ value: device, label: viewportLabels[device] }))} onChange={onChange} />;
}

type SelectOption = { label: ReactNode; value: string; disabled?: boolean };
type SelectGroup = { label: ReactNode; options: SelectOption[] };

function selectOptions(children: ReactNode): Array<SelectOption | SelectGroup> {
  return Children.toArray(children).flatMap((node): Array<SelectOption | SelectGroup> => {
    if (!isValidElement<{ children?: ReactNode; value?: string | number; disabled?: boolean; label?: string }>(node)) return [];
    if (node.type === "optgroup") {
      return [{ label: node.props.label, options: selectOptions(node.props.children).filter(item => "value" in item) }];
    }
    if (node.type !== "option") return selectOptions(node.props.children);
    return [{ value: String(node.props.value ?? node.props.children ?? ""), label: node.props.children, disabled: node.props.disabled }];
  });
}

type SelectControlProps = Pick<ComponentPropsWithRef<"select">, "children" | "className" | "disabled" | "id" | "name" | "style" | "title" | "value" | "aria-label"> & {
  onChange?: (event: { target: { value: string }; currentTarget: { value: string } }) => void;
};

export function WorkbenchSelect({ children, onChange, value, className, id, ...props }: SelectControlProps) {
  const controlId = useId();
  return <Select<string, SelectOption | SelectGroup> {...props} id={id || controlId}
    className={`workbench-select ${className || ""}`}
    data-control-value={String(value ?? "")}
    value={value === undefined ? undefined : String(value)}
    options={selectOptions(children)}
    virtual={false}
    optionRender={option => <span data-option-value={option.value}>{option.label}</span>}
    onChange={next => { const target = { value: next }; onChange?.({ target, currentTarget: target }); }}
  />;
}

type ChoiceControlProps = Omit<ComponentPropsWithRef<"input">, "type" | "onChange" | "onClick" | "ref"> & {
  children?: ReactNode;
  onChange?: (event: { target: { checked: boolean }; currentTarget: { checked: boolean } }) => void;
};

export function WorkbenchCheckbox({ onChange, ...props }: ChoiceControlProps) {
  return <Checkbox {...props} onChange={event => onChange?.({ target: event.target, currentTarget: event.target })} />;
}

export function WorkbenchRadio({ onChange, ...props }: ChoiceControlProps) {
  return <Radio {...props} onChange={event => onChange?.({ target: event.target, currentTarget: event.target })} />;
}

type NumberControlProps = Pick<ComponentPropsWithRef<"input">, "aria-label" | "id" | "name" | "required" | "value" | "step" | "min" | "max" | "placeholder" | "disabled"> & {
  onChange?: (event: { target: { value: string; valueAsNumber: number } }) => void;
};

export function WorkbenchNumber({ value, step, min, max, onChange, ...props }: NumberControlProps) {
  return <InputNumber {...props}
    value={value === "" || value == null ? null : Number(value)}
    step={step === undefined ? undefined : Number(step)}
    min={min === undefined ? undefined : Number(min)}
    max={max === undefined ? undefined : Number(max)}
    onChange={next => onChange?.({ target: { value: next == null ? "" : String(next), valueAsNumber: next == null ? NaN : Number(next) } })}
  />;
}

export function WorkbenchForm({ onSubmit, ref, ...props }: ComponentPropsWithRef<"form">) {
  const nativeRef = useNativeRef(ref);
  return <Form {...props} ref={instance => nativeRef(instance?.nativeElement instanceof HTMLFormElement ? instance.nativeElement : null)} layout="vertical" onSubmitCapture={event => {
    if (onSubmit) onSubmit(event);
  }} />;
}

type UploadControlProps = Pick<ComponentPropsWithRef<"input">, "id" | "aria-label" | "accept" | "multiple" | "disabled" | "className" | "ref"> & {
  directory?: boolean;
  trigger?: ReactNode;
  onChange?: (event: { target: HTMLInputElement; currentTarget: HTMLInputElement }) => void;
};

export function WorkbenchUpload({ directory, onChange, ref, className, trigger, ...props }: UploadControlProps) {
  const control = useRef<UploadRef>(null);
  const inputRef = useNativeRef(ref);
  function handleRef(instance: UploadRef | null) {
    control.current = instance;
    return inputRef(instance?.nativeElement?.querySelector("input") || null);
  }
  return <Upload {...props} ref={handleRef} className={className} directory={directory}
    showUploadList={false}
    beforeUpload={(file, files) => {
      if (file === files[0] && onChange) {
        const input = control.current?.nativeElement?.querySelector("input");
        if (input) {
          // Existing parsers read files and reset the input after completion.
          const field = { files, get value() { return input.value; }, set value(value: string) { input.value = value; } };
          const target = field as unknown as HTMLInputElement;
          onChange({ target, currentTarget: target });
        }
      }
      return Upload.LIST_IGNORE;
    }}>
    {trigger ?? (className?.includes("sr-only") ? <span aria-hidden="true" /> : <Button htmlType="button" disabled={props.disabled}>{directory ? "选择目录" : "选择文件"}</Button>)}
  </Upload>;
}

type DisclosureProps = Omit<ComponentPropsWithRef<"div">, "onToggle"> & {
  summary: ReactNode;
  open?: boolean;
  onToggle?: (event: { currentTarget: { open: boolean } }) => void;
};

const disclosureOpenEvent = "specpilot:open-disclosure";

export function openWorkbenchDisclosure(element?: Element | null) {
  element?.dispatchEvent(new Event(disclosureOpenEvent));
}

export function WorkbenchDisclosure({ className, style, ref, open, onToggle, summary, children, ...props }: DisclosureProps) {
  const [expanded, setExpanded] = useState(Boolean(open));
  const root = useRef<HTMLDivElement>(null);
  const assignRef = useNativeRef(ref);
  const toggle = (next: boolean) => {
    setExpanded(next);
    onToggle?.({ currentTarget: { open: next } });
  };
  const revealPanel = useEffectEvent(() => toggle(true));
  useEffect(() => setExpanded(Boolean(open)), [open]);
  useEffect(() => {
    const element = root.current;
    const reveal = () => revealPanel();
    element?.addEventListener(disclosureOpenEvent, reveal);
    return () => element?.removeEventListener(disclosureOpenEvent, reveal);
  }, []);
  return <div {...props} ref={element => { root.current = element; return assignRef(element); }}
    className={className} style={style} data-workbench-disclosure data-expanded={expanded || undefined}>
    <Collapse ghost expandIconPlacement="start" activeKey={expanded ? ["panel"] : []}
      onChange={keys => toggle(keys.includes("panel"))}
      className="workbench-disclosure"
      classNames={{ header: "workbench-disclosure-title", body: "workbench-disclosure-body" }}
      items={[{ key: "panel", label: summary, children, forceRender: true }]}
    />
  </div>;
}

export function confirmWorkbenchAction(message: string): Promise<boolean> {
  return new Promise(resolve => {
    Modal.confirm({
      title: "确认操作",
      content: <div className="workbench-confirm-message">{message}</div>,
      okText: "确认操作",
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: () => resolve(true),
      onCancel: () => resolve(false)
    });
  });
}

export function WorkbenchModal({ label, className, onClose, children, wide }: {
  label: ReactNode; className?: string; onClose: () => void; children: ReactNode; wide?: boolean;
}) {
  return <Modal open title={<span className="sr-only">{label}</span>} centered footer={null} closable={false}
    width={wide ? "min(1440px, calc(100vw - 24px))" : "min(1040px, calc(100vw - 32px))"}
    classNames={{ container: className, header: "workbench-modal-heading" }}
    styles={{ container: { padding: 0 }, header: { margin: 0 } }}
    mask={{ closable: true }} onCancel={onClose}>{children}</Modal>;
}
