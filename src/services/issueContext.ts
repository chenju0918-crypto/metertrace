import api, { route } from '@forge/api';

export interface RelatedDependencyItem {
  issueKey: string;
  summary: string;
  statusName: string;
  relationship: string;
  source: 'JIRA_ISSUE_LINKS';
}

export interface DependencyContextReport {
  availability: 'VERIFIED' | 'PARTIAL_PERMISSION_FILTERED' | 'UNAVAILABLE';
  note: string;
  dependencies: RelatedDependencyItem[];
}

/**
 * Inspects blocking or related dependencies around a Jira metering work order
 * as the current user. Never claims an empty permission-filtered result proves
 * zero dependencies exist.
 */
export async function inspectIssueDependencyContext(issueIdOrKey: string): Promise<DependencyContextReport> {
  try {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueIdOrKey}?fields=issuelinks`, {
        headers: { Accept: 'application/json' },
      });

    if (!res.ok) {
      return {
        availability: 'UNAVAILABLE',
        note: `Issue link context could not be read (HTTP ${res.status}).`,
        dependencies: [],
      };
    }

    const json = (await res.json()) as {
      fields?: {
        issuelinks?: Array<{
          type?: { inward?: string; outward?: string; name?: string };
          inwardIssue?: { key?: string; fields?: { summary?: string; status?: { name?: string } } };
          outwardIssue?: { key?: string; fields?: { summary?: string; status?: { name?: string } } };
        }>;
      };
    };

    const links = json.fields?.issuelinks || [];
    const dependencies: RelatedDependencyItem[] = [];

    for (const link of links) {
      if (link.inwardIssue?.key) {
        dependencies.push({
          issueKey: link.inwardIssue.key,
          summary: link.inwardIssue.fields?.summary || 'Summary unavailable',
          statusName: link.inwardIssue.fields?.status?.name || 'Unknown',
          relationship: link.type?.inward || link.type?.name || 'Related',
          source: 'JIRA_ISSUE_LINKS',
        });
      }
      if (link.outwardIssue?.key) {
        dependencies.push({
          issueKey: link.outwardIssue.key,
          summary: link.outwardIssue.fields?.summary || 'Summary unavailable',
          statusName: link.outwardIssue.fields?.status?.name || 'Unknown',
          relationship: link.type?.outward || link.type?.name || 'Related',
          source: 'JIRA_ISSUE_LINKS',
        });
      }
    }

    if (dependencies.length === 0) {
      return {
        availability: 'PARTIAL_PERMISSION_FILTERED',
        note: 'No visible Jira issue links returned for your account. Hidden or cross-project restricted links cannot be ruled out.',
        dependencies: [],
      };
    }

    return {
      availability: 'VERIFIED',
      note: `Found ${dependencies.length} linked Jira dependency item${dependencies.length === 1 ? '' : 's'} visible to your account.`,
      dependencies,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return {
      availability: 'UNAVAILABLE',
      note: `Dependency lookup error: ${message}`,
      dependencies: [],
    };
  }
}
