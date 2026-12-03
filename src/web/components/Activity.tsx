import { useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { ActivityItem } from '../lib/api.ts';
import { isActive, qk, useActivity } from '../lib/hooks.ts';
import { StateGlyph } from './marks.tsx';

/*
 * Several things can be under way at once, on pages you are not looking at.
 * This is the one place that always says what they are, and what has finished
 * since you last looked.
 */

const WORDS: Record<ActivityItem['kind'], { waiting: string; doing: string; done: string; stopped: string; unnamed: string }> = {
  'profile.analyze': { waiting: 'Waiting to be read', doing: 'Reading your resume', done: 'Profile ready', stopped: 'Resume wasn’t read', unnamed: 'Your resume' },
  'fitting.analyze': { waiting: 'Waiting to be measured', doing: 'Measuring the fit', done: 'Fit measured', stopped: 'Couldn’t be measured', unnamed: 'New job' },
  'fitting.rematch': { waiting: 'Waiting to be re-measured', doing: 'Re-measuring the fit', done: 'Fit re-measured', stopped: 'Couldn’t be re-measured', unnamed: 'New job' },
  'suit.generate': { waiting: 'Waiting to be tailored', doing: 'Tailoring your suit', done: 'Suit ready', stopped: 'Tailoring didn’t finish', unnamed: 'New job' },
  'suit.screen': { waiting: 'Waiting for its blind read', doing: 'Blind read of the PDF', done: 'Blind read finished', stopped: 'Blind read didn’t finish', unnamed: 'Your suit' },
};

export interface Described {
  name: string;
  line: string;
  /** More than fits on the line: the stage in full, or why it stopped. */
  more: string | undefined;
  href: string;
  glyph: 'active' | 'pending' | 'done' | 'failed';
}

export function describe(item: ActivityItem): Described {
  const words = WORDS[item.kind];
  const made = item.kind === 'suit.generate' && item.status === 'succeeded' ? (item.result as { applicationId?: string } | null)?.applicationId : null;
  const href = item.kind === 'profile.analyze' ? '/profile' : item.kind === 'suit.screen' ? `/suits/${item.subjectId}` : made ? `/suits/${made}` : `/tailor/${item.subjectId}`;
  const name = item.subject.title ?? words.unnamed;
  if (item.status === 'queued') return { name, href, glyph: 'pending', line: words.waiting, more: 'Starts as soon as something else finishes.' };
  if (item.status === 'running') {
    const at = item.stages.findIndex((s) => s.status === 'active');
    const step = at >= 0 ? at + 1 : Math.min(item.stages.length, item.stages.filter((s) => s.status === 'done' || s.status === 'skipped').length + 1);
    return { name, href, glyph: 'active', line: `${words.doing} · step ${step} of ${item.stages.length}`, more: item.stages[at]?.label };
  }
  if (item.status === 'succeeded') return { name, href, glyph: 'done', line: words.done, more: item.subject.detail ?? undefined };
  return { name, href, glyph: 'failed', line: words.stopped, more: [item.error?.message, item.error?.action].filter(Boolean).join(' ') || undefined };
}

const DISMISSED = 'perfect-suit.activity.dismissed';
const SINCE = 'perfect-suit.activity.since';
const NOTICE_MS = 9_000;

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private windows may refuse; the list then simply starts fresh next time */
  }
}

function readDismissed(): string[] {
  try {
    const list = JSON.parse(stored(DISMISSED) ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Results from before this browser first showed the list are old news; only what finishes afterwards is announced. */
function announcedSince(): string {
  const since = stored(SINCE);
  if (since) return since;
  const now = new Date().toISOString();
  store(SINCE, now);
  return now;
}

/** A result being announced, and when the announcement leaves by itself. */
interface Announcement {
  item: ActivityItem;
  until: number;
}

export interface ActivityFeed {
  active: ActivityItem[];
  finished: ActivityItem[];
  notices: ActivityItem[];
  dismiss(ids: string[]): void;
  closeNotice(id: string): void;
}

/**
 * The live list, plus the two things that follow from it: pages refresh when
 * work they show finishes somewhere else, and a result you weren't watching
 * is announced once.
 */
export function useActivityFeed(): ActivityFeed {
  const qc = useQueryClient();
  const { pathname } = useLocation();
  const items = useActivity().data;
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  const [since] = useState(announcedSince);
  const [notices, setNotices] = useState<Announcement[]>([]);
  const watching = useRef(new Set<string>());
  const path = useRef(pathname);
  path.current = pathname;

  const dismiss = useCallback((ids: string[]) => {
    if (!ids.length) return;
    setDismissed((prev) => {
      const next = [...prev.filter((id) => !ids.includes(id)), ...ids].slice(-200);
      store(DISMISSED, JSON.stringify(next));
      return next;
    });
  }, []);
  const closeNotice = useCallback((id: string) => setNotices((list) => list.filter((n) => n.item.id !== id)), []);

  useEffect(() => {
    if (!items) return;
    const now = new Map(items.map((i) => [i.id, i]));
    const settled: ActivityItem[] = [];
    let changed = false;
    for (const id of watching.current) {
      const item = now.get(id);
      if (item && isActive(item)) continue;
      watching.current.delete(id);
      changed = true;
      if (item) settled.push(item);
    }
    for (const item of items) if (isActive(item)) watching.current.add(item.id);
    if (!changed) return;
    // Whatever just ended (or was cancelled) changed what the lists and its own page should show.
    for (const key of [qk.status, qk.profile, qk.fittings, qk.applications]) void qc.invalidateQueries({ queryKey: key });
    for (const item of settled) {
      if (item.subjectId) {
        void qc.invalidateQueries({ queryKey: qk.fitting(item.subjectId) });
        void qc.invalidateQueries({ queryKey: qk.application(item.subjectId) });
      }
    }
    const elsewhere = settled.filter((item) => describe(item).href !== path.current);
    if (!elsewhere.length) return;
    const until = Date.now() + NOTICE_MS;
    setNotices((list) => [...list.filter((n) => !elsewhere.some((e) => e.id === n.item.id)), ...elsewhere.map((item) => ({ item, until }))].slice(-3));
  }, [items, qc]);

  // Each announcement leaves by itself after a while; its entry in the list stays.
  useEffect(() => {
    if (!notices.length) return;
    const next = Math.min(...notices.map((n) => n.until));
    const t = setTimeout(() => setNotices((list) => list.filter((n) => n.until > Date.now())), Math.max(50, next - Date.now() + 20));
    return () => clearTimeout(t);
  }, [notices]);

  const finished = (items ?? []).filter((i) => !isActive(i) && !dismissed.includes(i.id) && (i.finishedAt ?? '') >= since);

  // Opening the page a result lives on is how it gets read.
  const here = finished.filter((i) => describe(i).href === pathname).map((i) => i.id);
  const hereKey = here.join(',');
  useEffect(() => {
    if (!hereKey) return;
    const ids = hereKey.split(',');
    dismiss(ids);
    setNotices((list) => list.filter((n) => !ids.includes(n.item.id)));
  }, [hereKey, dismiss]);

  return { active: (items ?? []).filter(isActive), finished: finished.filter((i) => !here.includes(i.id)), notices: notices.map((n) => n.item), dismiss, closeNotice };
}

function Row({ item, onDismiss }: { item: ActivityItem; onDismiss?: () => void }) {
  const d = describe(item);
  return (
    <li className="activity-item">
      <Link to={d.href} className="activity-link" title={[d.name, d.more].filter(Boolean).join(' · ')}>
        <StateGlyph state={d.glyph} />
        <span className="activity-text">
          <span className="activity-name">{d.name}</span>
          <span className="activity-line">{d.line}</span>
        </span>
      </Link>
      {onDismiss && (
        <button className="activity-x" onClick={onDismiss} aria-label={`Clear “${d.name}: ${d.line}” from the list`}>
          <X className="icon-sm" aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

/** In the sidebar: what is under way, then results not opened yet. Nothing at all when there is nothing to say. */
export function ActivityTray({ feed }: { feed: ActivityFeed }) {
  const { active, finished } = feed;
  if (active.length + finished.length === 0) return null;
  const heading = active.length ? `Working on ${active.length === 1 ? 'one thing' : `${active.length} things`}` : 'Finished';
  return (
    <section className="activity" aria-label="Work in progress and recent results">
      <div className="activity-head">
        <span>{heading}</span>
        {finished.length > 1 && (
          <button className="activity-clear" onClick={() => feed.dismiss(finished.map((i) => i.id))} aria-label="Clear finished work from the list">
            Clear done
          </button>
        )}
      </div>
      <ul className="list-plain">
        {active.map((item) => (
          <Row key={item.id} item={item} />
        ))}
        {finished.map((item) => (
          <Row key={item.id} item={item} onDismiss={() => feed.dismiss([item.id])} />
        ))}
      </ul>
    </section>
  );
}

/** A result that arrived while you were on another page, said once. */
export function ActivityNotices({ feed }: { feed: ActivityFeed }) {
  return (
    <div className="announce" role="status" aria-live="polite">
      {feed.notices.map((item) => {
        const d = describe(item);
        return (
          <div key={item.id} className="announce-item reveal">
            <StateGlyph state={d.glyph} />
            <div className="activity-text">
              <span className="activity-name">{d.line}</span>
              <span className="activity-line">{[d.name, item.subject.detail].filter(Boolean).join(' · ')}</span>
              {d.glyph === 'failed' && item.error && <span className="activity-line">{item.error.message}</span>}
            </div>
            <Link to={d.href} className="btn btn-sm" onClick={() => feed.closeNotice(item.id)}>
              Open
            </Link>
            <button className="activity-x" onClick={() => feed.closeNotice(item.id)} aria-label="Close this message">
              <X className="icon-sm" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
