import { cliLaunch } from '../server/process/cli-launch.mjs';
import { signalTree } from '../server/process/process-tree.mjs';
import { spawn } from 'node:child_process';
import type { AgentProfile, AppSettings, ProviderModelCatalog, ProviderModelOption } from '../domain/project/types';
import { isolatedProviderEnvironment } from '../server/process/execution-environment';
import { effectiveProfiles } from './provider-config';
import { runProcess } from './provider-process';
const MODEL_LIST_TIMEOUT_MS = 12_000;
const MODEL_LIST_MAX_BYTES = 512 * 1024;
const modelId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 120 && /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]*$/.test(value);
function uniqueModels(models: ProviderModelOption[]) {
  return [...new Map(models.filter(item => modelId(item.id)).map(item => [item.id, { ...item, label: item.label.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0,160) }])).values()].slice(0,200);
}
/** Codex app-server model/list is a read-only query: no thread or model turn is started. */
function listCodexModels(command: string): Promise<ProviderModelOption[]> {
  return new Promise((resolve, reject) => {
    const cli = cliLaunch(command, ['app-server', '--stdio']);
    const child = spawn(cli.file, cli.args, { windowsHide: true, windowsVerbatimArguments: cli.windowsVerbatimArguments, env: isolatedProviderEnvironment(), detached: true, stdio: ['pipe','pipe','pipe'] });
    let buffer = '', bytes = 0, state = 'initialize', settling = false;
    const send = (value: object) => child.stdin.write(JSON.stringify(value) + '\n');
    const signal = (name: NodeJS.Signals) => { if (child.pid) { try { signalTree(child.pid,name); } catch { /* already exited */ } } };
    const finish = (models?: ProviderModelOption[]) => {
      if (settling) return; settling = true; clearTimeout(timeout);
      child.stdin.end(); signal('SIGTERM');
      setTimeout(() => { signal('SIGKILL'); models ? resolve(models) : reject(new Error('MODEL_LIST_UNAVAILABLE')); },100);
    };
    const timeout = setTimeout(() => finish(), MODEL_LIST_TIMEOUT_MS);
    child.on('error', () => finish()); child.on('exit', () => finish()); child.stdin.on('error', () => finish());
    child.stdout.setEncoding('utf8');
    child.stderr.on('data', chunk => { bytes += chunk.length; if (bytes > MODEL_LIST_MAX_BYTES) finish(); });
    child.stdout.on('data', (chunk: string) => {
      if (settling) return;
      bytes += Buffer.byteLength(chunk); if (bytes > MODEL_LIST_MAX_BYTES) return finish();
      buffer += chunk; let newline;
      while ((newline=buffer.indexOf('\n'))>=0 && !settling) {
        const line=buffer.slice(0,newline); buffer=buffer.slice(newline+1);
        if (!line.trim()) continue;
        let event; try { event=JSON.parse(line); } catch { finish(); return; }
        if (event.id === 1 && state === 'initialize') {
          if (event.error || !event.result) return finish();
          state='models'; send({ method:'initialized' }); send({ id:2,method:'model/list',params:{limit:200} });
        } else if (event.id === 2 && state === 'models') {
          if (event.error || !Array.isArray(event.result?.data)) return finish();
          return finish(uniqueModels(event.result.data.filter((item: { hidden?: boolean }) => item && !item.hidden).map((item: { model?: string; id?: string; displayName?: string }) => ({ id:item.model || item.id, label:item.displayName || item.model || item.id }))));
        }
      }
    });
    send({ id:1,method:'initialize',params:{clientInfo:{name:'specpilot-model-list',version:'0.1.0'}} });
  });
}
export async function discoverProviderModels(profile: AgentProfile): Promise<ProviderModelCatalog> {
  const base: ProviderModelCatalog = { providerId:profile.id, models:[], source:'unavailable', message:'该 Agent 暂未接入模型列表，可跟随默认或自定义模型。' };
  if (profile.kind === 'model') return { ...base, models:profile.model && modelId(profile.model) ? [{id:profile.model,label:profile.model}] : [], source:'configured', message:'使用已配置的模型，或填写接口支持的模型名称。' };
  if (!['codex','antigravity','opencode'].includes(profile.id) || !profile.command?.trim()) return base;
  try {
    if (profile.id === 'codex') return { ...base,models:await listCodexModels(profile.command),source:'agent',message:'模型列表来自当前 Codex CLI；实际可用性以调用结果为准。' };
    const result=await runProcess(profile.command,['models'],process.cwd(),MODEL_LIST_TIMEOUT_MS,undefined,isolatedProviderEnvironment());
    if (result.code !== 0 || Buffer.byteLength(result.stdout) > MODEL_LIST_MAX_BYTES) throw new Error('MODEL_LIST_UNAVAILABLE');
    const models = result.stdout.replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/).flatMap(line => {
      if (profile.id === 'antigravity') { const [id,...label] = line.trim().split('\t'); return modelId(id) && label.length ? [{ id,label:label.join(' ') }] : []; }
      const id=line.trim(); return modelId(id) && id.includes('/') ? [{ id,label:id }] : [];
    });
    if (!models.length) throw new Error('MODEL_LIST_EMPTY');
    return { ...base,models:uniqueModels(models),source:'agent',message:`模型列表来自当前 ${profile.name}；实际可用性以调用结果为准。` };
  } catch { return { ...base,message:'模型列表暂未读取成功。仍可跟随 Agent 默认或自定义，也可重新读取。' }; }
}
/** Per-app cache: no credential, prompt, arbitrary command or global CLI configuration is saved. */
export function createProviderModelCatalogReader() {
  const cache = new Map<string,{at:number;value:ProviderModelCatalog}>();
  const pending = new Map<string,Promise<ProviderModelCatalog>>();
  return async (settings: AppSettings, id: AgentProfile['id'], refresh = false) => {
    const profile = effectiveProfiles(settings).find(item => item.id === id);
    if (!profile) return undefined;
    const key=JSON.stringify([id,profile.kind,profile.command,profile.model]);
    const previous=cache.get(key);
    if (!refresh && previous && Date.now()-previous.at < 60_000) return previous.value;
    if (pending.has(key)) return pending.get(key);
    const request=discoverProviderModels(profile).then(value => { if(cache.size>=40)cache.delete(cache.keys().next().value!); cache.set(key,{at:Date.now(),value});return value; }).finally(()=>pending.delete(key));
    pending.set(key,request);return request;
  };
}
