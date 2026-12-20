import { evaluateMeterChange, type MeterEvaluationInput } from '../../../src/domain/meterReplayEngine';
import { PRIMARY_SAMPLE_INPUT, SAMPLE_PRESETS } from '../../../src/domain/sampleData';
import type {
  BootstrapResponse,
  DependencyContextReport,
  IssueLookupResponse,
  StoredReviewRecord,
  WorkOrderExtraction,
} from '../types';

type Bundle = {
  record: StoredReviewRecord;
  dependencyContext?: DependencyContextReport;
  reverifyNote?: string;
  commentId?: string;
};
interface Lookup {
  issueLookup: IssueLookupResponse;
  workOrderContext: WorkOrderExtraction | null;
  dependencyContext: DependencyContextReport | null;
}
type Write = ({ ok: true } & Bundle) | { ok: false; error: string };

// Build-time choice. The hosted Forge bundle never selects a simulator on a slow bridge,
// missing identity, consent failure or Jira error.
export const offline = import.meta.env.MODE === 'demo' || import.meta.env.DEV;

export function sampleSnapshot(
  input: MeterEvaluationInput,
  before?: StoredReviewRecord,
): StoredReviewRecord {
  const now = new Date().toISOString();
  const ev = evaluateMeterChange(input, before?.latestEvaluation);
  const revisionNumber = (before?.revisions[0]?.revisionNumber ?? 0) + 1;
  return {
    reviewId: input.reviewId,
    kind: 'SAMPLE_SANDBOX',
    ownerAccountId: before?.ownerAccountId || 'sandbox',
    jiraIssueId: null,
    jiraIssueKey: null,
    jiraIssueSummary: null,
    jiraIssueStatus: null,
    sourceIssueUpdatedAt: null,
    sourceState: 'SAMPLE_SANDBOX',
    staleReason: null,
    staleDetectedAtIso: null,
    input,
    latestEvaluation: ev,
    revisions: [
      {
        revisionNumber,
        evaluatedAtIso: now,
        actorAccountId: 'sandbox',
        status: ev.status,
        authorizedCutoverIso: input.authorizedCutoverIso,
        proposedCutoverIso: input.proposedCutoverIso,
        misassignedIntervalCount: ev.misassignedIntervalCount,
        misassignedWh: ev.misassignedWh,
        totalEnergyDeltaWh: ev.totalEnergyDeltaWh,
        changedIntervalCount: ev.changedIntervalCount,
        inputDigest: ev.inputDigest,
        summaryHeadline: ev.summaryHeadline,
        sourceIssueUpdatedAt: null,
      },
      ...(before?.revisions || []),
    ].slice(0, 25),
    lastCommentId: null,
    lastCommentAtIso: null,
    createdAtIso: before?.createdAtIso || now,
    updatedAtIso: now,
  };
}

async function hosted<T>(name: string, payload?: Record<string, unknown>): Promise<T> {
  if (offline) throw new Error('Open MeterTrace in Jira to read or change a work order.');
  const bridge = await import('@forge/bridge');
  return bridge.invoke<T>(name, payload);
}

async function write(name: string, payload: Record<string, unknown>): Promise<Bundle> {
  const response = await hosted<Write>(name, payload);
  if (!response.ok)
    throw new Error(response.error || 'Verification unavailable. Reload this work order.');
  return response;
}

export async function bootstrapApp(): Promise<BootstrapResponse> {
  if (offline)
    return {
      mode: 'GLOBAL_WORKBENCH',
      accountId: 'offline',
      cloudId: null,
      siteUrl: null,
      issueLookup: null,
      dependencyContext: null,
      workOrderContext: null,
      // The standalone replay opens the same evidence used in the film. Only
      // known sample IDs can select a different case. No Jira data is loaded.
      sampleReview: sampleSnapshot(
        SAMPLE_PRESETS.find((p) => p.presetId === (window.location.hash.slice(1) || 'field-ticket'))
          ?.input ?? PRIMARY_SAMPLE_INPUT,
      ),
      recentIssueReviews: [],
      presets: SAMPLE_PRESETS.map(({ presetId, label, description }) => ({
        presetId,
        label,
        description,
      })),
      runtimeOrigin: 'OFFLINE_SAMPLE',
    };
  const data = await hosted<BootstrapResponse>('getContextBootstrap');
  if (!data?.accountId || !['ISSUE_PANEL', 'GLOBAL_WORKBENCH'].includes(data.mode))
    throw new Error('Missing Jira session. Reopen the app from Jira.');
  if (data.mode === 'ISSUE_PANEL' && !data.issueLookup)
    throw new Error('No issue context. Reload the work order.');
  return { ...data, runtimeOrigin: 'FORGE_BRIDGE' };
}

export async function loadPreset(presetId: string) {
  if (offline) {
    const preset = SAMPLE_PRESETS.find((p) => p.presetId === presetId);
    if (!preset) throw new Error('Unknown sample.');
    return sampleSnapshot(preset.input);
  }
  return (await write('createOrOpenSampleReview', { reset: true, presetId })).record;
}
export async function updateSample(input: MeterEvaluationInput, before: StoredReviewRecord) {
  if (before.kind !== 'SAMPLE_SANDBOX') throw new Error('This is a Jira work order. Re-verify in Jira.');
  if (offline) return sampleSnapshot(input, before);
  return (await write('updateSampleReview', { input })).record;
}
export const openIssueReview = (issueIdOrKey: string) =>
  hosted<Lookup>('openIssueReview', { issueIdOrKey });
export const bindIssue = (issueIdOrKey: string, displayedFingerprint: string) =>
  write('saveIssueReview', { issueIdOrKey, displayedFingerprint });
export const recheckIssue = (issueIdOrKey: string) => write('recheckIssueReview', { issueIdOrKey });
export const postComment = (issueIdOrKey: string) => write('postIssueComment', { issueIdOrKey });
export async function openJira(path: string) {
  if (offline || !/^\/(issues\/\?jql=|browse\/[A-Z0-9_]+-\d+$)/i.test(path))
    throw new Error('Open this action from Jira.');
  const { router } = await import('@forge/bridge');
  await router.open(path);
}
