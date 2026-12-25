// Offline Claude stdio fixture, run inside the real supervisor/OS sandbox.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
const args=process.argv.slice(2),emit=value=>console.log(JSON.stringify(value));
if(args.includes('--help')){console.log('--session-id --resume --settings --include-partial-messages --replay-user-messages');process.exit(0)}
if(args.includes('--version')){console.log('2.1.236 fixture');process.exit(0)}
let behavior={};try{behavior=JSON.parse(fs.readFileSync('fixture-behavior.json','utf8'))}catch{}
let sessionId=args[args.indexOf(args.includes('--resume')?'--resume':'--session-id')+1]||randomUUID();
const project=path.join(process.env.CLAUDE_CONFIG_DIR||process.env.TMPDIR,'projects','-workspace');fs.mkdirSync(project,{recursive:true});
const transcript=path.join(project,sessionId+'.jsonl');const restored=fs.existsSync(transcript)?fs.readFileSync(transcript,'utf8'):'';
const append=value=>fs.appendFileSync(transcript,JSON.stringify(value)+'\n');
const outputRoot=behavior.readOnlyObservation?process.env.TMPDIR:process.cwd();
let writeBlocked=false;
const record=value=>fs.appendFileSync(path.join(outputRoot,'wire.ndjson'),JSON.stringify(value)+'\n');
const complete=(response)=>{
 const allowed=response?.behavior==='allow';
 if(allowed&&behavior.kind!=='question')fs.writeFileSync('controlled.txt','approved');
 const result=behavior.readOnlyObservation?JSON.stringify({config:process.env.CLAUDE_CONFIG_DIR,tmp:process.env.TMPDIR,writeBlocked}):behavior.noInteraction?(behavior.text||'continued') : behavior.kind==='question'?'QUESTION_'+JSON.stringify(allowed?response.updatedInput.answers:{}):'DECISION_'+(allowed?'allow':'deny');
 append({type:'assistant',session_id:sessionId,message:{role:'assistant',content:[{type:'text',text:result}]}});
 emit({type:'result',subtype:behavior.mode==='fail'?'error_during_execution':'success',is_error:behavior.mode==='fail',session_id:sessionId,result,permission_denials:allowed||behavior.noInteraction?[]:[{tool_name:'Write'}]});
};
let buffer='';process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{buffer+=chunk;let n;while((n=buffer.indexOf('\n'))>=0){const v=JSON.parse(buffer.slice(0,n));buffer=buffer.slice(n+1);record(v);
 if(v.type==='control_request'&&v.request?.subtype==='initialize'){if(behavior.legacy){process.stderr.write('unknown option --permission-prompt-tool');process.exit(2)}emit({type:'control_response',response:{subtype:'success',request_id:v.request_id,response:{current_permission_mode:args[args.indexOf('--permission-mode')+1]==='manual'?'default':args[args.indexOf('--permission-mode')+1]}}});}
 if(v.type==='user'){
  if (v.uuid && behavior.steerRead) emit({type:'command_lifecycle',command_uuid:v.uuid,state:'started'});
  append(v);if(behavior.readOnlyObservation){try{fs.writeFileSync('blocked.txt','forbidden')}catch{writeBlocked=true}}fs.writeFileSync(path.join(outputRoot,'observation.json'),JSON.stringify({sessionId,restored,config:process.env.CLAUDE_CONFIG_DIR,tmp:process.env.TMPDIR,claudeTmp:process.env.CLAUDE_CODE_TMPDIR,args,pid:process.pid}));
  emit({type:'system',subtype:'init',session_id:sessionId});
  if(behavior.mode==='drop'){process.exit(2)}
  if(behavior.noInteraction){if(behavior.mode!=='hang')setTimeout(()=>complete(),behavior.delay||0);continue;}
  const request={subtype:'can_use_tool',tool_name:behavior.tool|| (behavior.kind==='question'?'AskUserQuestion':'Write'),input:behavior.input|| (behavior.kind==='question'?{questions:[{question:'请选择格式',header:'格式',options:[{label:'简短',description:'只保留结果'},{label:'详细',description:'完整说明'}],multiSelect:false}]}:{file_path:path.join(process.cwd(),'controlled.txt'),content:'approved'}),tool_use_id:'tool_1',...behavior.request};
  const event={type:'control_request',request_id:'permission_1',request};emit(event);if(behavior.duplicate)emit(event);
 }
 if(v.type==='control_response'&&v.response?.request_id==='permission_1')complete(v.response.response);
 if(v.type==='control_request'&&v.request?.subtype==='interrupt')fs.writeFileSync('interrupted','yes');
}});
if(behavior.ignoreTerm)process.on('SIGTERM',()=>{});
