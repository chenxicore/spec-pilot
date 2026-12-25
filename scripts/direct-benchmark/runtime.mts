import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, lstatSync, existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
export const save = (path:string,value:unknown) => writeFileSync(path,JSON.stringify(value,null,2),{mode:0o600});
export function treeHash(root:string) {
 const hash=createHash('sha256');const visit=(path:string,prefix='')=>{for(const name of readdirSync(path).sort()){if(['node_modules','.git','dist','.vite','coverage'].includes(name))continue;const absolute=join(path,name),relative=prefix+name;const stat=lstatSync(absolute);if(stat.isSymbolicLink())continue;if(stat.isDirectory())visit(absolute,relative+'/');else if(stat.isFile())hash.update(relative).update(readFileSync(absolute));}};visit(root);return hash.digest('hex');
}
export async function command(command:string,args:string[],cwd:string,signal:AbortSignal,timeout=120000) {
 const child=spawn(command,args,{cwd,detached:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
 child.stdout.on('data',b=>stdout=(stdout+b.toString()).slice(-64000));child.stderr.on('data',b=>stderr=(stderr+b.toString()).slice(-64000));
 const stop=()=>{try{process.kill(-child.pid!,'SIGTERM');}catch{};setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL');}catch{}},500).unref();};
 const timer=setTimeout(stop,timeout);signal.addEventListener('abort',stop,{once:true});if(signal.aborted)stop();
 const code=await new Promise<number>((res,rej)=>{child.once('error',rej);child.once('exit',c=>res(c??1));}).finally(()=>{clearTimeout(timer);signal.removeEventListener('abort',stop);stop();});
 return {code,stdout,stderr};
}
export async function startWeb(workspace:string,signal:AbortSignal) {
 const server=createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port;await new Promise<void>(r=>server.close(()=>r()));
 const vite=resolve(workspace,'node_modules/vite/bin/vite.js');if(!existsSync(vite))throw Error('Vite runtime missing');
 const child=spawn(process.execPath,[vite,'--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:workspace,detached:true,stdio:'ignore'});
 const stop=()=>{try{process.kill(-child.pid!,'SIGTERM');}catch{}};signal.addEventListener('abort',stop,{once:true});
 const url=`http://127.0.0.1:${port}`;
 try {for(let i=0;i<100;i++){signal.throwIfAborted();try{if((await fetch(url)).ok)return {url,stop:()=>{signal.removeEventListener('abort',stop);stop();}};}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('App failed to start');}catch(e){stop();throw e;}
}
/** Ordinary child processes use an OS file boundary. Native providers run
 * directly; no protected-path confinement is claimed for AGY execution. */
export function isolatedCommand(options:{root:string;workspace:string;protectedPaths:string[];command:string;name:string;nativeAuto?:boolean;nativeSandbox?:boolean;denyNativeMcp?:boolean}) {
 if(process.platform!=='darwin')throw Error('Benchmark requires an OS read boundary; this runner currently implements macOS only');
 mkdirSync(options.root,{recursive:true,mode:0o700});
 const profile=join(options.root,options.name+'.sb');
 writeFileSync(profile,`(version 1) (allow default) ${[...new Set(options.protectedPaths.flatMap(path=>[resolve(path),realpathSync(path)]))].map(path=>`(deny file-read* (subpath ${JSON.stringify(path)})) (deny file-write* (subpath ${JSON.stringify(path)}))`).join(' ')}` ,{mode:0o600});
 const wrapper=join(options.root,options.name);
 const quote=(text:string)=>"'"+text.replaceAll("'","'\\''")+"'";
 // Native execution policy comes exclusively from providerInvocation.
 const setup = 'args=("$@")\n';
 // Keep native-provider invocation identical to production. This wrapper does
 // not add or remove its permission/sandbox flags.
 const executable=options.nativeAuto||options.nativeSandbox ? `${quote(options.command)}` : `/usr/bin/sandbox-exec -f ${quote(profile)} ${quote(options.command)}`;
 const toolScope=options.nativeAuto&&options.denyNativeMcp ? `args+=(--settings ${quote(JSON.stringify({permissions:{deny:['mcp(*)']}}))})\n` : '';
 writeFileSync(wrapper,`#!/bin/bash\n${setup}${toolScope}exec ${executable} "\${args[@]}"\n`,{mode:0o700});return wrapper;
}
