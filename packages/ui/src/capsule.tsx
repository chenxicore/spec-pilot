import { useLayoutEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// This window has no network document. Its only content is the same React
// composer, rendered from the trusted workbench into a native sibling view.
export function openCapsule() {
  const child = window.open('about:blank', 'specpilot-capsule', 'popup');
  if (!child) return;
  child.opener = null;
  const doc = child.document;
  doc.documentElement.className = 'capsule';
  const style = doc.createElement('style');
  style.textContent = Array.from(document.styleSheets, (sheet) =>
    Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n'),
  ).join('\n');
  doc.head.appendChild(style);
  return child;
}

export function Capsule({ host, hidden, children }: { host: Window; hidden: boolean; children: ReactNode }) {
  const doc = host.document;
  useLayoutEffect(() => {
    doc.documentElement.style.colorScheme = document.documentElement.style.colorScheme;
    doc.documentElement.lang = document.documentElement.lang;
  });
  useLayoutEffect(() => {
    const update = () =>
      window.dispatchEvent(
        new CustomEvent('capsule-size', {
          detail: hidden ? 0 : Math.min(720, Math.ceil(doc.body.getBoundingClientRect().height)),
        }),
      );
    const observer = new doc.defaultView!.ResizeObserver(update);
    observer.observe(doc.body, { box: 'border-box' });
    host.addEventListener('resize', update);
    update();
    return () => {
      observer.disconnect();
      host.removeEventListener('resize', update);
    };
  }, [doc, hidden]);
  useLayoutEffect(() => () => host.close(), [host]);
  return createPortal(children, doc.body);
}
