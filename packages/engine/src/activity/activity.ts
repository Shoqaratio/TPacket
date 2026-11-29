/**
 * `.netactivity` bundles (schemaVersion 1).
 *
 * The engine stays dependency-free: it works on a flat map of UTF-8 text files
 * (`{ path: content }`). Zipping/unzipping is done by the caller (e.g. fflate in the web app).
 *
 * Layout:
 *   activity.json          manifest (title, statement, objectives, settings…)
 *   initial.tpacket  starting topology given to students
 *   rubric.json     grading rubric (see grading/grader.ts)
 *   solutions/<name>.tpacket  one or more reference solutions (must obtain full marks)
 */
import { grade, validateRubric, type GradeReport, type Rubric } from '../grading/grader';
import { validateProject } from '../model/project';
import type { ProjectDoc } from '../model/types';

export const ACTIVITY_FORMAT = 'netactivity';
export const ACTIVITY_SCHEMA_VERSION = 1;

const LIMITS = { files: 32, solutions: 10, fileBytes: 4 * 1024 * 1024, text: 20_000, objectives: 50 };

export interface ActivitySettings {
  /** Whether the AI tutor may be used during the activity (default true). */
  tutor?: boolean;
  /** Optional time limit, in minutes. */
  timeLimitMinutes?: number;
  /** Optional maximum number of graded submissions. */
  maxAttempts?: number;
}

export interface ActivityManifest {
  format: typeof ACTIVITY_FORMAT;
  schemaVersion: typeof ACTIVITY_SCHEMA_VERSION;
  title: string;
  /** Statement shown to students (Markdown). */
  statement: string;
  kind?: 'exercise' | 'incident';
  locale?: string;
  objectives?: string[];
  settings?: ActivitySettings;
  /** Criterion id → skill id. */
  skillMap?: Record<string, string>;
}

export interface Activity {
  manifest: ActivityManifest;
  initial: ProjectDoc;
  rubric: Rubric;
  solutions: { name: string; project: ProjectDoc }[];
}

export type ActivityFiles = Record<string, string>;

const SOLUTION_RE = /^solutions\/([A-Za-z0-9][A-Za-z0-9 _.-]{0,63})\.tpacket$/;
const FIXED = new Set(['activity.json', 'initial.tpacket', 'rubric.json']);

function fail(msg: string): never {
  throw new Error(`Invalid activity: ${msg}`);
}

function isStr(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max;
}

function parseJson(files: ActivityFiles, path: string): unknown {
  const text = files[path];
  if (text === undefined) fail(`missing ${path}`);
  try {
    return JSON.parse(text);
  } catch {
    fail(`${path} is not valid JSON`);
  }
}

export function validateManifest(input: unknown): ActivityManifest {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) fail('activity.json must be an object');
  const m = input as Record<string, unknown>;
  if (m.format !== ACTIVITY_FORMAT) fail('wrong format');
  if (m.schemaVersion !== ACTIVITY_SCHEMA_VERSION) fail(`unsupported schemaVersion ${String(m.schemaVersion)}`);
  if (!isStr(m.title, 200) || !m.title.trim()) fail('title is required (max 200 chars)');
  if (!isStr(m.statement, LIMITS.text)) fail(`statement must be a string (max ${LIMITS.text} chars)`);
  if (m.kind !== undefined && m.kind !== 'exercise' && m.kind !== 'incident') fail('kind must be "exercise" or "incident"');
  if (m.locale !== undefined && !(isStr(m.locale, 16) && /^[a-z]{2}(-[A-Z]{2})?$/.test(m.locale))) fail('invalid locale');
  if (m.objectives !== undefined) {
    if (!Array.isArray(m.objectives) || m.objectives.length > LIMITS.objectives || m.objectives.some((o) => !isStr(o, 500))) {
      fail('objectives must be a list of short strings');
    }
  }
  if (m.settings !== undefined) {
    const s = m.settings as Record<string, unknown>;
    if (typeof s !== 'object' || s === null || Array.isArray(s)) fail('settings must be an object');
    if (s.tutor !== undefined && typeof s.tutor !== 'boolean') fail('settings.tutor must be a boolean');
    for (const k of ['timeLimitMinutes', 'maxAttempts'] as const) {
      const v = s[k];
      if (v !== undefined && !(Number.isInteger(v) && (v as number) > 0 && (v as number) <= 10_000)) fail(`settings.${k} must be a positive integer`);
    }
  }
  if (m.skillMap !== undefined) {
    const sm = m.skillMap as Record<string, unknown>;
    if (typeof sm !== 'object' || sm === null || Array.isArray(sm) || Object.values(sm).some((v) => !isStr(v, 100))) fail('skillMap must map ids to strings');
  }
  return m as unknown as ActivityManifest;
}

/** Parses and validates a bundle. Unknown or unsafe paths are rejected. */
export function unpackActivity(files: ActivityFiles): Activity {
  const paths = Object.keys(files);
  if (paths.length > LIMITS.files) fail(`too many files (max ${LIMITS.files})`);
  for (const p of paths) {
    if (p.startsWith('/') || p.includes('\\') || p.split('/').some((s) => s === '..' || s === '.' || s === '')) fail(`unsafe path ${p}`);
    if (!FIXED.has(p) && !SOLUTION_RE.test(p)) fail(`unexpected file ${p}`);
    if (typeof files[p] !== 'string' || files[p]!.length > LIMITS.fileBytes) fail(`${p} is too large`);
  }
  const manifest = validateManifest(parseJson(files, 'activity.json'));
  let initial: ProjectDoc;
  let rubric: Rubric;
  try {
    initial = validateProject(parseJson(files, 'initial.tpacket') as never);
  } catch (e) {
    fail(`initial.tpacket: ${(e as Error).message}`);
  }
  try {
    rubric = validateRubric(parseJson(files, 'rubric.json'));
  } catch (e) {
    fail(`rubric.json: ${(e as Error).message}`);
  }
  if (manifest.skillMap) {
    const ids = new Set(rubric.criteria.map((c) => c.id));
    const unknown = Object.keys(manifest.skillMap).filter((id) => !ids.has(id));
    if (unknown.length) fail(`skillMap references unknown criteria: ${unknown.join(', ')}`);
  }
  const solutions: Activity['solutions'] = [];
  for (const p of paths.sort()) {
    const m = SOLUTION_RE.exec(p);
    if (!m) continue;
    try {
      solutions.push({ name: m[1]!, project: validateProject(parseJson(files, p) as never) });
    } catch (e) {
      fail(`${p}: ${(e as Error).message}`);
    }
  }
  if (solutions.length > LIMITS.solutions) fail(`too many solutions (max ${LIMITS.solutions})`);
  return { manifest, initial, rubric, solutions };
}

/** Serialises an activity to a flat file map (ready to be zipped). */
export function packActivity(activity: Activity): ActivityFiles {
  const files: ActivityFiles = {
    'activity.json': JSON.stringify(activity.manifest, null, 2),
    'initial.tpacket': JSON.stringify(activity.initial),
    'rubric.json': JSON.stringify(activity.rubric, null, 2),
  };
  const seen = new Set<string>();
  for (const s of activity.solutions) {
    const path = `solutions/${s.name}.tpacket`;
    if (!SOLUTION_RE.test(path)) fail(`invalid solution name ${s.name}`);
    if (seen.has(path)) fail(`duplicate solution name ${s.name}`);
    seen.add(path);
    files[path] = JSON.stringify(s.project);
  }
  // Round-trip validation: never produce a bundle we would refuse to open.
  unpackActivity(files);
  return files;
}

export interface ActivityCheck {
  ok: boolean;
  /** Blocking, human-readable problems (English). Empty when ok. */
  problems: string[];
  /** Non-blocking remarks (English), e.g. a starting topology that already has full marks. */
  warnings: string[];
  initialReport: GradeReport;
  solutionReports: { name: string; report: GradeReport }[];
}

/**
 * Feasibility check for authors:
 * - at least one reference solution, and every solution obtains full marks;
 * - warning only: the starting topology already has full marks (allowed, e.g. "observe and explain"
 *   activities, but usually a mistake).
 */
export function checkActivity(activity: Activity): ActivityCheck {
  const problems: string[] = [];
  const warnings: string[] = [];
  const { rubric } = activity;
  const initialReport = grade(structuredClone(activity.initial), rubric);
  if (initialReport.completed && initialReport.score >= rubric.maxScore) {
    warnings.push('The initial topology already obtains full marks.');
  }
  if (!activity.solutions.length) problems.push('No reference solution provided.');
  const solutionReports = activity.solutions.map((s) => {
    const report = grade(structuredClone(s.project), rubric);
    if (report.score < rubric.maxScore || !report.completed) {
      const failed = report.results.filter((r) => !r.passed).map((r) => r.id);
      problems.push(`Solution "${s.name}" scores ${report.score}/${rubric.maxScore}${failed.length ? ` (failed: ${failed.join(', ')})` : ''}.`);
    }
    return { name: s.name, report };
  });
  return { ok: problems.length === 0, problems, warnings, initialReport, solutionReports };
}
