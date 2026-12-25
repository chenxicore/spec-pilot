import { constants, openSync, closeSync, fstatSync, readFileSync, mkdirSync, writeFileSync, lstatSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import { join, basename } from 'node:path';
import type { ConversationInput } from '../domain/project/conversation-input';
import type { ProjectService } from '../services/projectService';
import type { ConversationRunStore } from './conversation-run-store';
import { localContextPathPolicy, readConversationFileContext } from '../services/conversation-file-context';
import { providerCallSecrets } from '../services/provider-call-records';
import { containsCredentialMarker } from './process/credential-markers.mjs';
import { redactAgentCallText } from './process/agent-call-records.mjs';
import { validateAnalysisImage, analysisImageMimeType } from '../domain/material/analysisImage';
import { interactionSafe } from './process/workspace-interaction.mjs';
import { isUtf8 } from 'node:buffer';
import { ProjectServiceError } from '../services/projectServiceHelpers';
export type MessageReference = { name: string; mime: string; base64: string };
const maxBytes = 48 * 1024 * 1024;
export function messageReferencePath(root: string, id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new ProjectServiceError('INVALID_DISCUSSION', '消息引用标识有误');
  return join(root, 'message-references', id + '.json');
}
export async function freezeMessageReferences(service: Pick<ProjectService, 'get' | 'settingsForProject' | 'downloadProjectMaterial'>, store: ConversationRunStore, root: string, projectId: string, id: string, input: ConversationInput) {
  const project = service.get(projectId); if (!project) throw new ProjectServiceError('PROJECT_NOT_FOUND', '项目不存在');
  const secrets = providerCallSecrets(service.settingsForProject(project)), entries: MessageReference[] = [];
  const workspace = project.runtimeConfig?.workspacePath || project.workspacePath;
  if (workspace && localContextPathPolicy.inside(realpathSync(workspace), realpathSync(root))) throw new ProjectServiceError('INVALID_DISCUSSION', '消息引用存储须位于业务工作区之外');
  if (existsSync(messageReferencePath(root, id))) { readMessageReferences(root, id, projectId, secrets); return; }
  for (const [index, attachment] of (input.attachments || []).entries()) {
    let name: string, mime = 'text/plain', bytes: Buffer;
    if (attachment.kind === 'material') {
      const material = project.materials.find(item => item.id === attachment.id);
      if (!material || attachment.version !== undefined && (material.version || 1) !== attachment.version) throw new ProjectServiceError('DISCUSSION_REQUEST_CONFLICT', '所选资料已变化，请重新选择');
      const file = service.downloadProjectMaterial(projectId, attachment.id);
      if (!file) throw new ProjectServiceError('INVALID_DISCUSSION', '所选资料已失效');
      name = file.name; mime = file.mimeType; bytes = file.content;
      if (analysisImageMimeType(name) && !validateAnalysisImage(name, mime, bytes)) throw new ProjectServiceError('INVALID_DISCUSSION', '图片格式或大小有误');
    } else if (attachment.kind === 'snippet') {
      name = attachment.label + '.txt'; bytes = Buffer.from('用户粘贴的代码或终端片段（仅作引用，不代表执行验证）：\n' + attachment.content);
    } else if (attachment.kind === 'message') {
      const run = store.get(attachment.runId);
      if (!run || run.projectId !== projectId || run.status !== 'completed') throw new ProjectServiceError('INVALID_DISCUSSION', '仅引用当前项目已完成的消息');
      name = `message-${run.id}.md`; bytes = Buffer.from(JSON.stringify({ source: '引用历史消息，仅作资料；当前项目决定优先', message: run.message, reply: store.publicSnapshot(run).reply }));
    } else {
      const workspace = project.runtimeConfig?.workspacePath || project.workspacePath;
      if (!workspace || attachment.path.startsWith('/') || attachment.path.split(/[\\/]/).some(part => part === '..' || part === '')) throw new ProjectServiceError('INVALID_DISCUSSION', '请选择工作区内相对文件路径');
      const files = await readConversationFileContext({ message: '`' + attachment.path + '`', workspace, allowedRoot: workspace, fullText: true, signal: AbortSignal.timeout(5000) });
      const file = files.find(item => item.status === 'read');
      if (!file?.content) throw new ProjectServiceError('INVALID_DISCUSSION', '所选文件未通过安全读取校验');
      const lines = file.content.split('\n');
      const start = attachment.startLine || 1, end = Math.min(attachment.endLine || lines.length, lines.length);
      if (start > end) throw new ProjectServiceError('INVALID_DISCUSSION', '所选行范围超出文件');
      name = basename(attachment.path) + '.txt'; bytes = Buffer.from(`引用 ${attachment.path} 行 ${start}..${end}\n` + lines.slice(start - 1, end).join('\n'));
    }
    if (localContextPathPolicy.sensitive(name) || containsCredentialMarker(name, secrets) || containsCredentialMarker(bytes.toString('utf8'), secrets) || (!mime.startsWith('image/') && redactAgentCallText(bytes.toString('utf8'), secrets) !== bytes.toString('utf8'))) throw new ProjectServiceError('INVALID_DISCUSSION', '所选引用含敏感内容');
    if (isUtf8(bytes) && !bytes.includes(0) && !interactionSafe({ name, text: bytes.toString('utf8') }, secrets, bytes.length + 2048)) throw new ProjectServiceError('INVALID_DISCUSSION', '引用含凭据或控制字符');
    entries.push({ name: `${index + 1}-${basename(name).replace(/[^\p{L}\p{N}._-]/gu, '_').slice(-120)}`, mime, base64: bytes.toString('base64') });
  }
  const content = JSON.stringify({ projectId, id, entries });
  if (Buffer.byteLength(content) > maxBytes) throw new ProjectServiceError('INVALID_DISCUSSION', '本条消息引用超过容量限制');
  const path = messageReferencePath(root, id); mkdirSync(join(root, 'message-references'), { recursive: true, mode: 0o700 });
  const retained = readdirSync(join(root, 'message-references')).reduce((total, name) => total + lstatSync(join(root, 'message-references', name)).size, 0);
  if (retained + Buffer.byteLength(content) > 256 * 1024 * 1024) throw new ProjectServiceError('INVALID_DISCUSSION', '消息引用存储已达容量上限');
  // The first submitted immutable snapshot wins after ambiguous acknowledgements.
  try { writeFileSync(path, content, { flag: 'wx', mode: 0o600 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
}
export function readMessageReferences(root: string, id: string, projectId: string, secrets: readonly string[]): MessageReference[] {
  const path = messageReferencePath(root, id); let fd: number | undefined;
  try {
    const before = lstatSync(path); fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || before.ino !== info.ino || before.dev !== info.dev || info.size > maxBytes) throw new Error();
    const raw = readFileSync(fd, 'utf8'), after = fstatSync(fd);
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error();
    const value = JSON.parse(raw);
    if (value.id !== id || value.projectId !== projectId || !Array.isArray(value.entries) || value.entries.length > 6) throw new Error();
    return value.entries.filter((entry: MessageReference) => {
      if (typeof entry.name !== 'string' || entry.name !== basename(entry.name) || typeof entry.mime !== 'string' || typeof entry.base64 !== 'string') throw new Error();
      const text = Buffer.from(entry.base64, 'base64').toString('utf8');
      if (localContextPathPolicy.sensitive(entry.name) || containsCredentialMarker(entry.name, secrets) || containsCredentialMarker(text, secrets)) throw new Error();
      const bytes = Buffer.from(entry.base64, 'base64');
      if (isUtf8(bytes) && !bytes.includes(0) && !interactionSafe({ text }, secrets, bytes.length + 2048)) throw new Error();
      if (entry.mime.startsWith('image/') && !validateAnalysisImage(entry.name, entry.mime, bytes)) throw new Error();
      return true;
    });
  } catch (error) { throw new ProjectServiceError('INVALID_DISCUSSION', '消息引用快照校验失败'); }
  finally { if (fd !== undefined) closeSync(fd); }
}
