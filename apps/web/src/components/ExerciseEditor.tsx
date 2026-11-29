import * as Dialog from '@radix-ui/react-dialog';
import { CRITERION_TYPES, type Activity, type ActivityCheck, type Criterion, type GradeReport, type ProjectDoc } from '@tpacket/engine';
import { Download, Plus, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { activityFromZip, activityToZip, MAX_ARCHIVE_BYTES } from '../activityFile';
import { api } from '../api';
import { useT } from '../i18n';
import { downloadFile } from '../projects';
import { sim, useSim } from '../sim/client';
import { newLocalId, storage, type StoredProject } from '../storage';
import { useUi } from '../store';

type Field = { key: string; kind: 'device' | 'text' | 'number' | 'select'; options?: string[] };

/** Fields of each criterion type, so teachers never write JSON. */
const FIELDS: Record<string, Field[]> = {
  device_exists: [{ key: 'device', kind: 'device' }, { key: 'model', kind: 'text' }],
  device_count: [{ key: 'kind', kind: 'select', options: ['', 'router', 'switch', 'l3switch', 'host', 'hub', 'ap'] }, { key: 'min', kind: 'number' }, { key: 'max', kind: 'number' }],
  link_exists: [{ key: 'a', kind: 'device' }, { key: 'b', kind: 'device' }],
  hostname: [{ key: 'device', kind: 'device' }, { key: 'expected', kind: 'text' }],
  interface_address: [{ key: 'device', kind: 'device' }, { key: 'interface', kind: 'text' }, { key: 'expected', kind: 'text' }],
  interface_up: [{ key: 'device', kind: 'device' }, { key: 'interface', kind: 'text' }],
  host_config: [{ key: 'device', kind: 'device' }, { key: 'field', kind: 'select', options: ['ip', 'mask', 'gateway', 'dns'] }, { key: 'expected', kind: 'text' }],
  route_exists: [{ key: 'device', kind: 'device' }, { key: 'destination', kind: 'text' }, { key: 'via', kind: 'select', options: ['any', 'static', 'connected', 'rip', 'ospf'] }],
  connectivity_test: [{ key: 'source', kind: 'device' }, { key: 'destination', kind: 'device' }, { key: 'expected', kind: 'select', options: ['success', 'failure'] }],
  configuration_saved: [{ key: 'device', kind: 'device' }],
  vlan_exists: [{ key: 'device', kind: 'device' }, { key: 'vlan', kind: 'number' }, { key: 'name', kind: 'text' }],
  switchport_access: [{ key: 'device', kind: 'device' }, { key: 'interface', kind: 'text' }, { key: 'vlan', kind: 'number' }],
  switchport_trunk: [{ key: 'device', kind: 'device' }, { key: 'interface', kind: 'text' }],
  enable_secret: [{ key: 'device', kind: 'device' }],
  line_password: [{ key: 'device', kind: 'device' }, { key: 'line', kind: 'select', options: ['con', 'vty'] }, { key: 'login', kind: 'select', options: ['line', 'local'] }],
  password_encryption: [{ key: 'device', kind: 'device' }],
  acl_applied: [{ key: 'device', kind: 'device' }, { key: 'interface', kind: 'text' }, { key: 'direction', kind: 'select', options: ['in', 'out'] }, { key: 'acl', kind: 'text' }],
  dhcp_client: [{ key: 'device', kind: 'device' }],
  service_access: [{ key: 'source', kind: 'device' }, { key: 'destination', kind: 'device' }, { key: 'service', kind: 'select', options: ['http', 'https', 'telnet', 'ssh'] }, { key: 'expected', kind: 'select', options: ['allowed', 'denied'] }],
  dns_resolution: [{ key: 'source', kind: 'device' }, { key: 'name', kind: 'text' }, { key: 'expected', kind: 'text' }],
  ipv6_connectivity: [{ key: 'source', kind: 'device' }, { key: 'destination', kind: 'device' }, { key: 'expected', kind: 'select', options: ['success', 'failure'] }],
};

type Row = Record<string, string | number | boolean | string[] | undefined> & { id: string; type: string; points: number };
type Skill = { id: string; fr: string; en: string };

function toCriterion(r: Row): Criterion {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) {
    if (v === '' || v === undefined || k === 'skill' || (k === 'via' && v === 'any')) continue;
    out[k] = ['vlan', 'min', 'max', 'points'].includes(k) ? Number(v) : v;
  }
  return out as unknown as Criterion;
}

export function ExerciseEditor({ project, onClose }: { project: string; onClose(): void }) {
  const t = useT();
  const me = useUi((s) => s.me);
  const locale = useUi((s) => s.locale);
  const toast = useUi((s) => s.toast);
  const view = useSim((s) => s.views[project]);
  const orgs = (me?.memberships ?? []).filter((m) => m.role !== 'student');
  const [org, setOrg] = useState(orgs[0]?.org_id ?? '');
  const [title, setTitle] = useState(view?.name ?? '');
  const [statement, setStatement] = useState('');
  const [maxScore, setMaxScore] = useState(20);
  const [rows, setRows] = useState<Row[]>([{ id: 'c1', type: 'connectivity_test', points: 5, expected: 'success' }]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [skillLoadError, setSkillLoadError] = useState(false);
  const [initial, setInitial] = useState<string>('');
  const [kind, setKind] = useState<'exercise' | 'incident'>('exercise');
  const [shareCommunity, setShareCommunity] = useState(false);
  const [projects, setProjects] = useState<StoredProject[]>([]);
  const [report, setReport] = useState<GradeReport | null>(null);
  const [check, setCheck] = useState<ActivityCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => void storage.list().then(setProjects), []);
  useEffect(() => {
    let cancelled = false;
    void api<Skill[]>('GET', '/skills').then((items) => {
      if (!cancelled) setSkills(items);
    }).catch(() => {
      if (!cancelled) setSkillLoadError(true);
    });
    return () => { cancelled = true; };
  }, []);
  const devices = view?.devices.map((d) => d.name) ?? [];
  const rubric = { title, maxScore, criteria: rows.map(toCriterion) };
  const total = rows.filter((r) => !r.bonus && !r.penalty).reduce((s, r) => s + Number(r.points), 0);
  const incidentReady = kind !== 'incident' || (!!initial && initial !== project);
  const input = 'rounded border border-line bg-panel2 px-2 py-1 outline-none focus:border-accent';
  const set = (i: number, k: string, v: Row[string]) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  const skillMap = (): Record<string, string> =>
    Object.fromEntries(rows.filter((r) => typeof r.skill === 'string' && r.skill).map((r) => [r.id, r.skill as string]));

  /** This project is the reference solution; the starting topology is the selected project (or this one). */
  const buildActivity = async (): Promise<Activity> => {
    const solution = (await sim.serialize(project)) as ProjectDoc;
    const init = (initial ? (await storage.get(initial))?.doc : solution) as ProjectDoc | undefined;
    if (!init) throw new Error(t('ex.initialMissing'));
    const map = skillMap();
    return {
      manifest: {
        format: 'netactivity',
        schemaVersion: 1,
        title: title.trim() || view?.name || 'Activity',
        statement,
        kind,
        locale,
        ...(Object.keys(map).length ? { skillMap: map } : {}),
      },
      initial: init,
      rubric,
      solutions: [{ name: 'reference', project: solution }],
    };
  };

  /** Grades the solution AND the starting topology in the worker. */
  const verify = async (activity: Activity): Promise<ActivityCheck> => {
    const c = await sim.checkActivity(project, activity);
    setCheck(c);
    setReport(c.solutionReports[0]?.report ?? null);
    return c;
  };

  const test = async () => {
    try {
      await verify(await buildActivity());
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const exportActivity = async () => {
    setBusy(true);
    try {
      const activity = await buildActivity();
      const c = await verify(activity);
      // Drafts may be exported (to finish later or share with a colleague), but say so.
      if (!c.ok) toast(t('ex.exportDraft'), 'error');
      const name = activity.manifest.title.replace(/[^\w.-]+/g, '_') || 'activite';
      downloadFile(`${name}.netactivity`, activityToZip(activity), 'application/zip');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const importActivity = async (file: File) => {
    setBusy(true);
    try {
      if (file.size > MAX_ARCHIVE_BYTES) throw new Error(t('ex.importTooLarge'));
      const a = activityFromZip(new Uint8Array(await file.arrayBuffer()));
      setTitle(a.manifest.title);
      setStatement(a.manifest.statement);
      setKind(a.manifest.kind ?? 'exercise');
      setMaxScore(a.rubric.maxScore);
      setRows(a.rubric.criteria.map((c) => {
        const skill = a.manifest.skillMap?.[c.id];
        return { ...(c as unknown as Row), ...(skill ? { skill } : {}) };
      }));
      // Topologies become local projects: the starting one is selected, solutions can be opened to publish.
      const save = async (name: string, doc: ProjectDoc) => {
        const id = newLocalId();
        await storage.put({ id, name, doc: { ...doc, name }, updatedAt: Date.now() });
        return id;
      };
      const initId = await save(t('ex.importInitialName', { title: a.manifest.title }), a.initial);
      for (const s of a.solutions) await save(t('ex.importSolutionName', { title: a.manifest.title, name: s.name }), s.project);
      setProjects(await storage.list());
      setInitial(initId);
      setCheck(null);
      setReport(null);
      toast(t('ex.imported', { n: a.solutions.length }));
    } catch (e) {
      toast(t('ex.importError', { msg: (e as Error).message }), 'error');
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const publish = async () => {
    setBusy(true);
    try {
      const activity = await buildActivity();
      // Feasibility: the reference solution (this project) must obtain full marks with every required criterion.
      const c = await verify(activity);
      if (!c.ok) return toast(t('ex.notFeasible'), 'error');
      if (c.warnings.length) toast(t('ex.initialComplete'));
      const ex = await api<{ id: string }>('POST', `/orgs/${org}/exercises`, { title });
      const version = await api<{ id: string }>('POST', `/exercises/${ex.id}/versions`, {
        statement,
        initial_project: activity.initial,
        rubric,
        kind,
        skill_map: skillMap(),
        publish: true,
      });
      toast(t('ex.published'));
      if (shareCommunity) {
        try {
          await api('POST', '/community', { exercise_version_id: version.id });
          toast(t('community.queued'));
        } catch {
          toast(t('community.submitError'), 'error');
        }
      }
      onClose();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content className="nl-scroll fixed left-1/2 top-1/2 z-50 flex max-h-[94vh] w-[980px] max-w-[98vw] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-auto rounded-lg border border-line bg-panel p-5 text-[12px] shadow-2xl">
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-[15px] font-semibold">{t('ex.title')}</Dialog.Title>
            <Dialog.Close aria-label="close"><X size={16} /></Dialog.Close>
          </div>
          <p className="text-muted">{t('ex.help')}</p>
          {orgs.length === 0 && <p className="text-bad">{t('ex.needOrg')}</p>}
          <div className="grid grid-cols-3 gap-3">
            <label className="flex flex-col gap-0.5"><span className="text-muted">{t('ex.org')}</span><select className={input} value={org} onChange={(e) => setOrg(e.target.value)}>{orgs.map((o) => <option key={o.org_id} value={o.org_id}>{o.org_name}</option>)}</select></label>
            <label className="flex flex-col gap-0.5"><span className="text-muted">{t('ex.name')}</span><input className={input} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            <label className="flex flex-col gap-0.5"><span className="text-muted">{t('ex.initial')}</span>
              <select className={input} value={initial} onChange={(e) => setInitial(e.target.value)}>
                <option value="" disabled={kind === 'incident'}>{t('ex.initialSame')}</option>
                {projects.map((p) => <option key={p.id} value={p.id} disabled={kind === 'incident' && p.id === project}>{p.name}</option>)}
              </select></label>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-[12px]">
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={kind === 'incident'} onChange={(e) => setKind(e.target.checked ? 'incident' : 'exercise')} />
              {t('ex.incident')}
            </label>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={shareCommunity} onChange={(e) => setShareCommunity(e.target.checked)} />
              {t('community.share')}
            </label>
          </div>
          {kind === 'incident' && <>
            <p className="text-[11px] text-muted">{t('ex.incidentHelp')}</p>
            {!incidentReady && <p className="text-[11px] text-warn">{t('ex.incidentNeedStart')}</p>}
          </>}
          {shareCommunity && <p className="text-[11px] text-warn">{t('community.shareWarning')}</p>}
          {skillLoadError && <p className="text-[11px] text-bad" role="alert">{t('community.skillsError')}</p>}
          <label className="flex flex-col gap-0.5"><span className="text-muted">{t('ex.statement')}</span><textarea className={`${input} h-28`} value={statement} onChange={(e) => setStatement(e.target.value)} placeholder={t('ex.statementPh')} /></label>
          <div className="flex items-center gap-3">
            <h3 className="font-semibold">{t('ex.criteria')}</h3>
            <label className="flex items-center gap-1 text-muted">{t('ex.maxScore')}<input type="number" className={`${input} w-16`} value={maxScore} min={1} onChange={(e) => setMaxScore(Number(e.target.value) || 20)} /></label>
            <span className={total === maxScore ? 'text-ok' : 'text-warn'}>{t('ex.total', { n: total })}</span>
          </div>
          <table className="w-full">
            <thead className="text-left text-muted"><tr><th>{t('ex.id')}</th><th>{t('ex.type')}</th><th>{t('ex.params')}</th><th>{t('ex.skill')}</th><th>{t('ex.points')}</th><th>{t('ex.flags')}</th><th /></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-line align-top">
                  <td className="py-1 pr-1"><input className={`${input} w-20`} value={r.id} onChange={(e) => set(i, 'id', e.target.value)} /></td>
                  <td className="py-1 pr-1"><select className={input} value={r.type} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { id: x.id, type: e.target.value, points: x.points, skill: x.skill } : x)))}>
                    {CRITERION_TYPES.map((ty) => <option key={ty} value={ty}>{t(`crit.${ty}`)}</option>)}</select></td>
                  <td className="py-1 pr-1"><div className="flex flex-wrap gap-1">
                    {(FIELDS[r.type] ?? []).map((f) => f.kind === 'select' ? (
                      <select key={f.key} aria-label={f.key} className={input} value={String(r[f.key] ?? '')} onChange={(e) => set(i, f.key, e.target.value)}>{f.options!.map((o) => <option key={o} value={o}>{o || '—'}</option>)}</select>
                    ) : (
                      <input key={f.key} aria-label={f.key} placeholder={t(`ex.f.${f.key}`)} list={f.kind === 'device' ? 'ex-devices' : undefined} type={f.kind === 'number' ? 'number' : 'text'} className={`${input} w-32`} value={String(r[f.key] ?? '')} onChange={(e) => set(i, f.key, e.target.value)} />
                    ))}
                  </div></td>
                  <td className="py-1 pr-1"><select className={`${input} max-w-36`} aria-label={t('ex.skill')} value={String(r.skill ?? '')} onChange={(e) => set(i, 'skill', e.target.value)}>
                    <option value="">{t('ex.noSkill')}</option>
                    {skills.map((skill) => <option key={skill.id} value={skill.id}>{skill[locale]}</option>)}
                  </select></td>
                  <td className="py-1 pr-1"><input type="number" className={`${input} w-14`} value={r.points} min={0} onChange={(e) => set(i, 'points', Number(e.target.value))} /></td>
                  <td className="py-1 pr-1"><div className="flex flex-col">
                    {(['required', 'hidden', 'bonus', 'penalty'] as const).map((k) => <label key={k} className="flex items-center gap-1"><input type="checkbox" checked={!!r[k]} onChange={(e) => set(i, k, e.target.checked)} />{t(`ex.${k}`)}</label>)}
                  </div></td>
                  <td><button aria-label={t('edit.delete')} className="text-bad" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <datalist id="ex-devices">{devices.map((d) => <option key={d} value={d} />)}</datalist>
          <button className="flex items-center gap-1 self-start rounded border border-line px-2 py-1" onClick={() => setRows([...rows, { id: `c${rows.length + 1}`, type: 'route_exists', points: 2 }])}><Plus size={14} />{t('ex.add')}</button>
          {report && (
            <div className="rounded border border-line p-3">
              <p className="mb-1 font-semibold">{t('ex.testResult', { s: report.score, m: report.maxScore })}</p>
              <ul>{report.results.map((r) => <li key={r.id} className={r.passed ? 'text-ok' : 'text-bad'}>{r.passed ? '✓' : '✗'} {r.id}: {r.message}</li>)}</ul>
              {check && <p className="mt-2 text-muted">{t('ex.initialResult', { s: check.initialReport.score, m: check.initialReport.maxScore })}</p>}
              {!!check?.problems.length && (
                <div role="alert" className="mt-2 text-bad">
                  <p className="font-semibold">{t('ex.checkProblems')}</p>
                  <ul className="list-disc pl-5">{check.problems.map((p) => <li key={p}>{p}</li>)}</ul>
                </div>
              )}
              {!!check?.warnings.length && <p className="mt-2 text-warn">{t('ex.initialComplete')}</p>}
            </div>
          )}
          <div className="flex gap-2">
            <button disabled={busy} className="rounded border border-line px-3 py-1 disabled:opacity-40" onClick={() => void test()}>{t('ex.test')}</button>
            <button disabled={busy || !incidentReady} className="flex items-center gap-1 rounded border border-line px-3 py-1 disabled:opacity-40" onClick={() => void exportActivity()}><Download size={14} />{t('ex.export')}</button>
            <button disabled={busy} className="flex items-center gap-1 rounded border border-line px-3 py-1 disabled:opacity-40" onClick={() => fileInput.current?.click()}><Upload size={14} />{t('ex.import')}</button>
            <input ref={fileInput} type="file" accept=".netactivity,application/zip" className="hidden" aria-hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importActivity(f); }} />
            <button disabled={busy || !org || !title || !incidentReady} className="ml-auto rounded bg-accent px-3 py-1 text-white disabled:opacity-40" onClick={() => void publish()}>{t('ex.publish')}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
