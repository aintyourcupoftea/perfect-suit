import type { JobDetails } from '../../shared/job.ts';
import { fromJsonOrNull, type Database } from '../storage/db.ts';
import type { OperationRunner, OperationView } from './operations.ts';

/** How long finished work stays listed, so there is time to notice it. */
const RECENT_MS = 24 * 3600_000;

export interface ActivityItem extends OperationView {
  /** What the work is about: a job title and company, or a resume's file name. Null until it is known. */
  subject: { title: string | null; detail: string | null };
}

/**
 * What the app is working on and what it finished lately, each named after
 * its job, suit or resume. Work the person cancelled is left out, and so is
 * finished work whose result has since been deleted.
 */
export function listActivity(deps: { db: Database; operations: OperationRunner }, now = new Date()): ActivityItem[] {
  const { db } = deps;
  const job = (fittingId: string): ActivityItem['subject'] | null => {
    const row = db.get<{ job: string | null }>('SELECT job FROM fittings WHERE id = ?', fittingId);
    if (!row) return null;
    const details = fromJsonOrNull<JobDetails>(row.job);
    return { title: details?.title ?? null, detail: details?.company ?? null };
  };
  const suit = (applicationId: string): ActivityItem['subject'] | null => {
    const row = db.get<{ title: string | null; company: string | null }>('SELECT title, company FROM applications WHERE id = ?', applicationId);
    return row ? { title: row.title, detail: row.company } : null;
  };
  const resume = (versionId: string): ActivityItem['subject'] | null => {
    const row = db.get<{ source_name: string }>('SELECT source_name FROM profile_versions WHERE id = ?', versionId);
    return row ? { title: row.source_name, detail: null } : null;
  };

  const items: ActivityItem[] = [];
  for (const op of deps.operations.listRecent(new Date(now.getTime() - RECENT_MS))) {
    if (op.status === 'cancelled' || !op.subjectId) continue;
    const active = op.status === 'queued' || op.status === 'running';
    let subject: ActivityItem['subject'] | null;
    if (op.kind === 'profile.analyze') subject = resume(op.subjectId);
    else if (op.kind === 'suit.screen') subject = suit(op.subjectId);
    else if (op.kind === 'suit.generate' && op.status === 'succeeded') {
      // A finished suit is named by what was made; if that suit is gone there is nothing left to open.
      const made = (op.result as { applicationId?: string } | null)?.applicationId;
      subject = made ? suit(made) : null;
    } else subject = job(op.subjectId);
    if (!subject) {
      if (!active) continue;
      subject = { title: null, detail: null };
    }
    items.push({ ...op, subject });
  }
  return items;
}
