import { FileMutationGuard } from './file-mutation-guard';
import { throwIfCancelled } from './provider-runtime-error';
import type { ModelTool } from './provider-model-client';

/** The embedded loop always supplies its shared, model-visible read receipts.
 * Standalone callers retain the existing exact-edit API with a fresh internal snapshot. */
export function fileEditTool(workspace: string, signal?: AbortSignal, guard?: FileMutationGuard): ModelTool {
  return {
    definition: { type: 'function', function: {
      name: 'edit_file', description: '局部编辑已读取的文件/行范围。oldText 必须唯一匹配当前版本；文件变化或未读区域需先调用 read_file。保留其余内容。',
      parameters: { type: 'object', properties: { path: { type: 'string' }, oldText: { type: 'string', minLength: 1 }, newText: { type: 'string' } }, required: ['path', 'oldText', 'newText'], additionalProperties: false }
    } },
    execute: async input => {
      throwIfCancelled(signal);
      if (typeof input.path !== 'string' || typeof input.oldText !== 'string' || !input.oldText || typeof input.newText !== 'string' || Object.keys(input).some(key => !['path', 'oldText', 'newText'].includes(key))) throw new Error('edit_file 需要 path、非空 oldText 和 newText 字符串');
      const active = guard || new FileMutationGuard(workspace, signal);
      if (!guard) active.read({ path: input.path });
      return active.edit(input.path, input.oldText, input.newText);
    }
  };
}
