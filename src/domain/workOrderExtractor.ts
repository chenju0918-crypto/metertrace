/**
 * Work-order context extraction.
 *
 * Reads the Jira work order itself (summary + description + attached interval CSV)
 * and proposes MeterTrace inputs, each with provenance so a reviewer can see exactly
 * which sentence of the ticket a value came from. Pure and deterministic: no network,
 * no LLM, fully unit-testable.
 */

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
  missingFields: string[];
}

const ISO_WITH_OFFSET =
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})/g;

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
  const boundary = Math.max(
    before.lastIndexOf('. '),
    before.lastIndexOf('\n'),
    before.lastIndexOf('; '),
  );
  return before.slice(boundary + 1);
}

function sentenceAround(text: string, index: number, length: number): string {
  const start = Math.max(
    text.lastIndexOf('. ', index) + 1,
    text.lastIndexOf('\n', index) + 1,
    0,
  );
  const endCandidates = [text.indexOf('. ', index + length), text.indexOf('\n', index + length)]
    .filter((i) => i >= 0);
  const end = endCandidates.length ? Math.min(...endCandidates) + 1 : text.length;
  return clip(text.slice(start, end));
}

function findRegister(
  sources: Array<{ source: ContextSource; text: string }>,
  pattern: RegExp,
): ExtractedField | null {
  for (const { source, text } of sources) {
    const m = pattern.exec(text);
    pattern.lastIndex = 0;
    if (m && m[1]) {
      return { value: m[1].toUpperCase(), source, evidence: sentenceAround(text, m.index, m[0].length) };
    }
  }
  return null;
}

function findMeterId(sources: Array<{ source: ContextSource; text: string }>): ExtractedField | null {
  for (const { source, text } of sources) {
    const nmi = /\bNMI[\s:#-]*([0-9]{10,11})\b/i.exec(text);
    const mtr = /\b(MTR-[A-Z0-9-]{2,24})\b/i.exec(text);
    if (nmi || mtr) {
      const parts: string[] = [];
      if (nmi) parts.push(`NMI-${nmi[1]}`);
      if (mtr) parts.push(mtr[1].toUpperCase());
      const anchor = nmi || mtr!;
      return {
        value: parts.join(' / '),
        source,
        evidence: sentenceAround(text, anchor.index, anchor[0].length),
      };
    }
  }
  return null;
}

function findCutovers(sources: Array<{ source: ContextSource; text: string }>): {
  authorized: ExtractedField | null;
  proposed: ExtractedField | null;
} {
  let authorized: ExtractedField | null = null;
  let proposed: ExtractedField | null = null;

  for (const { source, text } of sources) {
    for (const m of text.matchAll(ISO_WITH_OFFSET)) {
      const idx = m.index ?? 0;
      const clause = leadingClause(text, idx);
      const field: ExtractedField = {
        value: m[0],
        source,
        evidence: sentenceAround(text, idx, m[0].length),
      };
      if (PROPOSED_HINT.test(clause)) {
        if (!proposed) proposed = field;
      } else if (AUTHORIZED_HINT.test(clause)) {
        if (!authorized) authorized = field;
      }
    }
  }
  return { authorized, proposed };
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

  const oldRegisterId = findRegister(
    sources,
    /\b(?:outgoing|old|removed|existing)\s+register(?:\s+id)?\s*[:=]?\s*([A-Z][A-Z0-9_-]{1,31})/i,
  );
  const newRegisterId = findRegister(
    sources,
    /\b(?:incoming|new|installed|replacement)\s+register(?:\s+id)?\s*[:=]?\s*([A-Z][A-Z0-9_-]{1,31})/i,
  );
  const nmiOrMeterId = findMeterId(sources);
  const { authorized, proposed } = findCutovers(sources);

  const result: WorkOrderExtraction = {
    nmiOrMeterId,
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
      (/\.(csv|tsv|txt)$/i.test(a.filename) || /text\/(csv|plain|tab-separated-values)/i.test(a.mimeType || '')),
  );
  if (csvs.length === 0) return null;
  const preferred =
    csvs.find((a) => /interval|read|meter|nem12|mdm/i.test(a.filename || '')) || csvs[0];
  if ((preferred.size || 0) > maxBytes) {
    return { skippedReason: `Attachment ${preferred.filename} exceeds ${Math.round(maxBytes / 1024)} KB.` };
  }
  return { id: preferred.id!, filename: preferred.filename! };
}
