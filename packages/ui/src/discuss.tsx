import { useEffect, useState } from 'react';
import { ChevronRight, MessagesSquare } from 'lucide-react';
import { names, statuses, type Turn } from './index';
import type { ProviderInfo } from './agents';
import { message, tr } from './i18n';
import { RacePicker, SeatFields, details, type Entry } from './race';
import { PickerIcon } from './picker-icon';
import { Decision } from './conversation';
import { CopyText, Prose } from './results';

export type Discussion = { participants: Entry[]; synthesizer?: Entry };
type Options = { agents: ProviderInfo[]; menu: (open: boolean) => void };

function Synthesizer({ agents, menu, value, update }: Options & {
  value: Entry;
  update: (seat: Entry) => void;
}) {
  return (
    <div className="raceSeat synthSeat">
      <small>{tr('synthAgent')}</small>
      <SeatFields agents={agents} menu={menu} value={value} update={update}
        label={tr('synthAgent')} modelLabel={tr('synthModel')} />
    </div>
  );
}

export function DiscussPicker({ value, change, lead, ...options }: Options & {
  value: Discussion;
  lead: Entry;
  change: (next?: Discussion) => void;
}) {
  return (
    <div className="discussPicker">
      <RacePicker {...options} discussion value={value.participants}
        change={(participants) => change(participants && { ...value, participants })} />
      <Synthesizer {...options} value={value.synthesizer ?? lead}
        update={(synthesizer) => change({ ...value, synthesizer })} />
    </div>
  );
}

const active = (t: Turn) => ['pending', 'running', 'ready'].includes(t.status);
const passed = (t: Turn) => ['passed', 'done'].includes(t.status);
export const discussionTab = (t: Turn) => 'discussion:' + t.id;

export function DiscussCard({ batch, current, busy, open, act, selected, ...options }: Options & {
  batch: Turn[];
  current: boolean;
  busy: boolean;
  open: (turn: Turn) => void;
  act: (action: string, body: object) => void;
  selected?: string;
}) {
  const participants = batch.filter((t) => details(t).discuss === 'participant');
  const summaries = batch.filter((t) => details(t).discuss === 'summary');
  const successful = summaries.filter(passed).at(-1);
  const answers = participants.filter(passed);
  const running = batch.some(active);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const [choice, choose] = useState<Entry>();
  const synthesizer = choice ?? (successful && {
    provider: successful.provider, model: details(successful).model,
  });
  return (
    <article className="turn raceCard discussCard">
      <div className="userMessage"><div className="user">{batch[0].prompt}</div></div>
      <div className="raceHeading">
        <MessagesSquare size={16} /><b>{tr('discussTitle')}</b><small>{tr('readOnly')}</small>
      </div>
      <div className="raceList">
        {participants.map((t, i) => {
          const d = details(t);
          return (
            <div key={t.id} className="raceRow" data-active={selected === discussionTab(t)}>
              <button className="raceOpen" onClick={() => open(t)}>
                <b>{'ABC'[i]}</b>
                <PickerIcon id={t.provider} />
                <span><strong>{names[t.provider]}</strong> {d.model ?? d.explicitModel}</span>
                <small>{t.status === 'pending' ? tr('queued') : statuses[t.status]}
                  {d.started && ' · ' + Math.max(0, Math.round(((d.ended ?? now) - d.started) / 1000)) + 's'}
                </small>
                <ChevronRight size={14} />
              </button>
              {active(t) && <button disabled={busy} onClick={() => act('cancelCandidate', { nodeId: t.id })}>
                {tr('stop')}
              </button>}
              {t.error && <small role="alert">{message(t.error)}</small>}
            </div>
          );
        })}
      </div>
      {batch.map((t) => t.pending && <Decision key={t.id} item={JSON.parse(t.pending)}
        act={(action, value) => act(action, { ...(value as object), node: t.id })} />)}
      {!running && !answers.length && <p role="alert">{tr('discussFailed')}</p>}
      {!!answers.length && (
        <details className="discussionSources">
          <summary><ChevronRight size={14} />{tr('discussSources')}</summary>
          {answers.map((t) => <p key={t.id}>
            <strong>{t.slot!.slice(-1).toUpperCase()} · {names[t.provider]}</strong>{' '}
            {t.reply.slice(0, 220)}{t.reply.length > 220 && '…'}
          </p>)}
        </details>
      )}
      {summaries.map((t) => (
        <section className="discussionSummary" key={t.id}>
          <div className="meta liveAgent">
            <PickerIcon id={t.provider} /><strong>{tr('discussSummary')}</strong>
            <small>{names[t.provider]} · {details(t).model || tr('defaultModel')}</small>
            {!passed(t) && <small>{statuses[t.status]}</small>}
            {t.reply && <CopyText text={t.reply} />}
          </div>
          {t.reply && <Prose text={t.reply} />}
          {t.error && <p role="alert">{message(t.error)}</p>}
        </section>
      ))}
      {batch.some((t) => details(t).tokenWarning) && <small>{tr('tokenWarningThresholdExceeded')}</small>}
      {current && successful && !running && synthesizer && (
        <div className="discussAgain">
          <Synthesizer {...options} value={synthesizer} update={choose} />
          <button disabled={busy || !options.agents.some((p) => p.id === synthesizer.provider)}
            onClick={() => act('discussSynthesis', { batch: details(batch[0]).batch, synthesizer })}>
            {tr('discussAgain')}
          </button>
        </div>
      )}
    </article>
  );
}
