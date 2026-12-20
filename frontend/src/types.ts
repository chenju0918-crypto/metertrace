import {
  MeterEvaluationInput,
  MeterEvaluationResult,
  ReviewStatus,
} from '../../src/domain/meterReplayEngine';
import type { InputChange } from '../../src/domain/reverify';
import type { WorkOrderExtraction } from '../../src/domain/workOrderExtractor';

export type { InputChange, WorkOrderExtraction };

export type ReviewSourceState = 'SAMPLE_SANDBOX' | 'FRESH' | 'STALE_SOURCE_UPDATED' | 'SOURCE_DELETED';

export interface ReviewRevisionEntry {
  revisionNumber: number;
  evaluatedAtIso: string;
  actorAccountId: string;
  status: ReviewStatus;
  authorizedCutoverIso: string | null;
  proposedCutoverIso: string | null;
  misassignedIntervalCount: number;
  misassignedWh: number;
  totalEnergyDeltaWh: number;
  changedIntervalCount: number;
  inputDigest: string;
  summaryHeadline: string;
  sourceIssueUpdatedAt: string | null;
  inputChangesFromJira?: InputChange[];
}

export interface StoredReviewRecord {
  reviewId: string;
  kind: 'SAMPLE_SANDBOX' | 'JIRA_ISSUE';
  ownerAccountId: string;
  jiraIssueId: string | null;
  jiraIssueKey: string | null;
  jiraIssueSummary: string | null;
  jiraIssueStatus: string | null;
  sourceIssueUpdatedAt: string | null;
  sourceMaterialFingerprint?: string | null;
  sourceFile?: string;
  indexWarning?: string;
  sourceState: ReviewSourceState;
  staleReason: string | null;
  staleDetectedAtIso: string | null;
  input: MeterEvaluationInput;
  latestEvaluation: MeterEvaluationResult;
  revisions: ReviewRevisionEntry[];
  lastCommentId: string | null;
  lastCommentAtIso: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface JiraIssueSnapshot {
  id: string;
  key: string;
  summary: string;
  statusName: string;
  updated: string;
  materialFingerprint?: string;
}

export interface DependencyContextReport {
  availability: 'VERIFIED' | 'PARTIAL_PERMISSION_FILTERED' | 'UNAVAILABLE';
  note: string;
  dependencies: Array<{
    issueKey: string;
    summary: string;
    statusName: string;
    relationship: string;
    source: 'JIRA_ISSUE_LINKS';
  }>;
}

export interface PresetSummary {
  presetId: string;
  label: string;
  description: string;
}

export type IssueLookupResponse =
  | { ok: true; exists: true; record: StoredReviewRecord; issue: JiraIssueSnapshot }
  | { ok: true; exists: false; issue: JiraIssueSnapshot }
  | { ok: false; status: number; error: string };

export interface RecentReview {
  reviewId: string;
  jiraIssueId: string | null;
  jiraIssueKey: string | null;
  jiraIssueSummary: string | null;
  updatedAtIso: string;
  sourceState: ReviewSourceState;
  status: ReviewStatus;
  misassignedWh: number | null;
}

export interface BootstrapResponse {
  mode: 'GLOBAL_WORKBENCH' | 'ISSUE_PANEL';
  accountId: string;
  cloudId: string | null;
  siteUrl: string | null;
  issueLookup: IssueLookupResponse | null;
  dependencyContext: DependencyContextReport | null;
  workOrderContext: WorkOrderExtraction | null;
  sampleReview: StoredReviewRecord | null;
  recentIssueReviews: RecentReview[];
  presets: PresetSummary[];
  runtimeOrigin: 'FORGE_BRIDGE' | 'OFFLINE_SAMPLE';
}
