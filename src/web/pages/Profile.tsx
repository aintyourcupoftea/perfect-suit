import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Download, Loader2, Pencil, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DatePart } from '../../shared/common.ts';
import type { Confirmation, ConfirmationStatus, Experience, ProfileFacts, Skill } from '../../shared/profile.ts';
import { displayName } from '../../shared/names.ts';
import { EvidenceMark } from '../components/marks.tsx';
import { ConfirmDialog, ErrorNotice, LoadingBlock, Notice, OperationProgress, PageHead } from '../components/ui.tsx';
import { api, type OperationView, type ProfileView } from '../lib/api.ts';
import { fmtDate, fmtDateTime, pluralize } from '../lib/format.ts';
import { qk, useProfile } from '../lib/hooks.ts';
import { ResumeUpload } from './Onboarding.tsx';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function parseDate(text: string): DatePart | null {
  const t = text.trim();
  if (!t) return null;
  const year = /\b(19|20)\d{2}\b/.exec(t)?.[0];
  const m = MONTHS.findIndex((mm) => t.toLowerCase().includes(mm));
  const numeric = /\b(0?[1-9]|1[0-2])[/.-](19|20)\d{2}\b/.exec(t);
  return { text: t, year: year ? Number(year) : null, month: m >= 0 ? m + 1 : numeric ? Number(numeric[1]) : null };
}

const range = (s: DatePart | null, e: DatePart | null, current: boolean): string => [s?.text, current ? 'Present' : e?.text].filter(Boolean).join(' – ');

function useSaveProfile(onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { facts?: ProfileFacts; confirmations?: Confirmation[]; note?: string }) => api<ProfileView>('PATCH', '/api/profile', body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.profile });
      void qc.invalidateQueries({ queryKey: qk.status });
      void qc.invalidateQueries({ queryKey: qk.fittings });
      onDone?.();
    },
  });
}

function SectionHead({ title, note, editing, onEdit, onCancel, onSave, saving }: { title: string; note?: string; editing?: boolean; onEdit?: () => void; onCancel?: () => void; onSave?: () => void; saving?: boolean }) {
  return (
    <div className="section-head">
      <div>
        <h2>{title}</h2>
        {note && <p style={{ marginTop: 4 }}>{note}</p>}
      </div>
      {onEdit && (
        <div className="row">
          {!editing ? (
            <button className="btn btn-sm" onClick={onEdit}>
              <Pencil className="icon-sm" /> Edit
            </button>
          ) : (
            <>
              <button className="btn btn-sm btn-quiet" onClick={onCancel} disabled={saving}>
                Cancel
              </button>
              <button className="btn btn-sm btn-primary" onClick={onSave} disabled={saving}>
                {saving ? <Loader2 className="icon-sm spin" /> : <Check className="icon-sm" />} Save
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ExperienceSection({ facts }: { facts: ProfileFacts }) {
  const [draft, setDraft] = useState<Experience[] | null>(null);
  const save = useSaveProfile(() => setDraft(null));
  const roles = draft ?? facts.experience;
  const update = (i: number, patch: Partial<Experience>): void => setDraft(roles.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  return (
    <section className="section" aria-label="Experience">
      <SectionHead
        title="Experience"
        note="Employers, titles and dates are copied into your documents exactly as written here."
        editing={draft !== null}
        onEdit={() => setDraft(structuredClone(facts.experience))}
        onCancel={() => setDraft(null)}
        onSave={() => save.mutate({ facts: { ...facts, experience: roles }, note: 'Edited experience' })}
        saving={save.isPending}
      />
      {save.error && <ErrorNotice error={save.error} />}
      <div className="stack-lg">
        {roles.map((e, i) =>
          draft ? (
            <div key={e.id} className="stack-sm" style={{ borderTop: '1px solid var(--rule)', paddingTop: 'var(--s-4)' }}>
              <div className="grid" style={{ rowGap: 'var(--s-3)' }}>
                <div className="c-6 field">
                  <label htmlFor={`t-${e.id}`}>Title</label>
                  <input id={`t-${e.id}`} className="input" value={e.title} onChange={(ev) => update(i, { title: ev.target.value })} />
                </div>
                <div className="c-6 field">
                  <label htmlFor={`m-${e.id}`}>Employer</label>
                  <input id={`m-${e.id}`} className="input" value={e.employer} onChange={(ev) => update(i, { employer: ev.target.value })} />
                </div>
                <div className="c-4 field">
                  <label htmlFor={`s-${e.id}`}>Start</label>
                  <input id={`s-${e.id}`} className="input" value={e.start?.text ?? ''} placeholder="Mar 2021" onChange={(ev) => update(i, { start: parseDate(ev.target.value) })} />
                </div>
                <div className="c-4 field">
                  <label htmlFor={`e-${e.id}`}>End</label>
                  <input id={`e-${e.id}`} className="input" value={e.isCurrent ? '' : e.end?.text ?? ''} disabled={e.isCurrent} placeholder={e.isCurrent ? 'Present' : 'Feb 2023'} onChange={(ev) => update(i, { end: parseDate(ev.target.value) })} />
                </div>
                <div className="c-4 field">
                  <label htmlFor={`l-${e.id}`}>Location</label>
                  <input id={`l-${e.id}`} className="input" value={e.location ?? ''} onChange={(ev) => update(i, { location: ev.target.value || null })} />
                </div>
              </div>
              <label className="check small">
                <input type="checkbox" checked={e.isCurrent} onChange={(ev) => update(i, { isCurrent: ev.target.checked, end: ev.target.checked ? null : e.end })} /> I currently work here
              </label>
              <div className="label">Highlights</div>
              {e.highlights.map((h, j) => (
                <div key={h.id} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6 }}>
                  <textarea
                    className="textarea"
                    aria-label={`Highlight ${j + 1}`}
                    style={{ minHeight: 0, fieldSizing: 'content' } as React.CSSProperties}
                    value={h.text}
                    onChange={(ev) => update(i, { highlights: e.highlights.map((x, k) => (k === j ? { ...x, text: ev.target.value } : x)) })}
                  />
                  <button className="btn btn-quiet btn-sm" aria-label={`Remove highlight ${j + 1}`} onClick={() => update(i, { highlights: e.highlights.filter((_, k) => k !== j) })}>
                    <X className="icon-sm" />
                  </button>
                </div>
              ))}
              <div className="row">
                <button className="btn btn-quiet btn-sm" onClick={() => update(i, { highlights: [...e.highlights, { id: `${e.id}.${e.highlights.length + 1}`, text: '', skills: [], metrics: [] }] })}>
                  <Plus className="icon-sm" /> Add highlight
                </button>
                <span className="spacer" />
                <button className="btn btn-quiet btn-sm" onClick={() => setDraft(roles.filter((_, k) => k !== i))}>
                  <Trash2 className="icon-sm" /> Remove role
                </button>
              </div>
            </div>
          ) : (
            <article key={e.id} className="grid" style={{ rowGap: 'var(--s-2)', borderTop: '1px solid var(--rule)', paddingTop: 'var(--s-4)' }}>
              <div className="c-4">
                <div style={{ fontWeight: 650 }}>{e.title}</div>
                <div className="muted small">{e.employer}</div>
                <div className="faint xs" style={{ marginTop: 4 }}>
                  {range(e.start, e.end, e.isCurrent)}
                  {e.location ? ` · ${e.location}` : ''}
                </div>
              </div>
              <div className="c-8">
                {e.description && <p className="small muted" style={{ marginBottom: 8 }}>{e.description}</p>}
                <ul className="bullets small">
                  {e.highlights.map((h) => (
                    <li key={h.id}>{h.text}</li>
                  ))}
                </ul>
              </div>
            </article>
          ),
        )}
        {draft && (
          <button
            className="btn btn-sm"
            style={{ justifySelf: 'start' }}
            onClick={() =>
              setDraft([
                ...roles,
                { id: `E${roles.length + 1}`, employer: '', title: '', location: null, employmentType: null, start: null, end: null, isCurrent: false, description: null, highlights: [] },
              ])
            }
          >
            <Plus className="icon-sm" /> Add a role
          </button>
        )}
      </div>
    </section>
  );
}

function ContactSection({ facts }: { facts: ProfileFacts }) {
  const [draft, setDraft] = useState<ProfileFacts | null>(null);
  const save = useSaveProfile(() => setDraft(null));
  const f = draft ?? facts;
  const c = f.contact;
  const set = (patch: Partial<ProfileFacts['contact']>): void => setDraft({ ...f, contact: { ...c, ...patch } });
  return (
    <section className="section" aria-label="Contact and summary">
      <SectionHead title="Contact & summary" editing={draft !== null} onEdit={() => setDraft(structuredClone(facts))} onCancel={() => setDraft(null)} onSave={() => draft && save.mutate({ facts: draft, note: 'Edited contact and summary' })} saving={save.isPending} />
      {save.error && <ErrorNotice error={save.error} />}
      {draft ? (
        <div className="grid" style={{ rowGap: 'var(--s-3)' }}>
          {(
            [
              ['fullName', 'Full name'],
              ['headline', 'Headline'],
              ['email', 'Email'],
              ['phone', 'Phone'],
              ['location', 'Location'],
            ] as const
          ).map(([key, label]) => (
            <div key={key} className="c-6 field">
              <label htmlFor={`c-${key}`}>{label}</label>
              <input id={`c-${key}`} className="input" value={c[key] ?? ''} onChange={(e) => set({ [key]: e.target.value || null })} />
            </div>
          ))}
          <div className="c-6 field">
            <label htmlFor="c-links">Links (one per line)</label>
            <textarea
              id="c-links"
              className="textarea"
              rows={3}
              value={c.links.map((l) => l.url).join('\n')}
              onChange={(e) => set({ links: e.target.value.split('\n').map((u) => u.trim()).filter(Boolean).map((u) => ({ label: u.includes('linkedin') ? 'LinkedIn' : u.includes('github') ? 'GitHub' : 'Website', url: u })) })}
            />
          </div>
          <div className="c-12 field">
            <label htmlFor="c-summary">Summary</label>
            <textarea id="c-summary" className="textarea" rows={4} value={f.summary ?? ''} onChange={(e) => setDraft({ ...f, summary: e.target.value || null })} />
          </div>
        </div>
      ) : (
        <div className="grid">
          <dl className="kv c-5">
            <dt>Email</dt>
            <dd>{c.email ?? '—'}</dd>
            <dt>Phone</dt>
            <dd>{c.phone ?? '—'}</dd>
            <dt>Location</dt>
            <dd>{c.location ?? '—'}</dd>
            <dt>Links</dt>
            <dd>{c.links.length ? c.links.map((l) => l.url).join(', ') : '—'}</dd>
          </dl>
          <p className="c-7 muted measure">{f.summary ?? 'Your resume has no summary paragraph. That’s fine — tailored documents write one for each role.'}</p>
        </div>
      )}
    </section>
  );
}

const LEVEL_TITLE: Record<Skill['evidenceLevel'], string> = {
  demonstrated: 'Shown in your work',
  mentioned: 'Listed, not yet shown',
  inferred: 'Implied by your work',
};

function SkillsSection({ view }: { view: ProfileView }) {
  const facts = view.facts!;
  const [conf, setConf] = useState<Confirmation[] | null>(null);
  const [newSkill, setNewSkill] = useState('');
  const save = useSaveProfile(() => setConf(null));
  const list = conf ?? view.confirmations;
  const groups = (['demonstrated', 'mentioned', 'inferred'] as const).map((level) => ({ level, skills: facts.skills.filter((s) => s.evidenceLevel === level) }));
  const setStatus = (i: number, status: ConfirmationStatus): void => setConf(list.map((c, k) => (k === i ? { ...c, status } : c)));
  return (
    <section className="section" aria-label="Skills">
      <SectionHead
        title="Skills and evidence"
        note="Never treated as missing just because they’re not here: unknowns are asked about, not assumed."
      />
      <div className="grid">
        {groups.map(({ level, skills }) => (
          <div key={level} className="c-4 stack-sm">
            <div className="row" style={{ gap: 8 }}>
              <EvidenceMark status={level === 'demonstrated' ? 'demonstrated' : level === 'mentioned' ? 'partial' : 'inferred'} share={10} />
              <h3 style={{ fontSize: 'var(--t-md)' }}>
                {LEVEL_TITLE[level]} <span className="faint tnum">{skills.length}</span>
              </h3>
            </div>
            <p className="small muted" style={{ lineHeight: 1.8 }}>
              {skills.length ? skills.map((s) => s.name).join(' · ') : '—'}
            </p>
          </div>
        ))}
      </div>
      <div className="stack" style={{ marginTop: 'var(--s-6)' }}>
        <div className="row-between">
          <h3 style={{ fontSize: 'var(--t-lg)' }}>Your own answers</h3>
          {conf === null ? (
            <button className="btn btn-sm" onClick={() => setConf(structuredClone(view.confirmations))}>
              <Pencil className="icon-sm" /> Edit
            </button>
          ) : (
            <div className="row">
              <button className="btn btn-sm btn-quiet" onClick={() => setConf(null)}>
                Cancel
              </button>
              <button className="btn btn-sm btn-primary" onClick={() => save.mutate({ confirmations: list, note: 'Edited answers' })} disabled={save.isPending}>
                Save
              </button>
            </div>
          )}
        </div>
        <p className="small muted">Things you told Perfect Suit directly. They count as evidence (or as confirmed gaps) in every measurement, and documents can cite your details.</p>
        {save.error && <ErrorNotice error={save.error} />}
        {list.length === 0 && conf === null ? (
          <p className="faint small">None yet — answers to clarifying questions land here.</p>
        ) : (
          <table className="ledger">
            <tbody>
              {list.map((c, i) => (
                <tr key={c.id || i}>
                  <td style={{ width: 30 }}>
                    <EvidenceMark status={c.status === 'confirmed' ? 'user_confirmed' : c.status === 'limited' ? 'user_limited' : 'user_denied'} mine share={8} />
                  </td>
                  <td>
                    <div className="req-text">{c.label}</div>
                    {conf ? (
                      <textarea
                        className="textarea"
                        aria-label={`Details for ${c.label}`}
                        style={{ minHeight: 0, marginTop: 6, fieldSizing: 'content' } as React.CSSProperties}
                        value={c.details ?? ''}
                        onChange={(e) => setConf(list.map((x, k) => (k === i ? { ...x, details: e.target.value || null } : x)))}
                      />
                    ) : (
                      c.details && <div className="req-meta" style={{ fontSize: 'var(--t-sm)' }}>{c.details}</div>
                    )}
                  </td>
                  <td style={{ width: 240 }}>
                    {conf ? (
                      <div className="row" style={{ flexWrap: 'nowrap' }}>
                        <div className="seg" role="group" aria-label={`Answer for ${c.label}`}>
                          {(['confirmed', 'limited', 'denied'] as const).map((s) => (
                            <button key={s} aria-pressed={c.status === s} onClick={() => setStatus(i, s)}>
                              {s === 'confirmed' ? 'Yes' : s === 'limited' ? 'Some' : 'No'}
                            </button>
                          ))}
                        </div>
                        <button className="btn btn-quiet btn-sm" aria-label={`Remove ${c.label}`} onClick={() => setConf(list.filter((_, k) => k !== i))}>
                          <X className="icon-sm" />
                        </button>
                      </div>
                    ) : (
                      <span className="small">{c.status === 'confirmed' ? 'Yes' : c.status === 'limited' ? 'Some experience' : 'No'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {conf !== null && (
          <div className="row">
            <input className="input" style={{ maxWidth: 320 }} placeholder="Add a skill you have, e.g. Terraform" value={newSkill} onChange={(e) => setNewSkill(e.target.value)} aria-label="New skill" />
            <button
              className="btn btn-sm"
              disabled={newSkill.trim().length < 2}
              onClick={() => {
                setConf([...list, { id: '', conceptKey: newSkill.trim().toLowerCase().replace(/[^a-z0-9+#.]+/g, '-'), label: newSkill.trim(), status: 'confirmed', years: null, details: null, source: 'profile', createdAt: new Date().toISOString() }]);
                setNewSkill('');
              }}
            >
              <Plus className="icon-sm" /> Add
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function SimpleList({ title, items }: { title: string; items: Array<{ key: string; main: string; sub?: string | null; meta?: string | null; bullets?: string[] }> }) {
  if (!items.length) return null;
  return (
    <section className="section" aria-label={title}>
      <SectionHead title={title} />
      <div className="stack">
        {items.map((it) => (
          <article key={it.key} className="grid" style={{ rowGap: 'var(--s-2)', borderTop: '1px solid var(--rule)', paddingTop: 'var(--s-4)' }}>
            <div className="c-4">
              <div style={{ fontWeight: 650 }}>{it.main}</div>
              {it.sub && <div className="muted small">{it.sub}</div>}
              {it.meta && <div className="faint xs">{it.meta}</div>}
            </div>
            <div className="c-8">
              {it.bullets && it.bullets.length > 0 && (
                <ul className="bullets small">
                  {it.bullets.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function Insights({ view }: { view: ProfileView }) {
  const ins = view.insights;
  if (!ins) return null;
  return (
    <>
      <section className="section" aria-label="Strengths and growth areas">
        <div className="grid">
          <div className="c-6 stack">
            <h2 style={{ fontSize: 'var(--t-xl)' }}>What sets you apart</h2>
            {ins.strengths.map((s) => (
              <div key={s.title}>
                <div style={{ fontWeight: 650 }}>{s.title}</div>
                <p className="small muted">{s.detail}</p>
              </div>
            ))}
          </div>
          <div className="c-6 stack">
            <h2 style={{ fontSize: 'var(--t-xl)' }}>Where to grow next</h2>
            {ins.improvementAreas.map((s) => (
              <div key={s.title}>
                <div style={{ fontWeight: 650 }}>{s.title}</div>
                <p className="small muted">{s.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
      {ins.ambiguities.length > 0 && (
        <section className="section" aria-label="Open questions">
          <SectionHead title="Questions that would sharpen your profile" note="Answering these (by editing the sections above) makes every measurement more confident." />
          <ul className="list-plain stack">
            {ins.ambiguities.map((a) => (
              <li key={a.topic} className="grid" style={{ rowGap: 4 }}>
                <div className="c-4" style={{ fontWeight: 650 }}>
                  {a.topic}
                </div>
                <div className="c-8">
                  <div>{a.question}</div>
                  <div className="small muted">{a.detail}</div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="section" aria-label="Resume review">
        <SectionHead title="Your resume as a document" note={ins.resumeQuality.summary} />
        {ins.resumeQuality.issues.length ? (
          <table className="ledger">
            <thead>
              <tr>
                <th>Issue</th>
                <th className="hide-sm">Suggestion</th>
                <th className="r">Priority</th>
              </tr>
            </thead>
            <tbody>
              {ins.resumeQuality.issues.map((i, k) => (
                <tr key={k}>
                  <td>
                    <div className="req-text" style={{ fontSize: 'var(--t-sm)' }}>{i.issue}</div>
                    <div className="req-meta">{i.area}</div>
                  </td>
                  <td className="hide-sm muted">{i.suggestion}</td>
                  <td className="r small" style={{ color: i.severity === 'high' ? 'var(--warn)' : 'var(--ink-2)' }}>
                    {i.severity}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No document issues found.</p>
        )}
      </section>
      {ins.transferableSkills.length > 0 && (
        <section className="section" aria-label="Transferable skills">
          <SectionHead title="Transferable strengths" />
          <div className="grid">
            {ins.transferableSkills.map((t) => (
              <div key={t.name} className="c-4">
                <div style={{ fontWeight: 650 }}>{t.name}</div>
                <p className="small muted">{t.rationale}</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function Versions({
  view,
  versions,
  uploading,
  setUploading,
}: {
  view: ProfileView;
  versions: Array<ProfileView['version']>;
  uploading: boolean;
  setUploading: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const uploader = useRef<HTMLDivElement>(null);
  // Opened from the button at the top of the page, which is far above this section.
  useEffect(() => {
    if (uploading) uploader.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [uploading]);
  const [toDelete, setToDelete] = useState<string | null>(null);
  const refresh = (): void => void qc.invalidateQueries();
  const activate = useMutation({ mutationFn: (id: string) => api('POST', `/api/profile/versions/${id}/activate`), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/api/profile/versions/${id}`),
    onSuccess: () => {
      setToDelete(null);
      refresh();
    },
  });
  return (
    <section className="section" aria-label="Resume versions">
      <SectionHead title="Resume versions" note="Each upload is a version. Suits keep the exact version and revision they were made from." />
      {(activate.error || remove.error) && <ErrorNotice error={activate.error ?? remove.error} />}
      <table className="ledger">
        <thead>
          <tr>
            <th>Version</th>
            <th>Source</th>
            <th className="hide-sm">Uploaded</th>
            <th>Status</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {versions.map((v) => (
            <tr key={v.id}>
              <td className="tnum" style={{ fontWeight: 650 }}>
                v{v.versionNo} {v.isActive && <span className="tag tag-chalk" style={{ marginLeft: 6 }}>in use</span>}
              </td>
              <td className="small">
                {v.sourceName}
                <div className="req-meta">
                  {v.parse.words.toLocaleString()} words · {v.parse.kind.toUpperCase()}
                  {v.parse.warnings.length ? ` · ${pluralize(v.parse.warnings.length, 'note')}` : ''}
                </div>
              </td>
              <td className="hide-sm faint">{fmtDate(v.createdAt)}</td>
              <td className="small">{v.status === 'ready' ? 'Analysed' : v.status === 'analyzing' ? 'Analysing…' : v.status === 'failed' ? 'Failed' : 'Not analysed'}</td>
              <td className="r nowrap">
                {!v.isActive && v.status === 'ready' && (
                  <button className="btn btn-quiet btn-sm" onClick={() => activate.mutate(v.id)}>
                    Use this
                  </button>
                )}
                {v.hasFile && (
                  <a className="btn btn-quiet btn-sm" href={`/api/profile/versions/${v.id}/file`} download aria-label={`Download original file for version ${v.versionNo}`}>
                    <Download className="icon-sm" />
                  </a>
                )}
                {!(v.isActive && view.operation) && (
                  <button className="btn btn-quiet btn-sm" onClick={() => setToDelete(v.id)} aria-label={`Delete version ${v.versionNo}`}>
                    <Trash2 className="icon-sm" />
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div ref={uploader} style={{ marginTop: 'var(--s-5)', scrollMarginTop: 'var(--s-7)' }}>
        {!uploading ? (
          <button className="btn" onClick={() => setUploading(true)}>
            <Upload className="icon-sm" /> Upload a new version
          </button>
        ) : (
          <div className="stack" style={{ maxWidth: 640 }}>
            <div className="row-between" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
              <p className="small muted" style={{ flex: 1 }}>A changed resume becomes a new version and is analysed once. Your own answers carry over; an identical file is recognised and not re-analysed.</p>
              <button className="btn btn-quiet btn-sm" onClick={() => setUploading(false)}>
                Cancel
              </button>
            </div>
            <ResumeUpload
              compact
              onStarted={() => {
                setUploading(false);
                refresh();
              }}
            />
          </div>
        )}
      </div>
      <ConfirmDialog open={toDelete !== null} title="Delete this resume version?" confirmLabel="Delete version" busy={remove.isPending} onClose={() => setToDelete(null)} onConfirm={() => toDelete && remove.mutate(toDelete)}>
        <p>The uploaded file and the profile built from it are removed. Suits made from it keep their own copy of the profile they used.</p>
      </ConfirmDialog>
    </section>
  );
}

export function Profile() {
  const qc = useQueryClient();
  const q = useProfile();
  const [uploading, setUploading] = useState(false);
  const reanalyze = useMutation({
    mutationFn: (versionId: string) => api<{ operation: OperationView }>('POST', `/api/profile/versions/${versionId}/analyze`, { force: true }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.profile }),
  });
  const view = q.data?.profile;
  if (q.isError) return <div className="page"><ErrorNotice error={q.error} /></div>;
  if (!q.data) return <div className="page"><LoadingBlock lines={6} /></div>;
  if (!view) {
    return (
      <div className="page">
        <PageHead title="My professional profile" lead="Upload your master resume to begin." />
        <ResumeUpload onStarted={() => void qc.invalidateQueries()} />
      </div>
    );
  }
  const facts = view.facts;
  const ver = view.verification;
  const notes = ver ? [...ver.unverified, ...ver.dateIssues] : [];
  return (
    <div className="page">
      <PageHead
        title={facts?.contact.fullName ? displayName(facts.contact.fullName) : 'My professional profile'}
        lead={facts ? facts.contact.headline ?? view.computed?.currentRole?.title : 'Your resume is being read.'}
        actions={
          <>
            {facts && (
              <button className="btn btn-sm btn-quiet" onClick={() => reanalyze.mutate(view.version.id)} disabled={Boolean(view.operation) || reanalyze.isPending} title="Run a fresh analysis of this resume version">
                <RefreshCw className="icon-sm" /> Re-analyse
              </button>
            )}
            <button className="btn btn-sm" onClick={() => setUploading(true)} title="Upload your latest resume as a new version of this profile">
              <Upload className="icon-sm" /> Upload new resume
            </button>
          </>
        }
      />
      {reanalyze.error && <ErrorNotice error={reanalyze.error} />}
      {view.operation && <OperationProgress op={view.operation} title="Taking your measurements" note="Reading every role, project and skill, then checking each detail against your file." onCancelled={() => void q.refetch()} />}
      {!view.operation && view.version.status === 'failed' && (
        <Notice
          tone="error"
          title={view.version.error?.message ?? 'The analysis of this resume did not finish.'}
          actions={
            <button className="btn btn-sm btn-primary" onClick={() => reanalyze.mutate(view.version.id)}>
              Try again
            </button>
          }
        >
          {view.version.error?.action}
        </Notice>
      )}
      {facts && (
        <>
          <div className="grid" style={{ alignItems: 'start' }}>
            <div className="c-8 stack">
              <p className="lead" style={{ color: 'var(--ink)', maxWidth: '62ch' }}>
                {view.insights?.overview}
              </p>
              {view.version.parse.warnings.map((w) => (
                <Notice key={w} title={w} />
              ))}
              {notes.length > 0 && (
                <Notice tone="warn" title={`${pluralize(notes.length, 'detail')} could not be matched to your file — please check ${notes.length === 1 ? 'it' : 'them'}.`}>
                  <ul className="bullets">
                    {notes.slice(0, 6).map((n, i) => (
                      <li key={i}>{n.message}</li>
                    ))}
                  </ul>
                </Notice>
              )}
            </div>
            <div className="c-4 facts" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <div className="fact">
                <div className="fact-value">{view.computed?.totalYearsExperience ?? '—'}</div>
                <div className="fact-label">years, from your dates</div>
              </div>
              <div className="fact">
                <div className="fact-value">{facts.experience.length}</div>
                <div className="fact-label">roles</div>
              </div>
              <div className="fact">
                <div className="fact-value">{view.computed?.skillCounts.demonstrated ?? 0}</div>
                <div className="fact-label">skills shown in work</div>
              </div>
              <div className="fact">
                <div className="fact-value">{Math.round((ver?.verifiedRatio ?? 1) * 100)}%</div>
                <div className="fact-label">matched to your file</div>
              </div>
            </div>
          </div>
          <p className="xs faint" style={{ marginTop: 'var(--s-4)' }}>
            Version {view.version.versionNo}, revision {view.revision?.revisionNo} · {view.revision?.note ?? (view.revision?.kind === 'analysis' ? 'from analysis' : '')} · {fmtDateTime(view.revision?.createdAt)}
          </p>
          <ContactSection facts={facts} />
          <ExperienceSection facts={facts} />
          <SimpleList
            title="Projects"
            items={facts.projects.map((p) => ({ key: p.id, main: p.name, sub: [p.context, p.role].filter(Boolean).join(' · '), meta: p.technologies.join(', '), bullets: p.contributions.map((c) => c.text) }))}
          />
          <SimpleList
            title="Education"
            items={facts.education.map((d) => ({ key: d.id, main: [d.qualification, d.field].filter(Boolean).join(' '), sub: d.institution, meta: range(d.start, d.end, false), bullets: d.details }))}
          />
          <SimpleList title="Certifications" items={facts.certifications.map((c) => ({ key: c.id, main: c.name, sub: c.issuer, meta: c.date?.text ?? null }))} />
          <SkillsSection view={view} />
          <Insights view={view} />
        </>
      )}
      <Versions view={view} versions={q.data.versions} uploading={uploading} setUploading={setUploading} />
    </div>
  );
}
