// The one switch between the pipeline and the app. The pipeline writes an
// edition and its provenance to files named by their own digest, which are
// never rewritten, then replaces `data/editions/manifest.json` in one rename.
// The app reads the manifest, checks the digest of the file it names, and
// validates the edition. Nothing else in `data/editions/` is read by the app.

export const MANIFEST_SCHEMA = 2;

export interface FileRef {
  file: string; // path relative to data/editions/, e.g. "archive/2026-12-06/3fa9c1….json"
  sha256: string; // hex digest of the file's bytes
}

export interface Published {
  date: string; // YYYY-MM-DD
  number: number;
  runId: string;
  generatedAt: string; // ISO 8601
  edition: FileRef;
  provenance: FileRef;
}

export interface Manifest extends Published {
  schema: typeof MANIFEST_SCHEMA;
  /** Earlier editions, newest first, at most 30. The app falls back to these if the current file is damaged. */
  previous: Published[];
}

const HEX = /^[0-9a-f]{64}$/;
const SAFE = /^archive\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.json$/;

function refProblems(r: any, path: string): string[] {
  if (typeof r !== 'object' || r === null) return [`${path}: missing`];
  const out: string[] = [];
  if (typeof r.file !== 'string' || !SAFE.test(r.file) || r.file.includes('..')) out.push(`${path}.file: must be a file under archive/`);
  if (typeof r.sha256 !== 'string' || !HEX.test(r.sha256)) out.push(`${path}.sha256: must be a sha256 digest`);
  return out;
}

function publishedProblems(p: any, path: string): string[] {
  if (typeof p !== 'object' || p === null) return [`${path}: not an object`];
  const out: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date ?? '')) out.push(`${path}.date: must be YYYY-MM-DD`);
  if (!Number.isInteger(p.number) || p.number < 1) out.push(`${path}.number: must be a positive integer`);
  if (typeof p.runId !== 'string' || !p.runId) out.push(`${path}.runId: missing`);
  if (typeof p.generatedAt !== 'string' || Number.isNaN(Date.parse(p.generatedAt))) out.push(`${path}.generatedAt: must be an ISO date`);
  out.push(...refProblems(p.edition, `${path}.edition`), ...refProblems(p.provenance, `${path}.provenance`));
  return out;
}

/** Returns a list of problems. An empty list means the manifest is valid. */
export function validateManifest(m: any): string[] {
  if (typeof m !== 'object' || m === null) return ['manifest: not an object'];
  const out: string[] = [];
  if (m.schema !== MANIFEST_SCHEMA) out.push(`manifest.schema: must be ${MANIFEST_SCHEMA}`);
  out.push(...publishedProblems(m, 'manifest'));
  if (!Array.isArray(m.previous)) out.push('manifest.previous: must be an array');
  else m.previous.forEach((p: any, i: number) => out.push(...publishedProblems(p, `manifest.previous[${i}]`)));
  return out;
}
