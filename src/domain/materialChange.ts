/**
 * Material-change detection for Jira work orders.
 *
 * A verification only goes stale when something it depends on changes: the summary,
 * the description (which carries meter, registers and cutover timestamps) or the
 * attachments (which carry interval readings). Re-assigning the ticket, changing its
 * priority or moving it across a board does not invalidate the energy replay, so it
 * must not flip the settlement release gate to STALE.
 */

import { sha256Hex } from './hash';

const MATERIAL_FIELDS = new Set(['summary', 'description', 'attachment', 'attachments']);

/**
 * True when a Jira changelog touches a field the verification depends on.
 * An empty or missing changelog is treated as material (fail safe).
 */
export function isMaterialChange(changedFields: string[]): boolean {
  if (changedFields.length === 0) return true;
  return changedFields.some((f) => MATERIAL_FIELDS.has(f.trim().toLowerCase()));
}

export interface MaterialSnapshot {
  summary: string;
  descriptionText: string;
  attachments: Array<{ id?: string; filename?: string; size?: number }>;
}

/** Stable SHA-256 over exactly the fields a verification depends on. */
export function computeMaterialFingerprint(snapshot: MaterialSnapshot): string {
  const attachments = snapshot.attachments
    .filter((a) => a.id)
    .map((a) => `${a.id}:${a.filename || ''}:${a.size ?? 0}`)
    .sort();
  const canonical = [
    `summary=${snapshot.summary.trim()}`,
    `description=${snapshot.descriptionText
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .trim()}`,
    `attachments=${attachments.join('|')}`,
  ].join('\n');
  return sha256Hex(canonical);
}
