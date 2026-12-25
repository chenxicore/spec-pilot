import { changeControl, controlValue } from "../test/controls";
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {useState} from 'react';
import type {AgentProfile,ProviderModelCatalog} from '../../../src/domain/project/types';
import {ProviderModelPicker} from './ProviderModelPicker';
import {getProviderModels} from './api';
vi.mock('./api',()=>({getProviderModels:vi.fn()}));
const codex:AgentProfile={id:'codex',name:'Codex',kind:'cli',enabled:true,command:'codex',capabilities:['implementation']};
const catalog:ProviderModelCatalog={providerId:'codex',source:'agent',message:'模型来自本机 CLI',models:[{id:'native-codex-model',label:'Native Codex'}]};
function Harness({initial='',profile=codex,active=true}:{initial?:string;profile?:AgentProfile;active?:boolean}){const[value,setValue]=useState(initial);return <ProviderModelPicker profile={profile} label="执行模型" value={value} active={active} onChange={setValue}/>;}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(getProviderModels).mockResolvedValue(catalog);});afterEach(cleanup);
it('loads only when advanced settings are open and allows native choices/default/custom',async()=>{
 const view=render(<Harness active={false}/>);expect(getProviderModels).not.toHaveBeenCalled();
 view.rerender(<Harness active/>);fireEvent.mouseDown(screen.getByLabelText('执行模型选择'));await screen.findByRole('option',{name:/Native Codex/});
 const select=screen.getByLabelText('执行模型选择');expect(controlValue(select)).toBe('');
 changeControl(select,{target:{value:'native-codex-model'}});expect(screen.getByText('当前覆盖：native-codex-model')).toBeInTheDocument();
 changeControl(select,{target:{value:'__specpilot_custom_model__'}});const input=screen.getByLabelText('执行模型');expect(controlValue(input)).toBe('');
 changeControl(input,{target:{value:'my-private-model'}});expect(controlValue(input)).toBe('my-private-model');
 changeControl(select,{target:{value:''}});expect(screen.queryByLabelText('执行模型')).not.toBeInTheDocument();expect(screen.getByText('当前沿用：Codex 自身默认模型')).toBeInTheDocument();
});
it('preserves an existing model outside the current Agent catalog as custom',async()=>{
 render(<Harness initial="existing-private-model"/>);fireEvent.mouseDown(screen.getByLabelText('执行模型选择'));await screen.findByRole('option',{name:/Native Codex/});expect(controlValue(screen.getByLabelText('执行模型'))).toBe('existing-private-model');
});
it('uses the Agent configured model as the default without inventing a catalog default',async()=>{
 render(<Harness profile={{...codex,model:'configured-agent-model'}}/>);fireEvent.mouseDown(screen.getByLabelText('执行模型选择'));await screen.findByRole('option',{name:/Native Codex/});expect(screen.getByRole('option',{name:'跟随 Agent 配置（configured-agent-model）'})).toBeInTheDocument();
});
it('does not overwrite an edit made while model metadata is loading',async()=>{
 let resolve!:(value:ProviderModelCatalog)=>void;vi.mocked(getProviderModels).mockReturnValueOnce(new Promise(r=>resolve=r));
 render(<Harness/>);changeControl(screen.getByLabelText('执行模型选择'),{target:{value:'__specpilot_custom_model__'}});changeControl(screen.getByLabelText('执行模型'),{target:{value:'native-codex-model'}});
 await act(async()=>resolve(catalog));expect(controlValue(screen.getByLabelText('执行模型'))).toBe('native-codex-model');
});
it('discards stale model metadata after an Agent switch',async()=>{
 let resolve!:(value:ProviderModelCatalog)=>void;vi.mocked(getProviderModels).mockReturnValueOnce(new Promise(r=>resolve=r)).mockResolvedValueOnce({providerId:'antigravity',source:'agent',message:'agy',models:[{id:'agy-model',label:'AGY'}]});
 const view=render(<Harness/>);await waitFor(()=>expect(getProviderModels).toHaveBeenCalledTimes(1));view.rerender(<Harness profile={{...codex,id:'antigravity',name:'Antigravity',command:'agy'}}/>);
 fireEvent.mouseDown(screen.getByLabelText('执行模型选择'));await screen.findByRole('option',{name:/AGY/});await act(async()=>resolve(catalog));expect(screen.queryByRole('option',{name:/Native Codex/})).not.toBeInTheDocument();
});
it('retains custom/default choices when discovery fails and supports refresh',async()=>{
 vi.mocked(getProviderModels).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(catalog);render(<Harness/>);await screen.findByText(/模型列表暂未读取成功/);
 fireEvent.click(screen.getByRole('button',{name:'重新读取'}));fireEvent.mouseDown(screen.getByLabelText('执行模型选择'));await screen.findByRole('option',{name:/Native Codex/});expect(getProviderModels).toHaveBeenLastCalledWith('codex',true,expect.any(AbortSignal));
});
