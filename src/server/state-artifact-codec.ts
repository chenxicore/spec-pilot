import { createHash } from 'node:crypto';

const REFERENCE_KEY = '$prototypeArtifact';
const POOL_KEY = 'prototypeArtifactPool';
const artifactKeys = new Set(['artifact', 'prototypeArtifact']);
type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isArtifact(value: unknown): value is JsonObject {
  return isObject(value) && value.kind === 'html' && typeof value.entryPath === 'string' && Array.isArray(value.files);
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** The pool lives in the same atomic snapshot, so backups have no external dependencies. */
export function encodeStateArtifacts(state: object): JsonObject {
  const pool: JsonObject = {};
  const known = new WeakMap<object, string>();
  function encode(value: unknown, key = ''): unknown {
    if (artifactKeys.has(key) && isArtifact(value)) {
      const hash = known.get(value) || digest(value);
      known.set(value, hash);
      pool[hash] ||= value;
      return { [REFERENCE_KEY]: hash };
    }
    if (artifactKeys.has(key) && isObject(value) && REFERENCE_KEY in value) throw new Error('保存状态前原型引用尚未展开');
    if (Array.isArray(value)) return value.map(item => encode(item));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, encode(item, name)]));
    return value;
  }
  const encoded = encode(state) as JsonObject;
  return { ...encoded, [POOL_KEY]: pool };
}

/** Restore independent objects: editing one task must never mutate a historical checkpoint. */
export function decodeStateArtifacts(raw: JsonObject): JsonObject {
  if (Number(raw.schemaVersion || 0) < 2) return raw;
  const pool = raw[POOL_KEY] === undefined ? {} : raw[POOL_KEY];
  if (!isObject(pool)) throw new Error('状态文件缺少原型内容表');
  for (const [hash, artifact] of Object.entries(pool)) {
    if (!/^[a-f0-9]{64}$/.test(hash) || !isArtifact(artifact) || digest(artifact) !== hash) throw new Error('状态文件原型内容哈希不匹配');
  }
  function decode(value: unknown, key = ''): unknown {
    if (artifactKeys.has(key) && isObject(value) && REFERENCE_KEY in value) {
      const hash = value[REFERENCE_KEY];
      if (Object.keys(value).length !== 1 || typeof hash !== 'string' || !Object.hasOwn(pool as object, hash)) throw new Error('状态文件原型引用缺失或损坏');
      return structuredClone((pool as JsonObject)[hash]);
    }
    if (Array.isArray(value)) return value.map(item => decode(item));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, decode(item, name)]));
    return value;
  }
  const { [POOL_KEY]: _pool, ...body } = raw;
  return decode(body) as JsonObject;
}
