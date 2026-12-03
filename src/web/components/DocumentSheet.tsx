import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { AnyDocument, CoverLetterDocument, DocEntry, DocSection, ResumeDocument, TemplateId } from '../../shared/documents.ts';
import { displayName } from '../../shared/names.ts';
import { FONT_LINE_RATIO, PAPER_POINTS, TEMPLATE_TOKENS, type TemplateTokens } from '../../shared/templates.ts';

const PX = 96 / 72; // points to CSS pixels

/** Same line height the PDF renderer uses: font metrics plus the template's gap. */
const lh = (t: TemplateTokens, size: number, extraGap = 0): number => FONT_LINE_RATIO[t.family] + (t.space.lineGap + extraGap) / size;

function Header({ t, name, headline, contact }: { t: TemplateTokens; name: string; headline: string | null; contact: string[] }) {
  return (
    <header style={{ textAlign: t.headerAlign, marginBottom: t.space.afterHeader * PX }}>
      <div
        style={{
          fontSize: t.size.name * PX,
          fontWeight: t.nameStyle.weight === 'bold' ? 700 : 600,
          color: t.color.accent,
          letterSpacing: t.nameStyle.tracking * PX,
          lineHeight: 1.15,
          textTransform: t.nameStyle.uppercase ? 'uppercase' : 'none',
          marginBottom: t.space.afterName * PX,
        }}
      >
        {displayName(name)}
      </div>
      {headline && <div style={{ fontSize: t.size.headline * PX, color: t.color.text, marginBottom: 3 }}>{headline}</div>}
      {contact.length > 0 && (
        <div style={{ fontSize: t.size.contact * PX, color: t.color.muted, lineHeight: 1.55 }}>
          {contact.map((c, i) => (
            <span key={i}>
              {i > 0 && ' · '}
              <span style={{ whiteSpace: 'nowrap' }}>{c}</span>
            </span>
          ))}
        </div>
      )}
    </header>
  );
}

function SectionTitle({ t, title }: { t: TemplateTokens; title: string }) {
  return (
    <div
      style={{
        fontSize: t.size.section * PX,
        fontWeight: 600,
        color: t.sectionTitle.accent ? t.color.accent : t.color.text,
        letterSpacing: t.sectionTitle.tracking * PX,
        textTransform: t.sectionTitle.uppercase ? 'uppercase' : 'none',
        marginTop: t.space.sectionBefore * PX,
        paddingBottom: t.sectionTitle.rule ? 3 : 0,
        borderBottom: t.sectionTitle.rule ? `0.8px solid ${t.color.rule}` : 'none',
        marginBottom: t.space.afterSectionTitle * PX,
      }}
    >
      {title}
    </div>
  );
}

function Bullets({ t, items }: { t: TemplateTokens; items: string[] }) {
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {items.map((b, i) => (
        <li key={i} style={{ display: 'grid', gridTemplateColumns: `${(t.bullet.indent + t.bullet.textIndent) * PX}px 1fr`, marginBottom: t.space.bullet * PX }}>
          <span style={{ color: t.color.muted, paddingLeft: t.bullet.indent * PX }}>{t.bullet.glyph}</span>
          <span>{b}</span>
        </li>
      ))}
    </ul>
  );
}

function Entry({ t, e }: { t: TemplateTokens; e: DocEntry }) {
  const sub = [e.subheading, e.location].filter(Boolean).join('  ·  ');
  return (
    <div style={{ marginTop: t.space.entryBefore * PX }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 14, alignItems: 'baseline' }}>
        <span style={{ fontSize: t.size.entry * PX, fontWeight: 600 }}>{e.heading}</span>
        {e.dates && <span style={{ fontSize: t.size.meta * PX, color: t.color.muted, whiteSpace: 'nowrap' }}>{e.dates}</span>}
      </div>
      {sub && (
        <div style={{ fontSize: t.size.meta * PX, marginBottom: t.space.afterEntryHead * PX }}>
          {e.subheading}
          {e.location && <span style={{ color: t.color.muted }}>{e.subheading ? `  ·  ${e.location}` : e.location}</span>}
        </div>
      )}
      {e.bullets.length > 0 && <Bullets t={t} items={e.bullets} />}
    </div>
  );
}

function Section({ t, s }: { t: TemplateTokens; s: DocSection }) {
  return (
    <section>
      <SectionTitle t={t} title={s.title} />
      {s.type === 'paragraph' && <p style={{ margin: 0 }}>{s.text}</p>}
      {s.type === 'groups' &&
        s.groups
          .filter((g) => g.items.length)
          .map((g, i) => (
            <div key={i} style={{ marginBottom: 1.5 * PX }}>
              <span style={{ fontWeight: 600 }}>{g.label}: </span>
              {g.items.join(', ')}
            </div>
          ))}
      {s.type === 'list' && <Bullets t={t} items={s.items} />}
      {s.type === 'entries' && s.entries.map((e) => <Entry key={e.id} t={t} e={e} />)}
    </section>
  );
}

function Resume({ t, doc }: { t: TemplateTokens; doc: ResumeDocument }) {
  return (
    <>
      <Header t={t} name={doc.header.name} headline={doc.header.headline} contact={doc.header.contact} />
      {doc.sections.map((s) => (
        <Section key={s.id} t={t} s={s} />
      ))}
    </>
  );
}

function Letter({ t, doc }: { t: TemplateTokens; doc: CoverLetterDocument }) {
  const gap = t.space.paragraph * PX;
  const size = (t.size.body + 0.5) * PX;
  return (
    <>
      <Header t={t} name={doc.header.name} headline={null} contact={doc.header.contact} />
      <div style={{ fontSize: size, lineHeight: lh(t, t.size.body + 0.5, 1), marginTop: 8 * PX }}>
        <p style={{ marginBottom: gap + 2 }}>{doc.date}</p>
        <div style={{ marginBottom: gap + 2 }}>
          {doc.recipient.map((r, i) => (
            <div key={i}>{r}</div>
          ))}
        </div>
        <p style={{ marginBottom: gap }}>{doc.salutation}</p>
        {doc.paragraphs.map((p, i) => (
          <p key={i} style={{ marginBottom: gap }}>
            {p}
          </p>
        ))}
        <p style={{ marginBottom: gap * 2.4 }}>{doc.closing}</p>
        <p>{displayName(doc.signature)}</p>
      </div>
    </>
  );
}

/**
 * Live HTML rendering of a document from the same template tokens the PDF
 * uses. Page breaks shown here are approximate; the PDF is exact.
 */
export function DocumentSheet({ doc, template, paper }: { doc: AnyDocument; template: TemplateId; paper: 'letter' | 'a4' }) {
  const t = TEMPLATE_TOKENS[template];
  const size = PAPER_POINTS[paper];
  const width = size.width * PX;
  const pageHeight = size.height * PX;
  const frame = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [height, setHeight] = useState(pageHeight);

  useLayoutEffect(() => {
    const f = frame.current;
    const s = sheet.current;
    if (!f || !s) return;
    const update = (): void => {
      setScale(Math.min(1, f.clientWidth / width));
      setHeight(s.offsetHeight);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(f);
    ro.observe(s);
    return () => ro.disconnect();
  }, [width, doc, template, paper]);

  const pages = Math.max(1, Math.ceil((height - 2) / pageHeight));
  const style: CSSProperties = {
    width,
    minHeight: pageHeight,
    padding: `${t.margin.top * PX}px ${t.margin.right * PX}px ${t.margin.bottom * PX}px ${t.margin.left * PX}px`,
    fontFamily: t.family === 'serif' ? "'Doc Serif', Georgia, serif" : "'Doc Sans', Calibri, sans-serif",
    fontSize: t.size.body * PX,
    lineHeight: lh(t, t.size.body),
    color: t.color.text,
  };
  return (
    <div ref={frame} style={{ width: '100%' }}>
      <div className="sheet-scale" style={{ width: width * scale, height: height * scale }}>
        <div ref={sheet} className="sheet" style={{ ...style, transform: `scale(${scale})`, transformOrigin: 'top left' }} aria-label={doc.kind === 'resume' ? 'Resume preview' : 'Cover letter preview'}>
          {doc.kind === 'resume' ? <Resume t={t} doc={doc} /> : <Letter t={t} doc={doc} />}
          {Array.from({ length: pages - 1 }, (_, i) => (
            <div key={i} className="pagebreak" style={{ top: pageHeight * (i + 1) }} aria-hidden="true">
              <span>approx. page {i + 2}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
