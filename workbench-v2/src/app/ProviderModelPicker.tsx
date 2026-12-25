import { WorkbenchButton, WorkbenchInput, WorkbenchSelect } from "./antd-controls";
import { useEffect, useRef, useState } from 'react';
import type { AgentProfile, ProviderModelCatalog } from '../../../src/domain/project/types';
import { getProviderModels } from './api';
import './provider-model-picker.css';
const CUSTOM = '__specpilot_custom_model__';
export function ProviderModelPicker({ profile, value, label, fallbackModel, active = true, onChange }: { profile: AgentProfile; value: string; label: string; fallbackModel?: string; active?: boolean; onChange: (model: string) => void }) {
  const [catalog,setCatalog] = useState<ProviderModelCatalog | null>(null);
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState('');
  const [custom,setCustom] = useState(Boolean(value));
  const [attempt,setAttempt] = useState(0);
  const attemptedRef = useRef(0);
  const editedRef = useRef(false);
  const valueRef = useRef(value); valueRef.current = value;
  useEffect(() => {
    setCatalog(null); setError('');
    if(!active) return;
    let alive=true;
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),15_000);
    const refresh=attempt!==attemptedRef.current;attemptedRef.current=attempt;
    setLoading(true);
    getProviderModels(profile.id,refresh,controller.signal).then(result=>{if(alive){if (!result || result.providerId !== profile.id || !Array.isArray(result.models)) throw new Error("INVALID_MODEL_CATALOG");setCatalog(result);if (!editedRef.current) setCustom(Boolean(valueRef.current)&&!result.models.some(item=>item.id===valueRef.current));}})
      .catch(()=>{if(alive)setError('模型列表暂未读取成功，仍可跟随默认或自定义。');})
      .finally(()=>{clearTimeout(timeout);if(alive)setLoading(false);});
    return()=>{alive=false;controller.abort();clearTimeout(timeout);};
    // Draft text edits must not refetch or replace the user's input mode.
  },[profile.id,profile.command,profile.model,active,attempt]);
  const models=catalog?.models || [];
  const selected=value&&!custom&&models.some(item=>item.id===value)?value:custom?CUSTOM:'';
  const configuredModel=profile.model?.trim() || (profile.kind==='model'?fallbackModel?.trim():'');
  const defaultLabel=configuredModel?`跟随 Agent 配置（${configuredModel}）`:profile.kind==='cli'?'跟随 Agent 默认模型':'跟随接口模型配置';
  return <div className="provider-model-picker">
    <label>模型选择<WorkbenchSelect aria-label={`${label}选择`} value={selected} onChange={event=>{const next=event.target.value;editedRef.current=true;setCustom(next===CUSTOM);if(next!==CUSTOM)onChange(next);else if(models.some(item=>item.id===value))onChange('');}}>
      <option value="">{defaultLabel}</option>
      {models.length>0&&<optgroup label={catalog?.source==='agent'?`${profile.name} 的模型`:'已配置模型'}>{models.map(item=><option key={item.id} value={item.id}>{item.label}{item.label!==item.id?` · ${item.id}`:''}</option>)}</optgroup>}
      <option value={CUSTOM}>自定义模型…</option>
    </WorkbenchSelect></label>
    {custom&&<label>自定义模型<WorkbenchInput aria-label={label} maxLength={120} value={value} onChange={event=>{editedRef.current=true;onChange(event.target.value);}} placeholder="填写该 Agent 支持的完整模型 ID" autoComplete="off" spellCheck={false}/></label>}
    <div className="provider-model-picker-meta"><span role="status">{loading?'正在读取该 Agent 的模型…':error||catalog?.message||'可跟随 Agent 默认或自定义模型。'}</span><WorkbenchButton type="button" className="text-button" disabled={loading} onClick={()=>setAttempt(current=>current+1)}>重新读取</WorkbenchButton></div>
    <small>{value?`当前覆盖：${value}`:configuredModel?`当前沿用：${profile.name} · ${configuredModel}`:`当前沿用：${profile.name} 自身默认模型`}</small>
  </div>;
}
