import { redactAgentCallText } from '../../../src/server/process/agent-call-records.mjs';
import { interactionSafe } from '../../../src/server/process/workspace-interaction.mjs';

type Item = { id?: unknown; type?: unknown; command?: unknown; changes?: unknown };

// Only the public command or file names, never stdout, patches, env or approval payloads.
export function codexStep(item: Item, secrets: string[]) {
  let value: string;
  if (item.type === 'commandExecution' && typeof item.command === 'string') {
    value = item.command.trim().replace(/^(?:\/\S+\/)?(?:ba|z)?sh -l?c (["'])(.*)\1$/, '$2');
    if (!/^(?:rg|grep|ls|cat|pwd|find|head|tail|wc|sed|git (?:diff|status|log|show)|(?:pnpm|npm) (?:test|run)|node --test)(?: |$)/.test(value))
      return;
  } else if (item.type === 'fileChange' && Array.isArray(item.changes)) {
    const paths = item.changes.map((f) => f?.path);
    if (!paths.length || !paths.every((p) => typeof p === 'string' && p.trim())) return;
    value = paths.join(', ');
  } else return;
  if (
    /[\r\n\t`$=;&|<>\\]|\b(?:env|printenv|authorization|bearer|token|password|passwd|secret|cookie|private[-_ ]?key|api[-_ ]?key)\b|\b[A-Z0-9]+_(?:TOKEN|PASSWORD|SECRET|KEY)\b|\.pem\b|[\w-]{40,}/i.test(value) ||
    redactAgentCallText(value, secrets) !== value ||
    !interactionSafe(value, secrets)
  ) return;
  return value.length <= 120 ? value : value.slice(0, 119).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

export function codexSteps(secrets: string[]) {
  // Never persist a provider's raw ID. A turn-local number also disambiguates
  // concurrent copies of the same command, including sparse completion frames.
  const active = new Map<string, { label: string; stepId: number }>();
  let serial = 0;
  return (item: Item, running: boolean) => {
    const fallback = item.type === 'fileChange' ? 'fileChange' : 'commandExecution';
    const key = typeof item.id === 'string' && item.id.length <= 160 ? fallback + ':' + item.id : '';
    const previous = active.get(key);
    const label = codexStep(item, secrets) ?? previous?.label ?? fallback;
    if (key && running && (previous || active.size < 256)) {
      const step = { label, stepId: previous?.stepId ?? ++serial };
      active.set(key, step);
      return step;
    }
    if (!running) active.delete(key);
    return { label, stepId: previous?.stepId };
  };
}
