// Parse a structured result or a JSON text block. Never execute server text.
export function readObject(result) {
  if (result.isError) throw Error('The tool declined this request.');
  function unpack(item, depth = 0) {
    if (!item || depth > 5) return;
    if (typeof item === 'string') {
      try {
        return unpack(JSON.parse(item), depth + 1);
      } catch {
        return;
      }
    }
    if (typeof item !== 'object') return;
    if (typeof item.inputDigest === 'string' && typeof item.status === 'string') return item;
    for (const field of ['result', 'data', 'output', 'structuredContent', 'text', 'content']) {
      for (const value of Array.isArray(item[field]) ? item[field] : [item[field]]) {
        const hit = unpack(value, depth + 1);
        if (hit) return hit;
      }
    }
  }
  const record = unpack(result);
  if (!record) throw Error('No MeterTrace digest in the response. Save a Jira review first.');
  return record;
}

export function chooseTool(list, key, fields) {
  const normalized = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const matches = list.filter(
    (t) =>
      typeof t.name === 'string' &&
      /^[\w.-]{1,160}$/.test(t.name) &&
      normalized(t.name).endsWith(normalized(key)) &&
      fields.every((field) => t.inputSchema?.properties?.[field]?.type === 'string'),
  );
  if (matches.length !== 1) throw Error('Expected a unique typed MeterTrace action.');
  return matches[0].name;
}

const validStatus = new Set(['PASSED', 'FAILED', 'INSUFFICIENT_EVIDENCE']);
function verifyRecord(record, key) {
  if (
    !record ||
    (key !== 'SAMPLE' && record.jiraIssueKey !== key) ||
    !validStatus.has(record.status) ||
    !/^[a-f0-9]{64}$/.test(record.inputDigest) ||
    (record.status === 'INSUFFICIENT_EVIDENCE'
      ? record.misassignedWh !== null
      : !Number.isSafeInteger(record.misassignedWh) || record.misassignedWh < 0)
  ) {
    throw Error('Unexpected review shape or a different work order.');
  }
}

export function compareProof(key, original, trial, current, testedAt) {
  for (const r of [original, trial, current]) verifyRecord(r, key);
  if (
    !['BLOCKED', 'CLEAR', 'STALE'].includes(original.releaseGate) ||
    !['FRESH', 'SAMPLE_SANDBOX', 'STALE_SOURCE_UPDATED', 'SOURCE_DELETED'].includes(
      original.sourceState,
    ) ||
    (original.revision !== null && !Number.isSafeInteger(original.revision))
  )
    throw Error('No saved gate.');
  if (
    trial.simulationOnly !== true ||
    trial.savedInputDigest !== original.inputDigest ||
    trial.savedReleaseGate !== original.releaseGate ||
    trial.testedProposedCutoverIso !== testedAt ||
    (key !== 'SAMPLE' && trial.requiresReverification !== true)
  ) {
    throw Error('The comparison did not confirm its saved basis.');
  }
  const stable = ['inputDigest', 'sourceState', 'revision', 'releaseGate', 'status', 'misassignedWh'];
  if (stable.some((field) => current[field] !== original[field])) {
    throw Error('The saved review changed between reads. Check the issue and repeat.');
  }
  return {
    saved: {
      gate: original.releaseGate,
      verdict: original.status,
      source: original.sourceState,
      revision: original.revision,
      misassignedWh: original.misassignedWh,
      digestPrefix: original.inputDigest.slice(0, 12),
    },
    whatIf: { simulationOnly: true, verdict: trial.status, misassignedWh: trial.misassignedWh },
    unchangedOnReread: true,
  };
}
