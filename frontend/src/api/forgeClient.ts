import { parseIntervalCsv } from '../../../src/domain/csvParser';
import { evaluateMeterChange, MeterEvaluationInput } from '../../../src/domain/meterReplayEngine';
import { PRIMARY_SAMPLE_INPUT, SAMPLE_PRESETS } from '../../../src/domain/sampleData';
import { formatIntervalsAsCsv } from '../../../src/domain/csvParser';
import { extractWorkOrderContext } from '../../../src/domain/workOrderExtractor';
import {
  BootstrapResponse,
  DependencyContextReport,
  JiraIssueSnapshot,
  StoredReviewRecord,
  WorkOrderExtraction,
} from '../types';

/**
 * Local in-browser simulator strictly used when running `vite` / `vite preview`
 * outside an Atlassian Jira Forge iframe so UI layout and user flows can be tested
 * interactively without faking Jira backend calls inside Forge production builds.
 */
const SIM_STORAGE_KEY = 'metertrace_local_preview_v1';

interface SimStoreState {
  sampleReview: StoredReviewRecord | null;
  issueReviews: Record<string, StoredReviewRecord>;
  issueMeta: Record<string, JiraIssueSnapshot>;
}

function defaultSimIssues(): Record<string, JiraIssueSnapshot> {
  return {
    '10042': {
      id: '10042',
      key: 'GRID-42',
      summary: 'Replace interval meter MTR-8842 at Feeder 7 substation',
      statusName: 'In Review',
      updated: '2026-12-10T10:35:00.000Z',
    },
  };
}

function loadSimStore(): SimStoreState {
  try {
    const raw = window.localStorage.getItem(SIM_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SimStoreState;
      return {
        sampleReview: parsed.sampleReview || null,
        issueReviews: parsed.issueReviews || {},
        issueMeta: parsed.issueMeta || defaultSimIssues(),
      };
    }
  } catch {
    // ignore storage errors in preview mode
  }
  return {
    sampleReview: null,
    issueReviews: {},
    issueMeta: defaultSimIssues(),
  };
}

function saveSimStore(state: SimStoreState): void {
  try {
    window.localStorage.setItem(SIM_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

function isRunningInsideForge(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function buildRecord(params: {
  kind: 'SAMPLE_SANDBOX' | 'JIRA_ISSUE';
  input: MeterEvaluationInput;
  previous?: StoredReviewRecord | null;
  issue?: JiraIssueSnapshot | null;
  sourceState?: StoredReviewRecord['sourceState'];
}): StoredReviewRecord {
  const now = new Date().toISOString();
  const evaluation = evaluateMeterChange(params.input, params.previous?.latestEvaluation || null);
  const revNo = params.previous
    ? (params.previous.revisions[0]?.revisionNumber || params.previous.revisions.length) + 1
    : 1;
  const revEntry = {
    revisionNumber: revNo,
    evaluatedAtIso: now,
    actorAccountId: 'local-preview-reviewer',
    status: evaluation.status,
    authorizedCutoverIso: params.input.authorizedCutoverIso,
    proposedCutoverIso: params.input.proposedCutoverIso,
    misassignedIntervalCount: evaluation.misassignedIntervalCount,
    misassignedWh: evaluation.misassignedWh,
    totalEnergyDeltaWh: evaluation.totalEnergyDeltaWh,
    changedIntervalCount: evaluation.changedIntervalCount,
    inputDigest: evaluation.inputDigest,
    summaryHeadline: evaluation.summaryHeadline,
    sourceIssueUpdatedAt: params.issue?.updated || null,
  };

  return {
    reviewId: params.input.reviewId,
    kind: params.kind,
    ownerAccountId: 'local-preview-reviewer',
    jiraIssueId: params.issue?.id || null,
    jiraIssueKey: params.issue?.key || null,
    jiraIssueSummary: params.issue?.summary || null,
    jiraIssueStatus: params.issue?.statusName || null,
    sourceIssueUpdatedAt: params.issue?.updated || null,
    sourceState: params.sourceState || (params.kind === 'SAMPLE_SANDBOX' ? 'SAMPLE_SANDBOX' : 'FRESH'),
    staleReason: null,
    staleDetectedAtIso: null,
    input: params.input,
    latestEvaluation: evaluation,
    revisions: [revEntry, ...(params.previous?.revisions || [])].slice(0, 25),
    lastCommentId: params.previous?.lastCommentId || null,
    lastCommentAtIso: params.previous?.lastCommentAtIso || null,
    createdAtIso: params.previous?.createdAtIso || now,
    updatedAtIso: now,
  };
}

function simDependencyContext(issueKey: string): DependencyContextReport {
  if (issueKey.toUpperCase() === 'GRID-42') {
    return {
      availability: 'VERIFIED',
      note: 'Found 1 linked Jira dependency item visible to your account.',
      dependencies: [
        {
          issueKey: 'GRID-39',
          summary: 'CT calibration certificate upload for Feeder 7',
          statusName: 'Done',
          relationship: 'depends on',
          source: 'JIRA_ISSUE_LINKS',
        },
      ],
    };
  }
  return {
    availability: 'PARTIAL_PERMISSION_FILTERED',
    note: 'No visible Jira issue links returned for your account. Hidden or cross-project restricted links cannot be ruled out.',
    dependencies: [],
  };
}

let cachedUseForge: boolean | null = null;
type ForgeBridgeModule = typeof import('@forge/bridge');
let cachedBridge: ForgeBridgeModule | null = null;

async function getForgeBridge(): Promise<ForgeBridgeModule | null> {
  if (cachedUseForge === false) return null;
  if (!isRunningInsideForge()) {
    cachedUseForge = false;
    return null;
  }
  if (cachedBridge) return cachedBridge;
  try {
    const bridge = await import('@forge/bridge');
    await Promise.race([
      bridge.view.getContext(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('bridge timeout')), 1500)),
    ]);
    cachedBridge = bridge;
    cachedUseForge = true;
    return bridge;
  } catch {
    cachedUseForge = false;
    return null;
  }
}

export async function bootstrapApp(): Promise<BootstrapResponse> {
  const bridge = await getForgeBridge();
  if (bridge) {
    const res = await bridge.invoke<Omit<BootstrapResponse, 'runtimeOrigin'>>('getContextBootstrap');
    return { ...res, runtimeOrigin: 'FORGE_BRIDGE' };
  }

  const params = new URLSearchParams(window.location.search);
  const simMode = params.get('mode') === 'issuePanel' ? 'ISSUE_PANEL' : 'GLOBAL_WORKBENCH';
  const simIssueKey = params.get('issueKey') || 'GRID-42';
  const store = loadSimStore();

  if (simMode === 'ISSUE_PANEL') {
    const meta =
      Object.values(store.issueMeta).find((m) => m.key.toUpperCase() === simIssueKey.toUpperCase()) ||
      defaultSimIssues()['10042'];
    const existing = store.issueReviews[meta.id] || null;
    return {
      mode: 'ISSUE_PANEL',
      accountId: 'local-preview-reviewer',
      cloudId: 'local-preview',
      siteUrl: 'https://preview.atlassian.net',
      issueLookup: existing
        ? { ok: true, exists: true, record: existing, issue: meta }
        : { ok: true, exists: false, issue: meta },
      dependencyContext: simDependencyContext(meta.key),
      workOrderContext: existing ? null : simWorkOrderContext(meta),
      sampleReview: null,
      recentIssueReviews: [],
      presets: SAMPLE_PRESETS.map((p) => ({
        presetId: p.presetId,
        label: p.label,
        description: p.description,
      })),
      runtimeOrigin: 'LOCAL_PREVIEW_SIMULATOR',
    };
  }

  return {
    mode: 'GLOBAL_WORKBENCH',
    accountId: 'local-preview-reviewer',
    cloudId: 'local-preview',
    siteUrl: 'https://preview.atlassian.net',
    issueLookup: null,
    dependencyContext: null,
    workOrderContext: null,
    sampleReview: store.sampleReview,
    recentIssueReviews: Object.values(store.issueReviews).sort((a, b) =>
      b.updatedAtIso.localeCompare(a.updatedAtIso),
    ),
    presets: SAMPLE_PRESETS.map((p) => ({
      presetId: p.presetId,
      label: p.label,
      description: p.description,
    })),
    runtimeOrigin: 'LOCAL_PREVIEW_SIMULATOR',
  };
}

export async function createOrOpenSampleReview(options?: {
  reset?: boolean;
  presetId?: string;
}): Promise<{ ok: true; record: StoredReviewRecord }> {
  const bridge = await getForgeBridge();
  if (bridge) {
    return bridge.invoke('createOrOpenSampleReview', options || {});
  }
  const store = loadSimStore();
  if (store.sampleReview && !options?.reset) {
    return { ok: true, record: store.sampleReview };
  }
  const preset = SAMPLE_PRESETS.find((p) => p.presetId === options?.presetId)?.input || PRIMARY_SAMPLE_INPUT;
  const cloned = JSON.parse(JSON.stringify(preset)) as MeterEvaluationInput;
  const rec = buildRecord({ kind: 'SAMPLE_SANDBOX', input: cloned });
  store.sampleReview = rec;
  saveSimStore(store);
  return { ok: true, record: rec };
}

export async function updateSampleReview(
  input: MeterEvaluationInput,
): Promise<{ ok: true; record: StoredReviewRecord } | { ok: false; error: string }> {
  const bridge = await getForgeBridge();
  if (bridge) {
    return bridge.invoke('updateSampleReview', { input });
  }
  const store = loadSimStore();
  const prev = store.sampleReview;
  const rec = buildRecord({
    kind: 'SAMPLE_SANDBOX',
    input: { ...input, reviewId: prev?.reviewId || 'SAMPLE-NM-402' },
    previous: prev,
  });
  store.sampleReview = rec;
  saveSimStore(store);
  return { ok: true, record: rec };
}

export async function openIssueReview(issueIdOrKey: string): Promise<{
  ok: boolean;
  issueLookup: BootstrapResponse['issueLookup'];
  dependencyContext: DependencyContextReport;
  workOrderContext?: WorkOrderExtraction | null;
}> {
  const bridge = await getForgeBridge();
  if (bridge) {
    return bridge.invoke('openIssueReview', { issueIdOrKey });
  }
  const store = loadSimStore();
  const normalized = issueIdOrKey.trim().toUpperCase();
  const meta = Object.values(store.issueMeta).find((m) => m.key.toUpperCase() === normalized || m.id === normalized);
  if (!meta) {
    return {
      ok: false,
      issueLookup: {
        ok: false,
        status: 404,
        error: `Local simulator knows GRID-42. Enter GRID-42 or deploy to Jira Cloud to query any live issue.`,
      },
      dependencyContext: {
        availability: 'UNAVAILABLE',
        note: 'Issue not found in local simulator.',
        dependencies: [],
      },
    };
  }
  const existing = store.issueReviews[meta.id] || null;
  return {
    ok: true,
    issueLookup: existing
      ? { ok: true, exists: true, record: existing, issue: meta }
      : { ok: true, exists: false, issue: meta },
    dependencyContext: simDependencyContext(meta.key),
    workOrderContext: existing ? null : simWorkOrderContext(meta),
  };
}

function simWorkOrderContext(meta: JiraIssueSnapshot): WorkOrderExtraction {
  return extractWorkOrderContext({
    summary: meta.summary,
    descriptionText:
      'Authorized field cutover for NMI-4102938471 / MTR-8842. Outgoing register: REG-A1. Incoming register: REG-B2.\n' +
      'Authorized work-order cutover timestamp: 2026-12-10T10:00:00Z.\n' +
      'Proposed standing-data register effective timestamp (MDM change request CR-7731): 2026-12-10T10:30:00Z.',
    intervalsCsv: {
      attachmentId: 'sim-attachment',
      filename: 'MTR-8842_interval_reads.csv',
      csvText: formatIntervalsAsCsv(PRIMARY_SAMPLE_INPUT.intervals),
    },
    attachmentNote: 'Interval readings loaded from attachment MTR-8842_interval_reads.csv.',
  });
}

/** Opens a Jira issue search for the given JQL (new tab inside Jira). */
export async function openJiraSearch(jql: string): Promise<void> {
  const path = `/issues/?jql=${encodeURIComponent(jql)}`;
  const bridge = await getForgeBridge();
  if (bridge) {
    await bridge.router.open(path);
    return;
  }
  window.open(`https://preview.atlassian.net${path}`, '_blank', 'noopener');
}

export async function saveIssueReview(params: {
  issueIdOrKey: string;
  input: Omit<MeterEvaluationInput, 'reviewId'>;
}): Promise<
  | { ok: true; record: StoredReviewRecord; issue: JiraIssueSnapshot; dependencyContext: DependencyContextReport }
  | { ok: false; error: string }
> {
  const bridge = await getForgeBridge();
  if (bridge) {
    return bridge.invoke('saveIssueReview', params);
  }
  const store = loadSimStore();
  const normalized = params.issueIdOrKey.trim().toUpperCase();
  const meta =
    Object.values(store.issueMeta).find((m) => m.key.toUpperCase() === normalized || m.id === normalized) ||
    defaultSimIssues()['10042'];
  const prev = store.issueReviews[meta.id] || null;
  const rec = buildRecord({
    kind: 'JIRA_ISSUE',
    input: { ...params.input, reviewId: `JIRA-${meta.id}` },
    previous: prev,
    issue: meta,
    sourceState: 'FRESH',
  });
  store.issueReviews[meta.id] = rec;
  saveSimStore(store);
  return {
    ok: true,
    record: rec,
    issue: meta,
    dependencyContext: simDependencyContext(meta.key),
  };
}
export async function recheckIssueReview(issueIdOrKey: string) {
  const bridge = await getForgeBridge();
  if (bridge) {
    return bridge.invoke<{
      ok: boolean;
      record?: StoredReviewRecord;
      issue?: JiraIssueSnapshot;
      dependencyContext?: DependencyContextReport;
      error?: string;
      contextReread?: boolean;
      reverifyNote?: string | null;
      missingFromWorkOrder?: string[];
      csvErrors?: string[];
      inputChanges?: Array<{ field: string; label: string; from: string; to: string; source: string; evidence: string }>;
    }>('recheckIssueReview', { issueIdOrKey });
  }
  const store = loadSimStore();
  const meta =
    Object.values(store.issueMeta).find(
      (m) => m.key.toUpperCase() === issueIdOrKey.trim().toUpperCase() || m.id === issueIdOrKey.trim(),
    ) || defaultSimIssues()['10042'];
  const prev = store.issueReviews[meta.id];
  if (!prev) {
    return { ok: false, error: `No review found for ${meta.key}` };
  }
  const rec = buildRecord({
    kind: 'JIRA_ISSUE',
    input: prev.input,
    previous: prev,
    issue: meta,
    sourceState: 'FRESH',
  });
  store.issueReviews[meta.id] = rec;
  saveSimStore(store);
  return { ok: true, record: rec, issue: meta, dependencyContext: simDependencyContext(meta.key) };
}

export async function postIssueComment(
  issueIdOrKey: string,
): Promise<{ ok: true; commentId: string; record: StoredReviewRecord } | { ok: false; error: string }> {
  const bridge = await getForgeBridge();
  if (bridge) {
    return bridge.invoke('postIssueComment', { issueIdOrKey });
  }
  const store = loadSimStore();
  const meta =
    Object.values(store.issueMeta).find(
      (m) => m.key.toUpperCase() === issueIdOrKey.trim().toUpperCase() || m.id === issueIdOrKey.trim(),
    ) || defaultSimIssues()['10042'];
  const prev = store.issueReviews[meta.id];
  if (!prev) {
    return { ok: false, error: `Save a review on ${meta.key} before posting an evidence note.` };
  }
  if (prev.sourceState === 'STALE_SOURCE_UPDATED' || prev.sourceState === 'SOURCE_DELETED') {
    return {
      ok: false,
      error: `Cannot post verification evidence for ${meta.key} while the review is stale. Re-verify against Jira first.`,
    };
  }
  const now = new Date().toISOString();
  const next: StoredReviewRecord = {
    ...prev,
    lastCommentId: `sim-comment-${Date.now()}`,
    lastCommentAtIso: now,
    updatedAtIso: now,
  };
  store.issueReviews[meta.id] = next;
  saveSimStore(store);
  return { ok: true, commentId: next.lastCommentId!, record: next };
}

export async function parseCsvPreview(csvText: string) {
  const bridge = await getForgeBridge();
  if (bridge) {
    return bridge.invoke<{ ok: boolean; intervals: MeterEvaluationInput['intervals']; errors: string[] }>(
      'parseCsvPreview',
      { csvText },
    );
  }
  return parseIntervalCsv(csvText);
}
