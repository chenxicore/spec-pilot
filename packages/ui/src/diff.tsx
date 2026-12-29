import { tr } from './i18n';
import { useState } from 'react';
import { isAdmin, api } from './index';
export function lines(diff: string) {
  let old = 0,
    current = 0;
  return diff.split('\n').map((snippet, i) => {
    const hunk = /^@@ -(\d+),\d+ \+(\d+),\d+ @@/.exec(snippet);
    if (hunk) {
      old = Number(hunk[1]) - 1;
      current = Number(hunk[2]) - 1;
    }
    const context = i >= 2 && snippet.startsWith(' ');
    const line = i < 2 ? 0 : snippet.startsWith('+') ? ++current : snippet.startsWith('-') ? ++old : 0;
    return { snippet, line, context: context ? [++old, ++current] : undefined };
  });
}
export function Diff({ file, diff, send }: { file: string; diff: string; send: (text: string) => void }) {
  const [comments, set] = useState<Record<number, string>>({}),
    [error, warn] = useState('');
  const rows = lines(diff);
  const keys = Object.keys(comments).map(Number);
  const change = (i: number, text: string) => set((old) => ({ ...old, [i]: text }));
  async function submit() {
    const notes = keys.map((i) => ({
      file,
      line: rows[i].line,
      snippet: rows[i].snippet.slice(0, 300),
      comment: comments[i],
    }));
    try {
      const r = await api<{ text: string }>('feedback', notes);
      send(tr('applyTheseLineComments') + r.text);
      set({});
      warn('');
    } catch (e) {
      warn((e as Error).message);
    }
  }
  return (
    <>
      <pre className="diff">
        {rows.map(({ snippet, line, context }, i) =>
          context ? (
            <div key={i} className="row">
              <small>{context[0]}</small>
              <small>{context[1]}</small>
              <span />
              <code>{snippet}</code>
            </div>
          ) : line ? (
            <div key={i}>
              <div className={snippet.startsWith('+') ? 'row added' : 'row removed'}>
                <small>{snippet.startsWith('-') ? line : ''}</small>
                <small>{snippet.startsWith('+') ? line : ''}</small>
                {!isAdmin() ? <span /> : <button
                  className={snippet.startsWith('+') ? 'add' : 'del'}
                  aria-label={tr('commentOnLine') + line + tr('lineSuffix')}
                  title={tr('commentOnLine') + line + tr('lineSuffix')}
                  onClick={() => {
                    if (!(i in comments) && keys.length < 20) change(i, '');
                  }}
                >
                  +
                </button>}
                <code>{snippet}</code>
              </div>
              {i in comments && (
                <div className="bar">
                  <input
                    autoFocus
                    placeholder={tr('addAComment')}
                    aria-label={tr('line') + line + tr('comment')}
                    maxLength={500}
                    value={comments[i]}
                    onChange={(e) => change(i, e.target.value)}
                  />
                  <button
                    onClick={() => {
                      const next = { ...comments };
                      delete next[i];
                      set(next);
                    }}
                  >
                    {tr('delete')}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div key={i}>{snippet}</div>
          ),
        )}
      </pre>
      {!!keys.length && (
        <div className="bar notes">
          <button className="primary" disabled={keys.some((i) => !comments[i].trim())} onClick={submit}>
            {tr('sendToChat')}
          </button>
          <small>{error || keys.length + tr('notes')}</small>
        </div>
      )}
    </>
  );
}
