import { gzipSync, gunzipSync } from 'node:zlib';

// KVS has a 240 KiB raw value limit. Keep small reviews in their legacy shape.
// Many five-minute readings have similar field names and compress very well.
const PACK_AT_BYTES = 96 * 1024;
const MAX_STORED_BYTES = 224 * 1024;
const MAX_UNPACKED_BYTES = 2 * 1024 * 1024;
const ENCODING = 'metertrace-json-gzip-1';

interface Envelope {
  encoding: typeof ENCODING;
  body: string;
}

export function encodeRecord(record: unknown): unknown {
  const raw = Buffer.from(JSON.stringify(record), 'utf8');
  if (raw.byteLength < PACK_AT_BYTES) return record;
  if (raw.byteLength > MAX_UNPACKED_BYTES) throw new Error('Review exceeds the replay budget.');
  const packed: Envelope = { encoding: ENCODING, body: gzipSync(raw).toString('base64') };
  if (Buffer.byteLength(JSON.stringify(packed)) > MAX_STORED_BYTES) {
    throw new Error('Review too large for storage. Use a smaller cutover window.');
  }
  return packed;
}

export function decodeRecord<T>(value: unknown): T {
  const envelope = value as Envelope | null;
  if (envelope?.encoding !== ENCODING) return value as T;
  const raw = gunzipSync(Buffer.from(envelope.body, 'base64'), { maxOutputLength: MAX_UNPACKED_BYTES });
  return JSON.parse(raw.toString('utf8')) as T;
}
