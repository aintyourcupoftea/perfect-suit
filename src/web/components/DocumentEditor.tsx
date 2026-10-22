import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useId } from 'react';
import type { AnyDocument, CoverLetterDocument, DocEntry, DocSection, ResumeDocument } from '../../shared/documents.ts';

type Update<T> = (next: T) => void;

function AutoText({ value, onChange, label, rows = 2 }: { value: string; onChange: (v: string) => void; label: string; rows?: number }) {
  return (
    <textarea
      className="textarea"
      aria-label={label}
      value={value}
      rows={rows}
      style={{ minHeight: 0, fieldSizing: 'content' } as React.CSSProperties}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function TextInput({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="input" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function move<T>(list: T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

function LineList({ items, onChange, label, addLabel }: { items: string[]; onChange: Update<string[]>; label: string; addLabel: string }) {
  return (
    <div className="stack-sm">
      {items.map((b, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6, alignItems: 'start' }}>
          <AutoText label={`${label} ${i + 1}`} value={b} onChange={(v) => onChange(items.map((x, k) => (k === i ? v : x)))} />
          <div className="row" style={{ gap: 0 }}>
            <button className="btn btn-quiet btn-sm" aria-label={`Move ${label.toLowerCase()} ${i + 1} up`} onClick={() => onChange(move(items, i, -1))} disabled={i === 0}>
              <ArrowUp className="icon-sm" />
            </button>
            <button className="btn btn-quiet btn-sm" aria-label={`Move ${label.toLowerCase()} ${i + 1} down`} onClick={() => onChange(move(items, i, 1))} disabled={i === items.length - 1}>
              <ArrowDown className="icon-sm" />
            </button>
            <button className="btn btn-quiet btn-sm" aria-label={`Remove ${label.toLowerCase()} ${i + 1}`} onClick={() => onChange(items.filter((_, k) => k !== i))}>
              <X className="icon-sm" />
            </button>
          </div>
        </div>
      ))}
      <button className="btn btn-quiet btn-sm" onClick={() => onChange([...items, ''])}>
        <Plus className="icon-sm" /> {addLabel}
      </button>
    </div>
  );
}

function EntryEditor({ entry, onChange }: { entry: DocEntry; onChange: Update<DocEntry> }) {
  return (
    <div className="stack-sm" style={{ paddingLeft: 'var(--s-4)', borderLeft: '1px solid var(--rule-strong)' }}>
      <div className="grid" style={{ rowGap: 'var(--s-3)' }}>
        <div className="c-6">
          <TextInput label="Title" value={entry.heading} onChange={(v) => onChange({ ...entry, heading: v })} />
        </div>
        <div className="c-6">
          <TextInput label="Dates" value={entry.dates ?? ''} onChange={(v) => onChange({ ...entry, dates: v || null })} />
        </div>
        <div className="c-6">
          <TextInput label="Organisation" value={entry.subheading ?? ''} onChange={(v) => onChange({ ...entry, subheading: v || null })} />
        </div>
        <div className="c-6">
          <TextInput label="Location" value={entry.location ?? ''} onChange={(v) => onChange({ ...entry, location: v || null })} />
        </div>
      </div>
      <div className="label" style={{ marginTop: 'var(--s-3)' }}>Bullets</div>
      <LineList items={entry.bullets} onChange={(b) => onChange({ ...entry, bullets: b })} label="Bullet" addLabel="Add bullet" />
    </div>
  );
}

function SectionEditor({ section, onChange }: { section: DocSection; onChange: Update<DocSection> }) {
  switch (section.type) {
    case 'paragraph':
      return <AutoText label={section.title} value={section.text} rows={4} onChange={(v) => onChange({ ...section, text: v })} />;
    case 'list':
      return <LineList items={section.items} onChange={(items) => onChange({ ...section, items })} label="Item" addLabel="Add item" />;
    case 'groups':
      return (
        <div className="stack-sm">
          {section.groups.map((g, i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 0.4fr) 1fr auto', gap: 8 }}>
              <input className="input" aria-label={`Group ${i + 1} label`} value={g.label} onChange={(e) => onChange({ ...section, groups: section.groups.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)) })} />
              <input
                className="input"
                aria-label={`Group ${i + 1} skills, comma separated`}
                value={g.items.join(', ')}
                onChange={(e) => onChange({ ...section, groups: section.groups.map((x, k) => (k === i ? { ...x, items: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) } : x)) })}
              />
              <button className="btn btn-quiet btn-sm" aria-label={`Remove group ${i + 1}`} onClick={() => onChange({ ...section, groups: section.groups.filter((_, k) => k !== i) })}>
                <X className="icon-sm" />
              </button>
            </div>
          ))}
          <button className="btn btn-quiet btn-sm" onClick={() => onChange({ ...section, groups: [...section.groups, { label: 'Skills', items: [] }] })}>
            <Plus className="icon-sm" /> Add group
          </button>
        </div>
      );
    case 'entries':
      return (
        <div className="stack">
          {section.entries.map((e, i) => (
            <EntryEditor key={e.id} entry={e} onChange={(next) => onChange({ ...section, entries: section.entries.map((x, k) => (k === i ? next : x)) })} />
          ))}
        </div>
      );
  }
}

function ResumeEditor({ doc, onChange }: { doc: ResumeDocument; onChange: Update<ResumeDocument> }) {
  return (
    <div className="stack-lg">
      <section className="stack-sm">
        <h3>Header</h3>
        <TextInput label="Name" value={doc.header.name} onChange={(v) => onChange({ ...doc, header: { ...doc.header, name: v } })} />
        <TextInput label="Headline" value={doc.header.headline ?? ''} onChange={(v) => onChange({ ...doc, header: { ...doc.header, headline: v || null } })} />
        <div className="label">Contact details</div>
        <LineList items={doc.header.contact} onChange={(c) => onChange({ ...doc, header: { ...doc.header, contact: c } })} label="Contact line" addLabel="Add contact line" />
      </section>
      {doc.sections.map((s, i) => (
        <section key={s.id} className="stack-sm">
          <div className="row-between">
            <input
              className="input"
              style={{ maxWidth: 320, fontWeight: 650 }}
              aria-label="Section title"
              value={s.title}
              onChange={(e) => onChange({ ...doc, sections: doc.sections.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)) })}
            />
            <div className="row" style={{ gap: 0 }}>
              <button className="btn btn-quiet btn-sm" aria-label={`Move ${s.title} up`} disabled={i === 0} onClick={() => onChange({ ...doc, sections: move(doc.sections, i, -1) })}>
                <ArrowUp className="icon-sm" />
              </button>
              <button className="btn btn-quiet btn-sm" aria-label={`Move ${s.title} down`} disabled={i === doc.sections.length - 1} onClick={() => onChange({ ...doc, sections: move(doc.sections, i, 1) })}>
                <ArrowDown className="icon-sm" />
              </button>
            </div>
          </div>
          <SectionEditor section={s} onChange={(next) => onChange({ ...doc, sections: doc.sections.map((x, k) => (k === i ? next : x)) })} />
        </section>
      ))}
    </div>
  );
}

function LetterEditor({ doc, onChange }: { doc: CoverLetterDocument; onChange: Update<CoverLetterDocument> }) {
  return (
    <div className="stack">
      <TextInput label="Date" value={doc.date} onChange={(v) => onChange({ ...doc, date: v })} />
      <div className="label">Recipient</div>
      <LineList items={doc.recipient} onChange={(r) => onChange({ ...doc, recipient: r })} label="Recipient line" addLabel="Add line" />
      <TextInput label="Greeting" value={doc.salutation} onChange={(v) => onChange({ ...doc, salutation: v })} />
      <div className="label">Paragraphs</div>
      <LineList items={doc.paragraphs} onChange={(p) => onChange({ ...doc, paragraphs: p })} label="Paragraph" addLabel="Add paragraph" />
      <TextInput label="Closing" value={doc.closing} onChange={(v) => onChange({ ...doc, closing: v })} />
      <TextInput label="Signature" value={doc.signature} onChange={(v) => onChange({ ...doc, signature: v })} />
    </div>
  );
}

export function DocumentEditor({ doc, onChange }: { doc: AnyDocument; onChange: Update<AnyDocument> }) {
  return doc.kind === 'resume' ? <ResumeEditor doc={doc} onChange={onChange} /> : <LetterEditor doc={doc} onChange={onChange} />;
}
