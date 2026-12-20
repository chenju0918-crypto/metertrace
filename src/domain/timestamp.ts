const ISO_WITH_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

export function parseStrictIsoWithOffset(
  raw: string | null | undefined,
):
  | { ok: true; utcMs: number; utcIso: string; rawTrimmed: string }
  | { ok: false; code: 'MISSING_TIMEZONE_OFFSET' | 'INVALID_TIMESTAMP'; reason: string } {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, code: 'INVALID_TIMESTAMP', reason: 'Timestamp is empty.' };
  }
  const trimmed = raw.trim();
  const match = ISO_WITH_OFFSET_RE.exec(trimmed);
  if (!match) {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed) && !/(Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
      return {
        ok: false,
        code: 'MISSING_TIMEZONE_OFFSET',
        reason: `Timestamp "${trimmed}" must include an explicit UTC offset (Z or ±HH:MM).`,
      };
    }
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP',
      reason: `Timestamp "${trimmed}" is not a valid ISO-8601 date-time with explicit offset.`,
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const tz = match[8];

  // Validate calendar bounds (rejects 2026-02-30 etc.)
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    probe.getUTCHours() !== hour ||
    probe.getUTCMinutes() !== minute ||
    probe.getUTCSeconds() !== second
  ) {
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP',
      reason: `Timestamp "${trimmed}" contains an out-of-range calendar or clock component.`,
    };
  }

  if (tz !== 'Z') {
    const tzHours = Number(tz.slice(1, 3));
    const tzMins = Number(tz.slice(4, 6));
    if (tzHours > 14 || tzMins > 59 || (tzHours === 14 && tzMins > 0)) {
      return {
        ok: false,
        code: 'INVALID_TIMESTAMP',
        reason: `Timestamp "${trimmed}" has an invalid timezone offset "${tz}".`,
      };
    }
  }

  const utcMs = Date.parse(trimmed);
  if (!Number.isFinite(utcMs)) {
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP',
      reason: `Timestamp "${trimmed}" could not be parsed.`,
    };
  }

  return {
    ok: true,
    utcMs,
    utcIso: new Date(utcMs).toISOString(),
    rawTrimmed: trimmed,
  };
}
