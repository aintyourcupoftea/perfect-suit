import { randomUUID } from 'node:crypto';
import {
  CoverLetterDocumentSchema,
  ResumeDocumentSchema,
  type AnyDocument,
  type DocumentKind,
  type TemplateId,
} from '../../shared/documents.ts';
import type { GapResult } from '../../shared/gap.ts';
import type { JobDetails, NormalizedRequirement, Recommendation } from '../../shared/job.ts';
import type { Confirmation, ProfileComputed, ProfileFacts } from '../../shared/profile.ts';
import type { ScreeningReport } from '../../shared/screening.ts';
import type { ValidationReport } from '../../shared/tailoring.ts';
import { withoutEmDashes } from '../documents/dashes.ts';
import { downloadName, renderText } from '../documents/format.ts';
import { renderDocx } from '../documents/render-docx.ts';
import { renderPdf } from '../documents/render-pdf.ts';
import { getTemplate, type PaperSize } from '../documents/templates.ts';
import { pageBudget } from '../tailoring/fit.ts';
import { AppError, notFound } from '../errors.ts';
import type { OperationView } from '../services/operations.ts';
import type { SettingsService } from '../services/settings.ts';
import type { SavedFolder } from './suit-folders.ts';
import { fromJson, toJson, type Database } from '../storage/db.ts';
import { readStoredFile, removeStoredFile } from '../storage/files.ts';

export interface DocumentRevision {
  revisionNo: number;
  origin: 'generated' | 'edited';
  createdAt: string;
  content: AnyDocument;
}

export interface ApplicationSummary {
  id: string;
  company: string | null;
  title: string | null;
  jobUrl: string | null;
  createdAt: string;
  score: number;
  band: GapResult['band'];
  threshold: number;
  profileVersionNo: number | null;
  edited: boolean;
  /** The documents the suit holds: both, or the one it was made as. */
  kinds: DocumentKind[];
  /** Saved to a suit folder on disk (added by the list route). */
  inFolder?: boolean;
}

export interface ApplicationView extends ApplicationSummary {
  fittingId: string | null;
  job: { details: JobDetails; requirements: NormalizedRequirement[]; jobText: string };
  profile: { versionId: string | null; versionNo: number | null; revisionId: string | null; revisionNo: number | null; facts: ProfileFacts; confirmations: Confirmation[]; computed: ProfileComputed };
  gap: GapResult;
  recommendations: { items: Recommendation[]; fitNarrative: string };
  validation: ValidationReport;
  generation: Record<string, unknown>;
  template: TemplateId;
  /** A suit made as one document has only that one. */
  documents: Partial<Record<DocumentKind, { current: DocumentRevision; original: DocumentRevision; revisionCount: number }>>;
  /** A panel run in progress for this suit, added by the route. */
  screeningOperation?: OperationView | null;
  /** Where the suit was saved on disk, added by the route. */
  saved?: SavedFolder | null;
}

interface AppRow {
  id: string;
  fitting_id: string | null;
  company: string | null;
  title: string | null;
  job_url: string | null;
  job_snapshot: string;
  profile_version_id: string | null;
  profile_version_no: number | null;
  profile_revision_id: string | null;
  profile_revision_no: number | null;
  profile_snapshot: string;
  gap: string;
  recommendations: string;
  validation: string;
  generation_meta: string;
  template: string;
  created_at: string;
}

interface DocRow {
  id: string;
  application_id: string;
  kind: string;
  revision_no: number;
  origin: string;
  content: string;
  created_at: string;
}

/** Files pressed by this layout engine (or later) are served as stored; older ones are re-pressed with the same content. */
/** Files from suits made before this version are rendered again on download (3: no em dashes; 4: section headings parsers can read; 5: the signature right below the closing). */
export const LAYOUT_VERSION = 5;

const DOCUMENT_KINDS = ['resume', 'cover_letter'] as const satisfies readonly DocumentKind[];

interface GenerationMeta {
  paper?: PaperSize;
  pageBudget?: number;
  layoutVersion?: number;
}

export interface ApplicationServiceDeps {
  db: Database;
  settings: SettingsService;
  documentsDir: string;
}

export class ApplicationService {
  private readonly d: ApplicationServiceDeps;
  constructor(deps: ApplicationServiceDeps) {
    this.d = deps;
  }

  private row(id: string): AppRow {
    const row = this.d.db.get<AppRow>('SELECT * FROM applications WHERE id = ?', id);
    if (!row) throw notFound('That application');
    return row;
  }

  private docRows(appId: string, kind: DocumentKind): DocRow[] {
    return this.d.db.all<DocRow>('SELECT * FROM documents WHERE application_id = ? AND kind = ? ORDER BY revision_no', appId, kind);
  }

  private toRevision(row: DocRow): DocumentRevision {
    return { revisionNo: row.revision_no, origin: row.origin as DocumentRevision['origin'], createdAt: row.created_at, content: fromJson<AnyDocument>(row.content) };
  }

  private summaryOf(row: AppRow): ApplicationSummary {
    const gap = fromJson<GapResult>(row.gap);
    const edited = (this.d.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE application_id = ? AND origin = 'edited'", row.id)?.n ?? 0) > 0;
    return {
      id: row.id,
      company: row.company,
      title: row.title,
      jobUrl: row.job_url,
      createdAt: row.created_at,
      score: gap.score,
      band: gap.band,
      threshold: gap.threshold,
      profileVersionNo: row.profile_version_no,
      edited,
      kinds: this.kindsOf(row.id),
    };
  }

  list(): ApplicationSummary[] {
    return this.d.db.all<AppRow>('SELECT * FROM applications ORDER BY created_at DESC').map((r) => this.summaryOf(r));
  }

  get(id: string): ApplicationView {
    const row = this.row(id);
    const docs = {} as ApplicationView['documents'];
    for (const kind of DOCUMENT_KINDS) {
      const rows = this.docRows(id, kind);
      if (rows.length) docs[kind] = { current: this.toRevision(rows[rows.length - 1]!), original: this.toRevision(rows[0]!), revisionCount: rows.length };
    }
    if (!Object.keys(docs).length) throw new AppError('CORRUPT', 'This application is missing its documents.', { status: 500 });
    const profile = fromJson<{ facts: ProfileFacts; confirmations: Confirmation[]; computed: ProfileComputed }>(row.profile_snapshot);
    return {
      ...this.summaryOf(row),
      fittingId: row.fitting_id,
      job: fromJson(row.job_snapshot),
      profile: {
        versionId: row.profile_version_id,
        versionNo: row.profile_version_no,
        revisionId: row.profile_revision_id,
        revisionNo: row.profile_revision_no,
        ...profile,
      },
      gap: fromJson(row.gap),
      recommendations: fromJson(row.recommendations),
      validation: fromJson(row.validation),
      // Suits made before page budgets existed get the budget their re-rendered files use.
      generation: { ...fromJson<Record<string, unknown>>(row.generation_meta), pageBudget: this.budgetOf(fromJson<GenerationMeta>(row.generation_meta)) },
      template: row.template as TemplateId,
      documents: docs,
    };
  }

  /** The document kinds this suit holds, in reading order. */
  kindsOf(id: string): DocumentKind[] {
    const have = new Set(this.d.db.all<{ kind: string }>('SELECT DISTINCT kind FROM documents WHERE application_id = ?', id).map((r) => r.kind));
    return DOCUMENT_KINDS.filter((k) => have.has(k));
  }

  /** Save an edit as a new revision. The generated original is never modified. */
  saveDocument(id: string, kind: DocumentKind, content: unknown): DocumentRevision {
    this.row(id);
    if (!this.docRows(id, kind).length) throw notFound('That document');
    const parsed = kind === 'resume' ? ResumeDocumentSchema.safeParse(content) : CoverLetterDocumentSchema.safeParse(content);
    if (!parsed.success) {
      throw new AppError('INVALID_DOCUMENT', 'The edited document is not valid.', {
        status: 400,
        details: { issues: parsed.error.issues.slice(0, 6).map((i) => ({ path: i.path.join('.'), message: i.message })) },
      });
    }
    // The person's own em dashes are replaced too: no document leaves Perfect Suit with one.
    parsed.data = withoutEmDashes(parsed.data);
    const rows = this.docRows(id, kind);
    const latest = rows[rows.length - 1]!;
    if (JSON.stringify(fromJson(latest.content)) === JSON.stringify(parsed.data)) return this.toRevision(latest);
    const next = latest.revision_no + 1;
    const now = new Date().toISOString();
    this.d.db.run(
      "INSERT INTO documents (id, application_id, kind, revision_no, origin, content, provenance, created_at) VALUES (?, ?, ?, ?, 'edited', ?, NULL, ?)",
      randomUUID(),
      id,
      kind,
      next,
      toJson(parsed.data),
      now,
    );
    return { revisionNo: next, origin: 'edited', createdAt: now, content: parsed.data };
  }

  /** Keep the panel's latest read with the suit. The documents themselves are untouched. */
  saveScreening(id: string, report: ScreeningReport): void {
    const validation = fromJson<ValidationReport>(this.row(id).validation);
    this.d.db.run('UPDATE applications SET validation = ? WHERE id = ?', toJson({ ...validation, screening: report }), id);
  }

  private revisionRow(id: string, kind: DocumentKind, revision: 'original' | 'latest' | number): DocRow {
    const rows = this.docRows(id, kind);
    if (!rows.length) throw notFound('That document');
    if (revision === 'original') return rows[0]!;
    if (revision === 'latest') return rows[rows.length - 1]!;
    const r = rows.find((x) => x.revision_no === revision);
    if (!r) throw notFound('That document revision');
    return r;
  }

  async file(
    id: string,
    kind: DocumentKind,
    format: 'pdf' | 'docx' | 'txt',
    revision: 'original' | 'latest' | number,
    template?: TemplateId,
  ): Promise<{ data: Buffer; filename: string; mime: string }> {
    const app = this.row(id);
    const docRow = this.revisionRow(id, kind, revision);
    // Suits saved before em dashes were removed are cleaned as they are rendered; the stored original is untouched.
    const doc = withoutEmDashes(fromJson<AnyDocument>(docRow.content));
    const filename = downloadName(doc, app.company, format);
    const mime =
      format === 'pdf'
        ? 'application/pdf'
        : format === 'docx'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'text/plain; charset=utf-8';
    if (format === 'txt') return { data: Buffer.from(renderText(doc), 'utf8'), filename, mime };
    const wanted = template ?? (app.template as TemplateId);
    const meta = fromJson<GenerationMeta>(app.generation_meta);
    // Serve the exact file produced at generation time when it is what's being asked for.
    const stored =
      (meta.layoutVersion ?? 1) >= LAYOUT_VERSION
        ? this.d.db.get<{ stored_name: string }>('SELECT stored_name FROM document_files WHERE document_id = ? AND format = ? AND template = ?', docRow.id, format, wanted)
        : undefined;
    if (stored) return { data: readStoredFile(this.d.documentsDir, stored.stored_name), filename, mime };
    const spec = getTemplate(wanted);
    const paper = (meta.paper ?? this.d.settings.get().paperSize) as PaperSize;
    // Re-rendering may tighten the type to keep the page budget, but never removes anything the person wrote.
    const maxPages = doc.kind === 'cover_letter' ? 1 : this.budgetOf(meta);
    const data = format === 'pdf' ? (await renderPdf(doc, spec, paper, { maxPages })).buffer : await renderDocx(doc, spec, paper, { maxPages });
    return { data, filename, mime };
  }

  /** The resume's page budget: as generated, or (for suits made before budgets existed) from the current setting. */
  private budgetOf(meta: GenerationMeta): number {
    return meta.pageBudget ?? pageBudget(this.d.settings.get().resumeLength);
  }

  /**
   * Render a document the person is editing exactly as it would download: the
   * same template, paper and page budget. Nothing is saved.
   */
  async preview(id: string, kind: DocumentKind, content: unknown, template?: TemplateId): Promise<{ data: Buffer; pages: number }> {
    const app = this.row(id);
    const parsed = kind === 'resume' ? ResumeDocumentSchema.safeParse(content) : CoverLetterDocumentSchema.safeParse(content);
    if (!parsed.success) throw new AppError('INVALID_DOCUMENT', 'The document is not valid.', { status: 400 });
    const meta = fromJson<GenerationMeta>(app.generation_meta);
    const paper = (meta.paper ?? this.d.settings.get().paperSize) as PaperSize;
    const maxPages = kind === 'cover_letter' ? 1 : this.budgetOf(meta);
    const pdf = await renderPdf(withoutEmDashes(parsed.data), getTemplate(template ?? (app.template as TemplateId)), paper, { maxPages });
    return { data: pdf.buffer, pages: pdf.pages };
  }

  private storedFilesOf(ids: string[]): string[] {
    if (!ids.length) return [];
    const placeholders = ids.map(() => '?').join(', ');
    return this.d.db
      .all<{ stored_name: string }>(
        `SELECT f.stored_name FROM document_files f JOIN documents d ON d.id = f.document_id WHERE d.application_id IN (${placeholders})`,
        ...ids,
      )
      .map((r) => r.stored_name);
  }

  /**
   * Delete applications and their generated files. The job analysis that
   * produced an application is removed too, unless another application
   * still depends on it.
   */
  private deleteMany(ids: string[]): number {
    if (!ids.length) return 0;
    const files = this.storedFilesOf(ids);
    const fittingIds = [
      ...new Set(
        ids
          .map((id) => this.d.db.get<{ fitting_id: string | null }>('SELECT fitting_id FROM applications WHERE id = ?', id)?.fitting_id ?? null)
          .filter((f): f is string => f !== null),
      ),
    ];
    this.d.db.transaction(() => {
      for (const id of ids) this.d.db.run('DELETE FROM applications WHERE id = ?', id);
      for (const fid of fittingIds) {
        const others = this.d.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM applications WHERE fitting_id = ?', fid)?.n ?? 0;
        if (others === 0) this.d.db.run('DELETE FROM fittings WHERE id = ?', fid);
      }
    });
    for (const f of files) removeStoredFile(this.d.documentsDir, f);
    this.d.db.checkpoint();
    return ids.length;
  }

  delete(id: string): void {
    this.row(id);
    this.deleteMany([id]);
  }

  clear(): number {
    return this.deleteMany(this.d.db.all<{ id: string }>('SELECT id FROM applications').map((r) => r.id));
  }
}
