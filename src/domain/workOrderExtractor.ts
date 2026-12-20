/**
 * Work-order context extraction.
 *
 * Reads the Jira work order itself (summary + description + attached interval CSV)
 * and proposes MeterTrace inputs, each with provenance so a reviewer can see exactly
 * which sentence of the ticket a value came from. Pure and deterministic: no network,
 * no LLM, fully unit-testable.
 */

import type { ExpectedWindow } from './readWindow';
import { parseStrictIsoWithOffset } from './timestamp';

export type ContextSource = 'summary' | 'description' | 'attachment';

export interface ExtractedField {
  value: string;
  source: ContextSource;
  evidence: string;
}

export interface ExtractedIntervalsCsv {
  attachmentId: string;
  filename: string;
  csvText: string;
}

export interface WorkOrderExtraction {
  nmiOrMeterId: ExtractedField | null;
  oldRegisterId: ExtractedField | null;
  newRegisterId: ExtractedField | null;
  authorizedCutoverIso: ExtractedField | null;
  proposedCutoverIso: ExtractedField | null;
  intervalsCsv: ExtractedIntervalsCsv | null;
  attachmentNote: string | null;
  /** Set when a CSV attachment existed on the issue but could not be read or exceeded size limits. */
  attachmentError?: string | null;
  materialFingerprint?: string;
  /** A separately declared half-open export window can detect clipped file edges. */
  expectedWindow?: ExpectedWindow;
  windowEvidence?: string;
  conflicts?: string[];
  missingFields: string[];
}

const ISO_WITH_OFFSET =
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})(?![\w:+-])/g;

const PROPOSED_HINT = /\b(proposed|standing[- ]data|mdm|effective|mapping|change request)\b/i;
const AUTHORIZED_HINT = /\b(authori[sz]ed|work[- ]order|field|cutover|installed at|replaced at)\b/i;

/** Flattens Atlassian Document Format (ADF) into plain text, one block per line. */
export function adfToPlainText(node: unknown): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === 'text' && typeof n.text === 'string') return n.text;
  if (n.type === 'hardBreak') return '\n';
  const children = Array.isArray(n.content) ? n.content.map(adfToPlainText).join('') : '';
  const blockTypes = new Set([
    'paragraph',
    'heading',
    'listItem',
    'codeBlock',
    'blockquote',
    'tableRow',
    'panel',
  ]);
  return n.type && blockTypes.has(n.type) ? `${children}\n` : children;
}

function clip(text: string, max = 140): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Text between the previous sentence boundary and the match start. */
function leadingClause(text: string, index: number): string {
  const before = text.slice(0, index);
  const boundary = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'), before.lastIndexOf('; '));
  return before.slice(boundary + 1);
}

function sentenceAround(text: string, index: number, length: number): string {
  const start = Math.max(text.lastIndexOf('. ', index) + 1, text.lastIndexOf('\n', index) + 1, 0);
  const endCandidates = [text.indexOf('. ', index + length), text.indexOf('\n', index + length)].filter(
    (i) => i >= 0,
  );
  const end = endCandidates.length ? Math.min(...endCandidates) + 1 : text.length;
  return clip(text.slice(start, end));
}

type Source = { source: ContextSource; text: string };

function pickUnique(fields: ExtractedField[], name: string, conflicts: string[], time = false) {
  const ids = new Set(
    fields.map((f) => {
      if (!time) return f.value;
      const parsed = parseStrictIsoWithOffset(f.value);
      return parsed.ok ? parsed.utcIso : f.value;
    }),
  );
  if (ids.size > 1) {
    conflicts.push('Conflicting ' + name + ' values. Keep one authoritative value in Jira.');
    return null;
  }
  return fields[0] || null;
}

function findRegister(sources: Source[], pattern: RegExp, name: string, conflicts: string[]) {
  const fields: ExtractedField[] = [];
  for (const { source, text } of sources) {
    for (const m of text.matchAll(pattern)) {
      if (
        /^(is|id|tbd|unknown|pending|missing|none|blank|n\/a|the|from|to|will|was|has|and)$/i.test(m[1])
      )
        continue;
      fields.push({
        value: m[1].toUpperCase(),
        source,
        evidence: sentenceAround(text, m.index!, m[0].length),
      });
    }
  }
  return pickUnique(fields, name, conflicts);
}

function findMeterId(sources: Source[], conflicts: string[]): ExtractedField | null {
  const nmis: ExtractedField[] = [];
  const meters: ExtractedField[] = [];
  for (const { source, text } of sources) {
    for (const m of text.matchAll(/\bNMI[ \t:#-]*([A-Z0-9]{10,11})\b/gi)) {
      if (/\d/.test(m[1]))
        nmis.push({
          value: 'NMI-' + m[1].toUpperCase(),
          source,
          evidence: sentenceAround(text, m.index!, m[0].length),
        });
    }
    for (const m of text.matchAll(/\bMTR-[A-Z0-9-]{2,24}\b/gi)) {
      meters.push({
        value: m[0].toUpperCase(),
        source,
        evidence: sentenceAround(text, m.index!, m[0].length),
      });
    }
  }
  const nmi = pickUnique(nmis, 'NMI', conflicts);
  const meter = pickUnique(meters, 'meter', conflicts);
  if (nmi && meter && nmi.source === meter.source && nmi.evidence === meter.evidence) {
    return { ...nmi, value: nmi.value + ' / ' + meter.value };
  }
  return nmi || meter;
}

function findCutovers(sources: Source[], conflicts: string[]) {
  const authorized: ExtractedField[] = [];
  const proposed: ExtractedField[] = [];
  const windows: Array<{ value: ExpectedWindow; evidence: string }> = [];
  for (const { source, text } of sources) {
    for (const line of text.split(/\n/)) {
      if (!/^\s*Expected window\b/i.test(line)) continue;
      const parts =
        /^\s*Expected window\s*:\s*(\S+)\s+to\s+(\S+)\s+every\s+(\d{1,4})\s+min(?:ute)?s?\.?\s*$/i.exec(
          line,
        );
      if (!parts) {
        conflicts.push(
          'Use “Expected window: <start> to <end> every 5 min” on its own line with ISO timestamps.',
        );
      } else {
        windows.push({
          value: { startIso: parts[1], endIso: parts[2], minutes: Number(parts[3]) },
          evidence: clip(line),
        });
      }
    }
    let lastEnd = 0;
    for (const m of text.matchAll(ISO_WITH_OFFSET)) {
      const idx = m.index!;
      const clause = leadingClause(text.slice(lastEnd, idx), idx - lastEnd);
      lastEnd = idx + m[0].length;
      const field = { value: m[0], source, evidence: sentenceAround(text, idx, m[0].length) };
      const explicitAuth = /\bauthori[sz]ed\b/i.test(clause);
      const explicitProp = /\bproposed\b/i.test(clause);
      if (explicitAuth && explicitProp) {
        conflicts.push('Separate authorized and proposed times into clearly labelled lines.');
      } else if (explicitAuth) authorized.push(field);
      else if (explicitProp || PROPOSED_HINT.test(clause)) proposed.push(field);
      else if (AUTHORIZED_HINT.test(clause)) authorized.push(field);
    }
  }
  if (windows.length > 1) conflicts.push('Specify a single expected export window.');
  return {
    authorized: pickUnique(authorized, 'authorized cutover', conflicts, true),
    proposed: pickUnique(proposed, 'proposed effective time', conflicts, true),
    expectedWindow: windows[0]?.value,
    windowEvidence: windows[0]?.evidence,
  };
}

export function extractWorkOrderContext(params: {
  summary: string;
  descriptionText: string;
  intervalsCsv?: ExtractedIntervalsCsv | null;
  attachmentNote?: string | null;
  attachmentError?: string | null;
}): WorkOrderExtraction {
  const sources: Array<{ source: ContextSource; text: string }> = [
    { source: 'description', text: params.descriptionText || '' },
    { source: 'summary', text: params.summary || '' },
  ];

  const conflicts: string[] = [];
  const oldRegisterId = findRegister(
    sources,
    /\b(?:outgoing|old|removed|existing)[ \t]+register(?:[ \t]+id)?(?:[ \t]*[:=][ \t]*|[ \t]+(?:is[ \t]+)?)([A-Z0-9][A-Z0-9_-]{0,31})(?![\w/-])/gi,
    'outgoing register',
    conflicts,
  );
  const newRegisterId = findRegister(
    sources,
    /\b(?:incoming|new|installed|replacement)[ \t]+register(?:[ \t]+id)?(?:[ \t]*[:=][ \t]*|[ \t]+(?:is[ \t]+)?)([A-Z0-9][A-Z0-9_-]{0,31})(?![\w/-])/gi,
    'incoming register',
    conflicts,
  );
  const nmiOrMeterId = findMeterId(sources, conflicts);
  const { authorized, proposed, expectedWindow, windowEvidence } = findCutovers(sources, conflicts);

  const result: WorkOrderExtraction = {
    nmiOrMeterId,
    conflicts,
    expectedWindow,
    windowEvidence,
    oldRegisterId,
    newRegisterId,
    authorizedCutoverIso: authorized,
    proposedCutoverIso: proposed,
    intervalsCsv: params.intervalsCsv || null,
    attachmentNote: params.attachmentNote || null,
    attachmentError: params.attachmentError || null,
    missingFields: [],
  };

  const labels: Array<[keyof WorkOrderExtraction, string]> = [
    ['nmiOrMeterId', 'Meter / NMI identifier'],
    ['oldRegisterId', 'Outgoing register'],
    ['newRegisterId', 'Incoming register'],
    ['authorizedCutoverIso', 'Authorized work-order cutover'],
    ['proposedCutoverIso', 'Proposed register effective time'],
    ['intervalsCsv', 'Interval readings CSV attachment'],
  ];
  result.missingFields = labels.filter(([k]) => !result[k]).map(([, label]) => label);
  return result;
}

/** Picks the interval CSV attachment to read from a Jira attachment list. */
export function pickIntervalCsvAttachment(
  attachments: Array<{ id?: string; filename?: string; mimeType?: string; size?: number }>,
  maxBytes = 512 * 1024,
): { id: string; filename: string } | { skippedReason: string } | null {
  const csvs = attachments.filter(
    (a) =>
      a.id &&
      a.filename &&
      (/\.(csv|tsv|txt|nem12)$/i.test(a.filename) ||
        /text\/(csv|plain|tab-separated-values)/i.test(a.mimeType || '')),
  );
  if (csvs.length === 0) return null;
  const likely = csvs.filter(
    (a) =>
      /\.(csv|tsv|nem12)$/i.test(a.filename || '') ||
      /interval|read|meter|nem12|mdm/i.test(a.filename || ''),
  );
  const pool = likely.length ? likely : csvs;
  if (pool.length !== 1) {
    return {
      skippedReason: 'Multiple possible exports. Keep one interval file on this ticket and re-verify.',
    };
  }
  const preferred = pool[0];
  if ((preferred.size || 0) > maxBytes) {
    return {
      skippedReason: `Attachment ${preferred.filename} exceeds ${Math.round(maxBytes / 1024)} KB.`,
    };
  }
  return { id: preferred.id!, filename: preferred.filename! };
}
