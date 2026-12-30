import { useId, useRef, useState, useLayoutEffect } from 'react';
import { Check, ChevronDown } from 'lucide-react';
export function Choice({
  value,
  options,
  label,
  change,
  disabled,
  children,
  onOpenChange,
  panel,
  display,
  menuIcon,
  optionIcon,
  hint,
  unavailable,
  split,
}: {
  panel?: (select: (v: string) => void) => React.ReactNode;
  display?: string;
  split?: boolean;
  hint?: (key: string) => string;
  unavailable?: (key: string) => boolean;
  optionIcon?: (key: string) => React.ReactNode;
  menuIcon?: React.ReactNode;
  value: string;
  options: [string, string][];
  label: string;
  change: (value: string) => void;
  disabled?: boolean;
  children?: React.ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  const id = useId(),
    ref = useRef<HTMLButtonElement>(null),
    popup = useRef<HTMLDivElement>(null);
  const [open, toggle] = useState(false);
  const [pointer, setPointer] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const menu = popup.current!,
      button = ref.current!;
    if (button.ownerDocument === document) {
      const pos = button.getBoundingClientRect();
      const width = Math.min(
        innerWidth - 24,
        Math.max(split ? 248 : hint ? 302 : menuIcon ? 264 : panel ? 322 : children ? 264 : 182, pos.width),
      );
      menu.style.width = width + 'px';
      menu.style.left =
        Math.max(12, Math.min(menuIcon || split ? pos.right - width : pos.left, innerWidth - width - 12)) + 'px';
      const below = innerHeight - pos.bottom - 18,
        above = pos.top - 18;
      const up = below < (panel ? 390 : menu.offsetHeight) && above > below;
      menu.style.setProperty('--room', Math.floor(up ? above : below) + 'px');
      if (up) menu.style.bottom = innerHeight - pos.top + 5 + 'px';
      else menu.style.top = pos.bottom + 5 + 'px';
    }
    const selected =
      menu.querySelector<HTMLInputElement>('[data-search]') ??
      menu.querySelector<HTMLButtonElement>('[aria-selected=true]:not(:disabled)') ??
      menu.querySelector('button:not(:disabled)');
    selected?.focus({ preventScroll: true });
    if (!panel && selected)
      menu.scrollTop = Math.max(0, selected.offsetTop + selected.offsetHeight - menu.clientHeight + 10);
    const close = () => toggle(false);
    window.addEventListener('resize', close);
    onOpenChange?.(true);
    return () => {
      window.removeEventListener('resize', close);
      onOpenChange?.(false);
    };
  }, [open, onOpenChange]);
  function select(key: string) {
    change(key);
    toggle(false);
    ref.current?.focus({ preventScroll: true });
  }
  return (
    <div
      className={menuIcon ? 'terminalChoice' : panel ? 'choice modelChoice' : split ? 'choice' : hint ? 'choice permissionChoice' : 'choice'}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) toggle(false);
      }}
      onKeyDown={(e) => {
        setPointer(false);
        if (menuIcon && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') toggle(false);
        if (e.key === 'Escape' && open) {
          toggle(false);
          ref.current?.focus();
          e.stopPropagation();
        }
        if (e.nativeEvent.isComposing) return;
        if ((e.target as HTMLElement).tagName === 'INPUT' && !['ArrowDown', 'ArrowUp'].includes(e.key))
          return;
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
          e.preventDefault();
          if (!open) return toggle(true);
          const items = Array.from(
              popup.current!.querySelectorAll<HTMLButtonElement>(
                panel && !menuIcon ? '[role=option]' : 'button:not(:disabled)',
              ),
            ),
            i = items.indexOf(popup.current!.ownerDocument.activeElement as HTMLButtonElement);
          items[
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? items.length - 1
                : i < 0
                  ? e.key === 'ArrowDown'
                    ? 0
                    : items.length - 1
                  : (i + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length
          ]?.focus();
        }
      }}
    >
      <button
        type="button"
        aria-label={label}
        ref={ref}
        aria-haspopup={menuIcon ? 'menu' : 'listbox'}
        title={menuIcon || split ? label : undefined}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={(e) => {
          // Programmatic option focus can inherit a previous keyboard focus ring.
          setPointer(e.detail > 0);
          toggle(!open);
        }}
      >
        {split ? <ChevronDown size={15} /> : menuIcon ?? (
          <>
            {optionIcon?.(value)}
            <span>{display || options.find(([k]) => k === value)?.[1] || label}</span>
            <ChevronDown size={13} />
          </>
        )}
      </button>
      {open && (
        <div
          ref={popup}
          data-pointer={pointer || undefined}
          id={id}
          role={menuIcon ? 'menu' : undefined}
          aria-label={menuIcon ? label : undefined}
          className={menuIcon ? 'menu terminalMenu' : panel ? 'menu modelMenu' : 'menu'}
        >
          {panel ? (
            panel(select)
          ) : (
            <>
              {split && <small className="choiceTitle">{label}</small>}
              <div role="listbox" aria-label={label}>
                {options.map(([k, name]) => (
                  <button
                    type="button"
                    key={k}
                    data-value={k}
                    role="option"
                    disabled={unavailable?.(k)}
                    aria-selected={k === value}
                    // WebKit blurs the focused option before click when tapping another button.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { if (!unavailable?.(k)) select(k); }}
                  >
                    {optionIcon?.(k)}
                    <span>{name}{hint && <small>{hint(k)}</small>}</span>
                    {value === k && <Check />}
                  </button>
                ))}
              </div>
              {children}
            </>
          )}
        </div>
      )}
    </div>
  );
}
