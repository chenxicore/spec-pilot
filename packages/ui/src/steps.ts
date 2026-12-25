// Live task_nodes.tools and historical rows use the same string format.
function parseStep(record: string) {
  const match = record.match(/^(?:\[step:(\d+)\] )?([\s\S]+?)\s+(running|in_progress|pending|done|completed|failed|error)$/i);
  if (!match) return { text: record, status: undefined };
  const state = match[3].toLowerCase();
  return {
    stepId: match[1],
    text: match[2].replace(/^File\s+/i, ''),
    status: ['done', 'completed'].includes(state)
      ? 'done'
      : ['failed', 'error'].includes(state) ? 'failed' : 'running',
  };
}

export function mergeStep(records: string[], record: string, streaming = false, stepId?: number) {
  // Keep the legacy string array. Persist only an opaque, turn-local correlation number.
  if (stepId) record = '[step:' + stepId + '] ' + record;
  const current = parseStep(record);
  if (current.status && (current.stepId || current.status !== 'running')) {
    for (let i = records.length - 1; i >= 0; i--) {
      const step = parseStep(records[i]);
      if (step.status === 'running' && (current.stepId ? current.stepId === step.stepId : current.text === step.text)) {
        records[i] = record;
        return;
      }
    }
  }
  const last = records.at(-1);
  if (last && !current.status && !parseStep(last).status) {
    if (streaming || record.startsWith(last)) {
      records[records.length - 1] = record;
      return;
    }
    if (last.startsWith(record)) return;
  }
  records.push(record);
  if (records.length > 256) records.shift();
}

export function steps(records: string[]) {
  const list: string[] = [];
  for (const record of records) mergeStep(list, record);
  return list.map((record) => {
    const { text, status } = parseStep(record);
    return { text, status };
  });
}
