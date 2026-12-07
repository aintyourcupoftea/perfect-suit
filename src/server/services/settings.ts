import { z } from 'zod';
import {
  DEFAULT_GAP_THRESHOLD,
  EFFORT_CHOICES,
  MAX_GAP_THRESHOLD,
  MIN_GAP_THRESHOLD,
  MODEL_CHOICES,
  type EffortChoice,
  type ModelChoice,
} from '../../shared/common.ts';
import { TemplateIdSchema, type TemplateId } from '../../shared/documents.ts';
import type { Database } from '../storage/db.ts';

/** Bump when the privacy notice text changes materially; users re-acknowledge. */
export const PRIVACY_NOTICE_VERSION = 1;

export interface AppSettings {
  gapThreshold: number;
  model: ModelChoice;
  effort: EffortChoice;
  /** Use the larger model for the one-time resume analysis. */
  deepProfileAnalysis: boolean;
  allowPaidUsage: boolean;
  defaultTemplate: TemplateId;
  paperSize: 'letter' | 'a4';
  /** Tailored resume length: one or two pages as the content needs (auto), or always one page. */
  resumeLength: 'auto' | 'one';
  privacyAcknowledgedAt: string | null;
  privacyNoticeVersion: number | null;
  /** Who the AI requests went to when the notice was accepted; null for acceptances from before this was recorded (always Anthropic). */
  privacyService: string | null;
  activeProfileVersionId: string | null;
  /** Where suits are saved; null means the default folder. */
  suitsFolder: string | null;
}

const DEFAULTS: AppSettings = {
  gapThreshold: DEFAULT_GAP_THRESHOLD,
  model: 'sonnet',
  effort: 'medium',
  deepProfileAnalysis: false,
  allowPaidUsage: false,
  defaultTemplate: 'savile',
  paperSize: 'letter',
  resumeLength: 'auto',
  privacyAcknowledgedAt: null,
  privacyNoticeVersion: null,
  privacyService: null,
  activeProfileVersionId: null,
  suitsFolder: null,
};

export const SettingsPatchSchema = z
  .object({
    gapThreshold: z.number().int().min(MIN_GAP_THRESHOLD).max(MAX_GAP_THRESHOLD),
    model: z.enum(MODEL_CHOICES),
    effort: z.enum(EFFORT_CHOICES),
    deepProfileAnalysis: z.boolean(),
    allowPaidUsage: z.boolean(),
    defaultTemplate: TemplateIdSchema,
    paperSize: z.enum(['letter', 'a4']),
    resumeLength: z.enum(['auto', 'one']),
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export class SettingsService {
  private readonly db: Database;
  private readonly serviceKey: () => string;
  /** `serviceKey` names who AI requests go to now: accepting the privacy notice holds only for that service. */
  constructor(db: Database, serviceKey: () => string = () => 'anthropic') {
    this.db = db;
    this.serviceKey = serviceKey;
  }

  get(): AppSettings {
    const rows = this.db.all<{ key: string; value: string }>('SELECT key, value FROM settings');
    const out: Record<string, unknown> = { ...DEFAULTS };
    for (const row of rows) {
      if (row.key in DEFAULTS) out[row.key] = JSON.parse(row.value) as unknown;
    }
    // "Up to two pages" was a separate choice before automatic length allowed two pages.
    if (out.resumeLength === 'two') out.resumeLength = 'auto';
    return out as unknown as AppSettings;
  }

  private set(values: Partial<AppSettings>): void {
    this.db.transaction(() => {
      for (const [key, value] of Object.entries(values)) {
        if (!(key in DEFAULTS)) continue;
        this.db.run(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          key,
          JSON.stringify(value),
        );
      }
    });
  }

  update(patch: SettingsPatch): AppSettings {
    this.set(patch);
    return this.get();
  }

  acknowledgePrivacy(): AppSettings {
    this.set({ privacyAcknowledgedAt: new Date().toISOString(), privacyNoticeVersion: PRIVACY_NOTICE_VERSION, privacyService: this.serviceKey() });
    return this.get();
  }

  privacyAcknowledged(): boolean {
    const s = this.get();
    // Sending resumes to a different AI service needs a fresh acceptance, whoever made the switch.
    return s.privacyAcknowledgedAt !== null && s.privacyNoticeVersion === PRIVACY_NOTICE_VERSION && (s.privacyService ?? 'anthropic') === this.serviceKey();
  }

  /** Set through the suit folder, which checks the path first. */
  setSuitsFolder(path: string | null): void {
    this.set({ suitsFolder: path });
  }

  setActiveProfileVersion(id: string | null): void {
    this.set({ activeProfileVersionId: id });
  }
}
