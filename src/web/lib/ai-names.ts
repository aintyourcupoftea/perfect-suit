import type { ModelChoice } from '../../shared/common.ts';
import type { ProviderStatus } from './api.ts';

/** The short name of the service AI requests go to: "Claude" unless another service is chosen. */
export function serviceName(ai: ProviderStatus | null | undefined): string {
  return ai?.service ?? 'Claude';
}

/** The three model choices, named for the service: Claude's Sonnet, Opus and Haiku, or the configured models. */
export function modelChoices(ai: ProviderStatus | null | undefined): Array<{ id: ModelChoice; name: string; note: string }> {
  const m = ai?.models;
  if (!m) {
    return [
      { id: 'sonnet', name: 'Sonnet', note: 'Balanced quality and speed. Recommended for everyday use.' },
      { id: 'opus', name: 'Opus', note: 'Most thorough reading and writing; slower, and uses more allowance (or costs more on an API key).' },
      { id: 'haiku', name: 'Haiku', note: 'Fastest and lightest; less nuanced documents.' },
    ];
  }
  const same = (id: ModelChoice): string => (id !== 'sonnet' && m[id] === m.sonnet ? ' (the same model, as no other is chosen)' : '');
  return [
    { id: 'sonnet', name: 'Balanced', note: `${m.sonnet}. Recommended for everyday use.` },
    { id: 'opus', name: 'Thorough', note: `${m.opus}${same('opus')}.` },
    { id: 'haiku', name: 'Fast', note: `${m.haiku}${same('haiku')}.` },
  ];
}

/** Where copies of past AI requests may be kept, for the "delete" confirmations. */
export function retentionNote(ai: ProviderStatus | null | undefined, hosted: boolean): string {
  const svc = serviceName(ai);
  if (hosted) return `Copies ${svc === 'Claude' ? 'Anthropic' : svc} may hold from the AI requests follow its terms with this service.`;
  if (ai?.provider === 'openai-compatible') {
    return ai.paidUsage ? `Copies ${svc} may hold from the AI requests follow its own terms.` : 'The AI requests went to a model on this computer or your own network, not to an outside service.';
  }
  if (ai?.provider === 'anthropic-api') return 'Copies Anthropic may hold from the AI requests follow the API account’s retention terms.';
  return 'Copies Anthropic may hold from the AI requests follow your Claude account’s retention settings.';
}
