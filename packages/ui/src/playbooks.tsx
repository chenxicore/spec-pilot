import { TurnOptions } from './turn-options';
import type { Favorite } from './model-families';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronRight, MessageSquare, Plus, ShieldCheck, Users, X } from 'lucide-react';
import { PickerIcon } from './picker-icon';
import { Choice } from './choice';
import { ConfirmRemoval } from './capabilities';
import { api, names, type Space } from './index';
import { tr } from './i18n';
import type { ProviderInfo } from './agents';
import type { settingsWriter } from './flow';
import type { Effort } from './navigation';

type Assignment = { provider: string; model?: string; effort?: Effort };
type Member = Assignment & { id: string; name: string; focus: string; kind: 'member' | 'review' | 'write' | 'research' };
type Config = {
  name: string;
  slug: string;
  summary: string;
  lead: Assignment | null;
  members: Member[];
  rules: string;
  maxRework: number;
  reviewPolicy?: 'on_demand' | 'always';
  confirmPlan?: boolean;
  style?: 'pragmatic' | 'balanced' | 'custom';
};
export type Book = Config & { id: string; workspaceIds: string[] };
export type BookProps = { list: Book[]; spaces: Space[]; reload: () => Promise<void>; selected?: string };
type Props = BookProps & {
  agents: ProviderInfo[];
  report: (e: Error) => void;
  writer: typeof settingsWriter;
  favorites: Favorite[];
  saveFavorites: (value: Favorite[]) => void;
};
const short = (id: string) => (id === 'antigravity' ? 'AGY' : (names[id] ?? id));
export function Playbooks(props: Props) {
  const { list, agents, reload, report } = props;
  const [selected, choose] = useState(props.selected);
  const book = list.find((b) => b.id === selected);
  const [busy, lock] = useState(false);
  const available = agents.filter(
    (a) => a.dual && a.enabled && a.runMode !== 'cli' && a.selectable && a.matrix.readOnly,
  );
  const coders = available.filter((a) => a.matrix.workspaceWrite);
  const preferred = coders.length ? coders : available;
  if (book)
    return <Editor key={book.id} {...props} book={book} agents={available} back={() => choose(undefined)} />;
  const pick = (id: string, pool = available) => (pool.find((a) => a.id === id) ?? pool[0])?.id;
  const lead: Assignment | null = null;
  const review: Member = {
    id: 'reviewer',
    kind: 'review',
    name: tr('bookReview'),
    provider: pick('pi'),
    focus: tr('bookAuditFocus'),
  };
  const coder: Member = {
    id: 'coder',
    kind: 'member',
    name: tr('bookCode'),
    provider: pick('codex', preferred),
    focus: '',
  };
  const templates: Config[] = [
    {
      name: tr('bookDefault'),
      slug: 'dev-flow',
      summary: tr('bookBrief'),
      lead,
      members: [coder, review],
      rules: tr('bookTemplate'),
      maxRework: 2,
    },
    {
      name: tr('bookParallel'),
      slug: 'fullstack',
      summary: tr('bookParallelBrief'),
      lead,
      members: [
        {
          ...coder,
          id: 'front',
          name: tr('bookFront'),
          provider: pick('claude', preferred),
          focus: tr('bookFrontFocus'),
        },
        { ...coder, id: 'back', name: tr('bookBack'), focus: tr('bookBackFocus') },
        review,
      ],
      rules: tr('bookParallelRules'),
      maxRework: 2,
    },
    { name: tr('bookBlank'), slug: 'my-team', summary: '', lead, members: [], rules: '', maxRework: 2 },
  ];
  async function create(template: Config) {
    lock(true);
    try {
      let slug = template.slug;
      for (let i = 2; list.some((b) => b.slug === slug); i++) slug = template.slug + '-' + i;
      let name = template.name;
      for (let i = 2; list.some((b) => b.name === name); i++) name = template.name + ' ' + i;
      const result = await api<{ id: string }>('playbooks', { ...template, slug, name });
      await reload();
      choose(result.id);
    } catch (e) {
      report(e as Error);
    } finally {
      lock(false);
    }
  }
  const blocked = busy || !available.length || list.length >= 20;
  const empty = !list.length;
  return (
    <div className="settingsScroll" key="teams">
      <div className="settingsContent playbooks">
        <div className="bookTop">
          <div className="skillIntro">
            <strong>{tr('books')}</strong>
            <p>{tr('booksIntro')}</p>
          </div>
          <button className="primary" disabled={blocked} onClick={() => create(templates[2])}>
            <Plus />
            {tr('newBook')}
          </button>
        </div>
        {!available.length && <p role="status">{agents.length ? tr('noAgent') : tr('loading')}</p>}
        {empty ? (
          <div className="bookEmpty">
            <Users size={24} strokeWidth={1.6} />
            <strong>{tr('bookEmpty')}</strong>
            <p>{tr('bookStart')}</p>
          </div>
        ) : (
          <>
            <div className="bookLine">
              <strong>
                {tr('bookMine')} ({list.length})
              </strong>
              <span>{tr('bookOpen')}</span>
            </div>
            <div className="bookGrid">
              {list.map((b) => (
                <button key={b.id} aria-label={tr('bookConfigure') + ' · ' + b.name} onClick={() => choose(b.id)}>
                  <span className="bookTitle">
                    <strong>{b.name}</strong>
                    <code>/{b.slug}</code>
                  </span>
                  {b.summary && <span>{b.summary}</span>}
                  <span className="bookBadges">
                    <span>
                      {tr('bookLeader')} · {b.lead ? short(b.lead.provider) : tr('bookLeadFollowBadge')}
                    </span>
                    {b.members.map((m) => (
                      <span key={m.id}>
                        {m.name} · {short(m.provider)}
                      </span>
                    ))}
                  </span>
                  <span className="bookFoot">
                    {b.workspaceIds.length
                      ? tr('bookBound') + ' ' + b.workspaceIds.length
                      : tr('bookUnbound')}
                    <span>
                      {tr('bookConfigure')} <ChevronRight />
                    </span>
                  </span>
                </button>
              ))}
            </div>
            <div className="bookLine">
              <strong>{tr('bookQuick')}</strong>
            </div>
          </>
        )}
        <div className={'bookTemplates' + (empty ? ' initial' : '')}>
          {templates.map((t) => (
            <button
              key={t.slug}
              disabled={blocked}
              onClick={() => create(t)}
            >
              <strong>{t.name}</strong>
              <span>{t.summary || tr('bookBlankBrief')}</span>
              {empty && (
                <span className="bookBadges">
                  <span>{tr('bookLeader')}</span>
                  {t.members.length ? (
                    t.members.map((m) => <span key={m.id}>{m.name}</span>)
                  ) : (
                    <span>+ {tr('bookAny')}</span>
                  )}
                </span>
              )}
              <span className="bookFoot">
                {!empty && <Plus />}
                {t.members.length ? tr('bookCreate') : tr('bookZero')}
                {empty && <ArrowRight />}
              </span>
            </button>
          ))}
        </div>
        {empty && (
          <p className="bookAside">
            {tr('bookAside')} <code>/</code> {tr('bookTemp')} <code>/race</code> {tr('bookRace')}
          </p>
        )}
      </div>
    </div>
  );
}

function fieldHints(draft: Config, list: Book[], id: string) {
  const name = draft.name.trim();
  const nameHint = !name
    ? tr('bookNameHint')
    : list.some((b) => b.id !== id && b.name === name)
      ? tr('bookNameTaken')
      : '';
  const slugHint = !/^[a-z][a-z0-9-]{1,31}$/.test(draft.slug)
    ? tr('bookSlugHint')
    : ['team', 'review', 'clear', 'race', 'discuss'].includes(draft.slug)
      ? tr('bookReserved')
      : list.some((b) => b.id !== id && b.slug === draft.slug)
        ? tr('bookSlugTaken')
        : '';
  const missingReview = draft.reviewPolicy === 'always' && !draft.members.some(m => m.kind === 'review');
  const incomplete = !!(missingReview || nameHint || slugHint || draft.members.some((m) => !m.name.trim()));
  return { nameHint, slugHint, incomplete };
}
function Avatar({ provider }: { provider: string }) {
  return <span className="bookAvatar" data-agent={provider} aria-hidden="true"><PickerIcon id={provider} /></span>;
}

function Editor({
  book,
  list,
  agents,
  spaces,
  reload,
  writer,
  favorites,
  saveFavorites,
  report,
  back,
}: Props & { book: Book; back: () => void }) {
  const { id, workspaceIds, ...config } = book;
  const [draft, set] = useState(config),
    [saving, savingNow] = useState(false),
    [busy, lock] = useState(false),
    [error, warn] = useState('');
  const { nameHint, slugHint, incomplete } = fieldHints(draft, list, id);
  const latest = useRef(draft);
  const mounted = useRef(true);
  const saveFailed = useRef(false);
  const [{ schedule, flush }] = useState(() =>
    writer(
      async (path, value) => {
        // A partial edit can supersede a valid draft before its debounce expires.
        if (value !== latest.current) return;
        await api(path, value, 'PUT');
        await reload();
      },
      (pending, problem) => {
        if (!mounted.current) {
          if (problem) report(Error(problem));
          return;
        }
        saveFailed.current = !!problem;
        savingNow(pending);
        warn(problem || '');
      },
    ),
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void flush();
    };
  }, []);
  const leave = useCallback(async () => {
    if (busy) return;
    await flush();
    if (!saveFailed.current) back();
  }, [busy, flush, back]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.isComposing &&
        !e.defaultPrevented &&
        !e.repeat &&
        !document.querySelector('.palette')
      ) {
        e.preventDefault();
        void leave();
      }
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [leave]);
  const path = 'playbooks/' + id;
  function edit(change: Partial<Config>) {
    const next = { ...draft, ...change };
    latest.current = next;
    set(next);
    if (!fieldHints(next, list, id).incomplete) schedule(path, next);
  }
  async function mutate(space?: string) {
    lock(true);
    try {
      await flush();
      if (space)
        await api(
          'workspaces/' + space + '/playbook',
          { playbookId: workspaceIds.includes(space) ? null : id },
          'PUT',
        );
      else await api(path, undefined, 'DELETE');
      await reload();
      if (!space) back();
    } catch (e) {
      report(e as Error);
    } finally {
      lock(false);
    }
  }
  const members = draft.members;
  const styles = { pragmatic: tr('pragmatic'), balanced: tr('balanced'), custom: tr('customStyle') };
  const style = draft.style ?? 'pragmatic';
  const writers = agents.filter((a) => a.matrix.workspaceWrite);
  function picker(value: Assignment, label: string, change: (next: Assignment) => void, pool = agents) {
    const { provider, model, effort } = value;
    return (
      <TurnOptions
        row
        ariaLabel={label}
        agents={pool}
        agent={pool.find((a) => a.id === provider)}
        model={model}
        effort={effort}
        running={busy || !pool.length}
        favorites={favorites}
        saveFavorites={saveFavorites}
        change={({ agent, ...fields }) => change({ provider: agent ?? provider, model, effort, ...fields })}
      />
    );
  }
  const hasReviewer = members.some(m => m.kind === 'review');
  const full = members.length >= 6 || !agents.length;
  function add() {
    const id = 'role-' + crypto.randomUUID().slice(0, 8);
    edit({
      members: [
        ...members,
        {
          id,
          name: tr('bookRole') + ' ' + (members.length + 1),
          kind: 'member',
          provider: agents[0].id,
          focus: '',
        },
      ],
    });
  }
  return (
    <>
      <div className="bookHeader">
        <div className="bookHead">
          <button disabled={busy} onClick={leave}>
            <ArrowLeft />
            {tr('bookReturn')}
          </button>
          {incomplete ? (
            <small className="bookHint" role="status">
              {tr('bookPending')}
            </small>
          ) : (
            !error && (
              <small className="autoSave" role="status">
                {saving ? tr('autoSaving') : <><i />{tr('autoSaved')}</>}
              </small>
            )
          )}
          <ConfirmRemoval
            disabled={busy}
            label={tr('bookRemove')}
            confirm={tr('bookDelete')}
            remove={() => void mutate()}
          />
          {!incomplete && error && (
            <small role="alert">
              {tr('bookInvalid')} · {error}
            </small>
          )}
        </div>
      </div>
      <div className="settingsScroll" key={id}>
        <section className="settingsContent bookEditor" onBlur={flush}>
          <div className="bookBasics">
            <label>
              <input
                placeholder={tr('bookName')}
                aria-label={tr('bookName')}
                aria-invalid={!!nameHint}
                aria-describedby={nameHint ? 'team-name-hint' : undefined}
                maxLength={60}
                value={draft.name}
                onChange={(e) => edit({ name: e.target.value })}
              />
              {nameHint && (
                <small className="bookHint" id="team-name-hint">
                  {nameHint}
                </small>
              )}
            </label>
            <label>
              <span className="bookSlugField">
                /
                <input
                  aria-label={tr('bookSlug')}
                  placeholder="dev-flow"
                  aria-invalid={!!slugHint}
                  aria-describedby={slugHint ? 'team-slug-hint' : undefined}
                  maxLength={32}
                  value={draft.slug}
                  onChange={(e) => edit({ slug: e.target.value })}
                />
              </span>
              {slugHint && (
                <small className="bookHint" id="team-slug-hint">
                  {slugHint}
                </small>
              )}
            </label>
            <label>
              <input
                aria-label={tr('bookSummary')}
                placeholder={tr('bookSummaryHint')}
                maxLength={160}
                value={draft.summary}
                onChange={(e) => edit({ summary: e.target.value })}
              />
            </label>
          </div>
          <div className="bookLine">
            <strong>{tr('bookPool')}</strong>
          </div>
          <div className="bookMembers">
            <div className="bookRow bookLead">
              {draft.lead ? (
                <Avatar provider={draft.lead.provider} />
              ) : (
                <span className="bookAvatar" data-agent="follow" aria-hidden="true">
                  <MessageSquare />
                </span>
              )}
              <div className="bookPerson">
                <strong className="bookName">
                  {tr('bookLeader')}
                  {tr('bookLeader') !== 'Lead' && <small>Lead</small>}
                </strong>
                <span className="memberInfo">{tr('leadPolicy')}</span>
              </div>
              <div className="bookKind" data-kind={draft.lead ? 'fixed' : 'follow'}>
                <Choice
                  label={tr('bookLeadMode')}
                  value={draft.lead ? 'fixed' : 'follow'}
                  disabled={busy || (!draft.lead && !agents.length)}
                  options={[
                    ['follow', tr('bookLeadFollow')],
                    ['fixed', tr('bookLeadFixed')],
                  ]}
                  hint={(v) => tr(v === 'follow' ? 'bookLeadFollowHint' : 'bookLeadFixedHint')}
                  change={(v) => {
                    if (v === 'follow') edit({ lead: null });
                    else if (!draft.lead && agents.length)
                      edit({ lead: { provider: (agents.find((a) => a.id === 'antigravity') ?? agents[0]).id } });
                  }}
                />
              </div>
              {draft.lead ? (
                picker(draft.lead, tr('bookLead'), (lead) => edit({ lead }))
              ) : (
                <span className="bookFollowNote">{tr('bookLeadFollowNote')}</span>
              )}
            </div>
            {members.map((m, i) => {
              const modify = (fields: Partial<Member>) =>
                edit({ members: members.map((row) => (row === m ? { ...m, ...fields } : row)) });
              // A legacy write assignment retains its restriction until explicitly changed.
              const kind = m.kind === 'write' ? 'member' : m.kind;
              return (
                <div className="bookRow member" key={m.id}>
                  <Avatar provider={m.provider} />
                  <div className="bookPerson">
                    <div className="bookName">
                      <input
                        aria-label={tr('bookRole') + ' ' + (i + 1)}
                        placeholder={tr('bookRole')}
                        aria-invalid={!m.name.trim()}
                        aria-describedby={!m.name.trim() ? 'role-hint-' + m.id : undefined}
                        maxLength={40}
                        value={m.name}
                        onChange={(e) => modify({ name: e.target.value })}
                      />
                      {!m.name.trim() && (
                        <small className="bookHint" id={'role-hint-' + m.id}>{tr('bookRoleHint')}</small>
                      )}
                    </div>
                    <div className="memberInfo">
                      <input
                        aria-label={tr('bookFocus') + ' ' + (i + 1)}
                        maxLength={240}
                        placeholder={tr('bookFocus')}
                        value={m.focus}
                        onChange={(e) => modify({ focus: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="bookKind" data-kind={kind}>
                    <Choice
                      label={tr('bookKind') + ' ' + (i + 1)}
                      value={kind}
                      options={[
                        ['research', tr('bookResearch')],
                        ['member', tr('bookMember')],
                        ['review', tr('bookAudit')],
                      ]}
                      optionIcon={(v) => v === 'review' ? <ShieldCheck /> : null}
                      hint={(v) => tr(v === 'review' ? 'bookAuditHint' : v === 'research' ? 'bookResearchHint' : 'bookMemberHint')}
                      change={(v) => {
                        if (v !== kind) modify({ kind: v as Member['kind'] });
                      }}
                    />
                  </div>
                  {picker(m, m.name.trim() || tr('bookRole'), modify, m.kind === 'write' ? writers : agents)}
                  <button
                    className="bookDrop"
                    aria-label={tr('bookDrop') + ' ' + (i + 1)}
                    onClick={() => edit({ members: members.filter((row) => row !== m) })}
                  >
                    <X />
                  </button>
                </div>
              );
            })}
            <div className="bookAddRow">
              <button disabled={full} onClick={add}>
                <Plus />
                {tr('bookAdd')}
              </button>
              {!members.length && <span>{tr('bookSolo')}</span>}
            </div>
          </div>
          <div className="bookLine">
            <strong>{tr('bookStrategy')}</strong>
          </div>
          <div className="bookRules">
            <textarea
              aria-label={tr('bookRules')}
              placeholder={tr('bookRulesHint')}
              maxLength={2000}
              rows={2}
              value={draft.rules}
              onChange={(e) => edit({ rules: e.target.value })}
            />
            <div className="bookOptions bookPolicies">
              <div>
                <div><strong>{tr('bookConfirmPlan')}</strong><small>{tr('bookConfirmPlanHint')}</small></div>
                <input type="checkbox" role="switch" aria-label={tr('bookConfirmPlan')}
                  checked={!!draft.confirmPlan} onChange={e => edit({ confirmPlan: e.target.checked })} />
              </div>
              <div>
                <div><strong>{tr('bookAlwaysReview')}</strong>
                  <small className={!hasReviewer ? 'bookHint' : undefined}>
                    {tr(hasReviewer ? 'bookAlwaysReviewHint' : 'bookNeedsReview')}
                  </small>
                </div>
                <input type="checkbox" role="switch" aria-label={tr('bookAlwaysReview')}
                  disabled={!hasReviewer && draft.reviewPolicy !== 'always'}
                  checked={draft.reviewPolicy === 'always'}
                  onChange={e => edit({ reviewPolicy: e.target.checked ? 'always' : 'on_demand' })} />
              </div>
            </div>
            <details>
              <summary>
                <ChevronRight />
                {tr('bookAdvanced')}
                <span>{styles[style]} · {tr('bookLimit').replace('{n}', String(draft.maxRework))}</span>
              </summary>
              <div className="bookOptions">
                <div>
                  <div><strong>{tr('bookStyle')}</strong><small>{tr('bookStyleHint')}</small></div>
                  <div className="bookSegments" role="group" aria-label={tr('bookStyle')}>
                    {(['pragmatic', 'balanced', 'custom'] as const).map((key) => (
                      <button key={key} aria-pressed={style === key} onClick={() => edit({ style: key })}>
                        {styles[key]}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div><strong>{tr('bookRework')}</strong><small>{tr('bookReworkHint')}</small></div>
                  <div className="bookSegments" role="group" aria-label={tr('bookRework')}>
                    {[0, 1, 2, 3].map((n) => (
                      <button key={n} aria-pressed={draft.maxRework === n} onClick={() => edit({ maxRework: n })}>
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </details>
          </div>
          <div className="bookLine">
            <strong>{tr('bookProjects')}</strong>
            <span>{slugHint ? tr('bookGeneric') : tr('bookOnce').replace('{slug}', draft.slug)}</span>
          </div>
          <div className="bookLinks">
            {spaces.map((w) => {
              const bound = workspaceIds.includes(w.id);
              return (
                <button
                  key={w.id}
                  title={w.path}
                  aria-pressed={bound}
                  disabled={busy || incomplete || saving || !!error}
                  onClick={() => void mutate(w.id)}
                >
                  {bound ? <Check /> : <Plus />}
                  {w.path.split('/').pop()}
                </button>
              );
            })}
            {!spaces.length && <small>{tr('workspaceRequired')}</small>}
          </div>
        </section>
      </div>
    </>
  );
}
