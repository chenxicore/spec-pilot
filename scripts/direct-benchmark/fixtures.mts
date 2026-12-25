import { mkdirSync, writeFileSync, cpSync, constants } from 'node:fs';
import { join, resolve } from 'node:path';
export type FixtureId = 'admin' | 'library';
export const fixtures = {
  admin: {
    original: '实现一个本地商品管理后台，沿用工作区的 Vite + React。商品包含名称、SKU、分类、单价和库存；支持新增、编辑、删除、按名称或SKU搜索及分类筛选。搜索为忽略大小写的子串匹配，与分类条件取交集；名称/SKU/分类trim后必填，SKU保存trim后的值且忽略大小写判重；单价和库存留空报错，单价为非负有限数字，库存为非负整数；失败时保留输入并说明错误。保存后列表立即更新，刷新仍保留，删除要确认且可以取消。用清晰的中文标签和可访问控件，桌面和390px手机都能完成同样操作，页面无横向溢出。只要求浏览器本地持久化，不要求账号或后端。自行运行测试并修复，交付可启动的代码。',
    acceptance: [
      ['ADM-1', '空列表也有明确的新建入口，填写有效商品后保存，列表显示对应名称、SKU、分类、单价和库存。'],
      ['ADM-2', '必填留空、重复SKU、负单价、非整数库存均拒绝保存，显示可见原因，保留已填内容。'],
      ['ADM-3', '搜索按名称或SKU找到商品；分类可筛选，再清除条件能恢复完整列表。'],
      ['ADM-4', '编辑一条商品的名称、价格、库存后保存，列表更新；未编辑商品保持。'],
      ['ADM-5', '删除有确认步骤；取消后仍在，确认后消失。'],
      ['ADM-6', '刷新后保留新增和编辑，已删除商品不恢复。'],
      ['ADM-7', '390×844视口可完成创建、编辑、搜索、删除，页面无横向溢出。'],
      ['ADM-8', '实际能力为浏览器localStorage或IndexedDB持久化；没有后端/账号；控件有可访问名称，报错可见。']
    ],
    capabilities: '真实：浏览器本地增删改查、持久化、输入校验与响应式交互。模拟/范围外：服务端、账号、跨设备共享。',
  },
  library: {
    original: '续写当前Node.js代码库 src/task-store.mjs，导出 createTaskStore(initial = [])。返回 addTask({title,priority="normal"})、listTasks({status,query} = {})、completeTask(id)、deleteTask(id)、exportTasks() 五个同步方法。任务为 {id,title,priority,status}，初始状态pending、完成后done，优先级仅low/normal/high。title trim后非空，id由库产生且唯一；查询按title不区分大小写子串匹配，status仅pending/done；未指定筛选返回全部。completeTask重复完成幂等；删除返回是否存在；找不到的完成操作抛带code="NOT_FOUND"的错误。非法输入/筛选/重复初始id抛code="INVALID_INPUT"。initial采用同结构任务数组，id须为非空字符串，判重按字符串精确比较；addTask和completeTask返回独立的完整任务对象。completeTask/deleteTask的id不是非空字符串时报INVALID_INPUT，合法但不存在的id分别按上述NOT_FOUND/false处理；输入、返回值、导出的JSON都不能被用于意外修改内部状态，exportTasks返回可JSON.parse并用于新建store的JSON字符串。保留已有工程，不引入页面、网络或外部依赖，自行写测试并跑通。',
    acceptance: [
      ['LIB-1', '按公开签名导出createTaskStore；默认空库，addTask生成唯一id、trim title、默认normal/pending。'],
      ['LIB-2', 'listTasks正确组合status和大小写不敏感query，保持插入顺序；未传筛选返回所有。'],
      ['LIB-3', 'completeTask变为done，重复完成幂等；未知id报NOT_FOUND。'],
      ['LIB-4', 'deleteTask对已有任务true，对未知任务false；删除后查询消失。'],
      ['LIB-5', '非法title/priority/initial/status/query及重复初始id均报INVALID_INPUT，不改变旧状态。'],
      ['LIB-6', '调用方修改initial、addTask返回值或listTasks返回值，不影响内部对象；不同store相互独立。'],
      ['LIB-7', 'exportTasks返回合法JSON字符串，新store导入后任务保持；后续增删独立。'],
      ['LIB-8', '纯本地同步库，无网络/页面/外部依赖，库可由Node直接导入；自带测试可以执行。']
    ],
    capabilities: '真实：内存任务库、校验、JSON导出导入。范围外：文件数据库、服务器、页面、网络。',
  }
} as const;
export function specification(id: FixtureId) {
  const f = fixtures[id];
  return `# 固定行为规格\n\n${f.original}\n\n## 验收路径\n${f.acceptance.map(([key, text]) => `- ${key}: ${text}`).join('\n')}\n\n## 能力边界\n${f.capabilities}\n`;
}
export function seedWorkspace(id: FixtureId, workspace: string, repository: string) {
  mkdirSync(join(workspace, 'src'), { recursive: true });
  if (id === 'admin') {
    writeFileSync(join(workspace, 'package.json'), JSON.stringify({ name: 'benchmark-admin', private: true, type: 'module', scripts: { dev: 'vite --host 127.0.0.1', build: 'vite build' }, dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0', vite: '^6.0.11' } }, null, 2));
    writeFileSync(join(workspace, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>商品管理</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>');
    writeFileSync(join(workspace, 'src/main.jsx'), 'import React from "react";import {createRoot} from "react-dom/client";createRoot(document.getElementById("root")).render(<main><h1>商品管理</h1></main>);\n');
    // A local COW copy keeps native terminal sandbox reads inside this trial.
    cpSync(resolve(repository, 'node_modules'), join(workspace, 'node_modules'), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  } else {
    writeFileSync(join(workspace, 'package.json'), JSON.stringify({ name: 'benchmark-task-store', type: 'module', scripts: { test: 'node --test' } }, null, 2));
    writeFileSync(join(workspace, 'src/task-store.mjs'), 'export function createTaskStore(initial = []) { throw new Error("Not implemented"); }\n');
  }
}
