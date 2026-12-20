import { computeMaterialFingerprint } from '../domain/materialChange';
import api, { route } from '@forge/api';
import {
  adfToPlainText,
  extractWorkOrderContext,
  pickIntervalCsvAttachment,
  WorkOrderExtraction,
} from '../domain/workOrderExtractor';
import { RELEASE_GATE_PROPERTY_KEY, ReleaseGateProperty } from '../domain/releaseGate';

/**
 * Reads the Jira work order as the current user and extracts MeterTrace inputs
 * (meter, registers, cutover timestamps, interval CSV attachment) with provenance.
 */
export async function readWorkOrderContextAsUser(
  issueIdOrKey: string,
): Promise<WorkOrderExtraction | null> {
  try {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueIdOrKey}?fields=summary,description,attachment`, {
        headers: { Accept: 'application/json' },
      });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      fields?: {
        summary?: string;
        description?: unknown;
        attachment?: Array<{ id?: string; filename?: string; mimeType?: string; size?: number }>;
      };
    };

    let intervalsCsv: WorkOrderExtraction['intervalsCsv'] = null;
    let attachmentNote: string | null = null;
    let attachmentError: string | null = null;
    if (typeof json.fields?.summary !== 'string' || !Array.isArray(json.fields?.attachment)) {
      return null;
    }
    const picked = pickIntervalCsvAttachment(json.fields?.attachment || []);

    if (picked && 'skippedReason' in picked) {
      attachmentNote = picked.skippedReason;
      attachmentError = picked.skippedReason;
    } else if (picked) {
      const contentRes = await api
        .asUser()
        .requestJira(route`/rest/api/3/attachment/content/${picked.id}?redirect=false`, {
          headers: { Accept: '*/*' },
        });
      if (contentRes.ok) {
        const csvText = await contentRes.text();
        intervalsCsv = { attachmentId: picked.id, filename: picked.filename, csvText };
        attachmentNote = `Interval readings loaded from attachment ${picked.filename}.`;
      } else {
        attachmentNote = `Attachment ${picked.filename} could not be read (HTTP ${contentRes.status}).`;
        attachmentError = attachmentNote;
      }
    }

    const extracted = extractWorkOrderContext({
      summary: json.fields?.summary || '',
      descriptionText: adfToPlainText(json.fields?.description),
      intervalsCsv,
      attachmentNote,
      attachmentError,
    });
    extracted.materialFingerprint = computeMaterialFingerprint({
      summary: json.fields?.summary || '',
      descriptionText: adfToPlainText(json.fields?.description),
      attachments: json.fields?.attachment || [],
    });
    return extracted;
  } catch {
    return null;
  }
}

/**
 * Publishes the settlement release gate to a JQL-indexed issue property.
 * Written as the app so the write is flagged selfGenerated and never trips our own
 * staleness trigger.
 */
export async function publishReleaseGateProperty(
  issueId: string,
  property: ReleaseGateProperty,
): Promise<boolean> {
  try {
    const response = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${issueId}/properties/${RELEASE_GATE_PROPERTY_KEY}`, {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(property),
      });
    return response.ok;
  } catch {
    return false;
  }
}
