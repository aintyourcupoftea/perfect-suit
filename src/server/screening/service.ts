import type { AiProvider } from '../ai/types.ts';
import type { ApplicationService } from '../applications/service.ts';
import { withoutEmDashes } from '../documents/dashes.ts';
import { AppError } from '../errors.ts';
import { roleSpansOf } from '../jobs/fittings.ts';
import type { OperationRunner, OperationView } from '../services/operations.ts';
import type { SettingsService } from '../services/settings.ts';
import { panelOnPdf } from './panel.ts';

export interface ScreeningServiceDeps {
  ai: AiProvider;
  settings: SettingsService;
  operations: OperationRunner;
  applications: ApplicationService;
}

const NO_RESUME = (): AppError =>
  new AppError('NO_RESUME', 'This suit is a cover letter on its own, so there is no resume for the panel to read.', {
    status: 409,
    action: 'Tailor the job again with the resume included to have it screened.',
  });

const STAGES = [{ key: 'panel', label: 'A blind read of the resume’s PDF' }];

/** Run the panel on a suit that already exists: one made before the panel, or one the person has since edited. */
export class ScreeningService {
  private readonly d: ScreeningServiceDeps;
  constructor(deps: ScreeningServiceDeps) {
    this.d = deps;
  }

  start(applicationId: string): OperationView {
    if (!this.d.applications.get(applicationId).documents.resume) throw NO_RESUME();
    return this.d.operations.start('suit.screen', applicationId, STAGES, async (op) => {
      op.stage('panel');
      const app = this.d.applications.get(applicationId);
      const current = app.documents.resume?.current;
      if (!current) throw NO_RESUME();
      if (current.content.kind !== 'resume') throw new AppError('CORRUPT', 'This suit’s resume could not be read.', { status: 500 });
      const file = await this.d.applications.file(applicationId, 'resume', 'pdf', 'latest');
      const now = new Date();
      const { report } = await panelOnPdf(
        { ai: this.d.ai, settings: this.d.settings, signal: op.signal, operationId: op.id },
        {
          pdf: file.data,
          doc: withoutEmDashes(current.content),
          facts: app.profile.facts,
          job: app.job.details,
          requirements: app.job.requirements,
          measured: app.gap,
          confirmations: app.profile.confirmations,
          totalYears: app.profile.computed.totalYearsExperience,
          roleSpans: roleSpansOf(app.profile.facts, now),
          documentRevision: current.revisionNo,
          now,
        },
      );
      this.d.applications.saveScreening(applicationId, report);
      return { applicationId };
    });
  }
}
