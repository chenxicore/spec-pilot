export function signalTree(pid: number, signal?: NodeJS.Signals | 0): boolean;
export function treeGone(pid: number): boolean;
export function drainWindowsTree(pid: number): Promise<void>;
export function descendants(root: number, rows: {id:number; ppid:number; born:number}[], previous?: Map<number,number>): Map<number, number>;
