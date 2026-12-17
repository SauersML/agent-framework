import type { JsRecoveryReport, JsStore } from '@animalabs/chronicle';

/**
 * Says on stderr, in chronicle's own words, that a store has lost records it
 * had promised to keep (`missing`, after 0.8.1), and returns the sentence.
 * Chronicle says so to one open only, so whoever opens a store calls this
 * before anything else can fail.
 */
export function sayStoreLoss(store: JsStore): string | null {
  const report = store.recovery() as (JsRecoveryReport & { missing?: string | null }) | null;
  const lost = report?.missing || null;
  if (lost) console.error(`[store] ${lost}`);
  return lost;
}
