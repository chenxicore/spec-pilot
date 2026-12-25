import { containsCredentialMarker } from '../../../src/server/process/credential-markers.mjs';
import type { Effort } from './navigation';

export type ModelOption = { id: string; label: string };
export const levels = ['low', 'medium', 'high', 'xhigh'] as const;
export type Level = (typeof levels)[number];
export type Family = ModelOption & { levels: Partial<Record<Level, string>> };
export type Favorite = { provider: string; model: string; label: string };
export const favoritesKey = 'specpilot.modelFavorites.v1';

export function validModel(id: string) {
  return !id.includes('://') && /^[\w][\w.:/-]{0,99}$/.test(id) && !containsCredentialMarker(id);
}
export function isFavorite(row: unknown): row is Favorite {
  if (!row || typeof row !== 'object' || Object.keys(row).length !== 3) return false;
  const { provider, model, label } = row as Favorite;
  return (
    typeof provider === 'string' &&
    /^(codex|antigravity|claude|opencode|pi|local-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(
      provider,
    ) &&
    typeof model === 'string' &&
    validModel(model) &&
    typeof label === 'string' &&
    !!label.trim() &&
    /^[\p{L}\p{N}\p{M} .:_+/@(),\[\]-]{1,160}$/u.test(label) &&
    !label.includes('://') &&
    !containsCredentialMarker(label)
  );
}
export function readFavorites(storage: Pick<Storage, 'getItem'>): Favorite[] {
  try {
    const raw = storage.getItem(favoritesKey);
    if (!raw || raw.length > 64000) return [];
    const rows: unknown = JSON.parse(raw);
    return Array.isArray(rows) ? rows.filter(isFavorite).slice(0, 100) : [];
  } catch {
    return [];
  }
}
export function toggleFavorite(items: Favorite[], row: Favorite) {
  if (!isFavorite(row)) return items;
  const rest = items.filter((f) => f.provider !== row.provider || f.model !== row.model);
  return rest.length === items.length ? [row, ...rest].slice(0, 100) : rest;
}

const suffix = /[-_](low|medium|high|xhigh)$/i;
const annotation = /\s*\((low|medium|high|xhigh)\)$/i;
export function families(options: ModelOption[]) {
  const groups = new Map<string, Family>();
  for (const { id, label } of options) {
    const tag = id.match(suffix),
      note = label.match(annotation);
    const level = (tag?.[1] ?? note?.[1])?.toLowerCase() as Level | undefined;
    const base = id.replace(suffix, '');
    let title = label.replace(annotation, '').replace(suffix, '').trim();
    if (title === base && tag)
      title = base
        .split('-')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    // Some CLIs omit the generation from displayName. Preserve it to distinguish generations.
    const generation = base.match(/^gemini-(\d+(?:\.\d+)?)-/i)?.[1];
    if (generation) title = title.replace(/^Gemini (?=[a-z])/i, 'Gemini ' + generation + ' ');
    const key = tag ? 'id:' + base : note ? 'name:' + title : 'single:' + id;
    const family = groups.get(key) ?? { id, label: title || label, levels: {} as Family['levels'] };
    if (level && family.levels[level] && family.levels[level] !== id) {
      groups.set('single:' + id, { id, label, levels: { [level]: id } });
      continue;
    }
    if (level) family.levels[level] = id;
    groups.set(key, family);
  }
  return [...groups.values()];
}
export function levelOf(row: Family | undefined, id?: string) {
  return id && row ? levels.find((level) => row.levels[level] === id) : undefined;
}
export function familyFor(rows: Family[], id?: string) {
  return rows.find((row) => row.id === id || levelOf(row, id));
}
export function pickModel(row: Family, level?: Level, effort?: Effort) {
  // Never invent an ID or add a second effort for a variant.
  const model = (level && row.levels[level]) || row.id;
  return { model, effort: levelOf(row, model) ? undefined : effort };
}
export function shortcutIndex(key: string, modified: boolean, count: number) {
  const i = Number(key) - 1;
  return modified && /^[1-8]$/.test(key) && i < count ? i : -1;
}
