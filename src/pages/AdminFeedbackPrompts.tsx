import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, History, Loader2 } from 'lucide-react';
import AdminLayout from '../components/admin/AdminLayout';
import { useAuthStore } from '../stores/authStore';
import { isSuperAdmin } from '../lib/roles';
import {
  FEEDBACK_PROMPT_KEYS, loadPrompts, loadRevision, loadRevisionList, savePrompt, validatePromptDraft,
  type PromptRecord, type PromptRevisionSummary,
} from '../lib/feedbackPrompts';
import { FEEDBACK_PROMPT_LABELS, FEEDBACK_PROMPT_REQUIRED_FIELDS, FEEDBACK_PROMPT_MAX_CHARS } from '../../supabase/functions/_shared/feedback-prompt-rules';

type Draft = { body: string; note: string; requestId: string };
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');

function PromptEditor({ record, onSaved }: { record: PromptRecord; onSaved: () => Promise<void> }) {
  const key = record.key;
  const label = FEEDBACK_PROMPT_LABELS[key];
  const saved = record.body ?? '';
  const [draft, setDraft] = useState<Draft>({ body: saved, note: '', requestId: crypto.randomUUID() });
  const [status, setStatus] = useState<{ kind: 'idle' | 'saving' | 'saved' | 'error'; message?: string }>({ kind: 'idle' });
  const [history, setHistory] = useState<PromptRevisionSummary[] | null>(null);
  const [historyError, setHistoryError] = useState('');
  useEffect(() => { setDraft({ body: record.body ?? '', note: '', requestId: crypto.randomUUID() }); }, [record.revision, record.body]);

  const dirty = draft.body !== saved;
  const problem = useMemo(() => (dirty ? validatePromptDraft(key, draft.body) : null), [dirty, key, draft.body]);
  const edit = (body: string) => { setDraft((d) => ({ ...d, body, requestId: crypto.randomUUID() })); setStatus({ kind: 'idle' }); };

  const save = async () => {
    setStatus({ kind: 'saving' });
    try {
      const result = await savePrompt({ requestId: draft.requestId, key, expectedRevision: record.revision ?? 0, body: draft.body, note: draft.note });
      await onSaved();
      setHistory(null);
      setStatus({ kind: 'saved', message: `Saved as revision ${result.revision}. New reviews will use it; saved reviews keep what they were created with.` });
    } catch (error) {
      setStatus({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  };
  const openHistory = async () => {
    setHistoryError('');
    try { setHistory(await loadRevisionList(key)); } catch (error) { setHistoryError(error instanceof Error ? error.message : String(error)); }
  };
  const loadOld = async (revision: number) => {
    try { const old = await loadRevision(key, revision); edit(old.body); setStatus({ kind: 'idle', message: `Revision ${revision} loaded into the editor. Save to make it a new revision.` }); }
    catch (error) { setHistoryError(error instanceof Error ? error.message : String(error)); }
  };

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby={`${key}-title`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id={`${key}-title`} className="text-lg font-semibold text-slate-900">{label.title}</h2>
          <p className="text-sm text-slate-600">{label.help}</p>
        </div>
        <p className="text-xs text-slate-500" data-testid={`${key}-meta`}>
          {record.revision != null
            ? <>Revision {record.revision}{record.created_by_name ? ` · saved by ${record.created_by_name}` : ' · seeded from the live text'} · {fmt(record.created_at)}</>
            : 'No saved revision yet'}
        </p>
      </div>
      {record.revision == null && (
        <p role="status" className="mt-3 flex items-start gap-2 rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />This prompt has not been seeded yet, so reviews are using the built-in text. Ask engineering to run the seed script before editing.
        </p>
      )}
      <label className="mt-3 block text-sm font-medium text-slate-700" htmlFor={`${key}-body`}>{label.title} text</label>
      <textarea
        id={`${key}-body`}
        value={draft.body}
        onChange={(event) => edit(event.target.value)}
        disabled={record.revision == null}
        spellCheck={false}
        rows={key === 'shared_evaluation' ? 18 : 8}
        className="mt-1 w-full rounded-md border border-slate-300 p-3 font-mono text-xs leading-5 text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:bg-slate-100"
      />
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>{draft.body.length.toLocaleString()} / {FEEDBACK_PROMPT_MAX_CHARS.toLocaleString()} characters{dirty ? ' · unsaved changes' : ''}</span>
        {FEEDBACK_PROMPT_REQUIRED_FIELDS[key].length > 0 && <span>Must still name: {FEEDBACK_PROMPT_REQUIRED_FIELDS[key].join(', ')}</span>}
      </div>
      {problem && <p role="alert" className="mt-2 text-sm text-red-700">{problem}</p>}
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="min-w-[14rem] flex-1">
          <label className="block text-xs font-medium text-slate-600" htmlFor={`${key}-note`}>Note for this revision (optional)</label>
          <input id={`${key}-note`} value={draft.note} maxLength={500} onChange={(event) => setDraft((d) => ({ ...d, note: event.target.value }))} className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm" />
        </div>
        <button type="button" onClick={save} disabled={!dirty || Boolean(problem) || status.kind === 'saving'} className="inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
          {status.kind === 'saving' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save {label.title}
        </button>
        <button type="button" onClick={() => { edit(saved); setStatus({ kind: 'idle' }); }} disabled={!dirty} className="rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-700 disabled:opacity-50">Discard changes</button>
        <button type="button" onClick={openHistory} className="inline-flex items-center rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-700"><History className="mr-1 h-4 w-4" />History</button>
      </div>
      {status.kind === 'saved' && <p role="status" className="mt-2 flex items-center gap-2 text-sm text-green-700"><CheckCircle2 className="h-4 w-4" />{status.message}</p>}
      {status.kind === 'idle' && status.message && <p role="status" className="mt-2 text-sm text-slate-700">{status.message}</p>}
      {status.kind === 'error' && <p role="alert" className="mt-2 text-sm text-red-700">{status.message}</p>}
      {historyError && <p role="alert" className="mt-2 text-sm text-red-700">{historyError}</p>}
      {history && (
        <ul className="mt-3 divide-y divide-slate-100 rounded border border-slate-200 text-sm" aria-label={`${label.title} revisions`}>
          {history.map((item) => (
            <li key={item.revision} className="flex flex-wrap items-center justify-between gap-2 p-2">
              <span>Revision {item.revision} · {fmt(item.created_at)} · {item.created_by_name ?? 'seed'}{item.note ? ` · ${item.note}` : ''} · {item.length.toLocaleString()} chars</span>
              <button type="button" onClick={() => loadOld(item.revision)} className="text-blue-700 underline">Load into editor</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function AdminFeedbackPrompts() {
  const { profile } = useAuthStore();
  const allowed = isSuperAdmin(profile);
  const [records, setRecords] = useState<PromptRecord[] | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try { setRecords(await loadPrompts()); setError(''); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { if (allowed) void reload(); }, [allowed, reload]);
  if (!allowed) return <Navigate to="/dashboard" replace />;
  const ordered = records ? FEEDBACK_PROMPT_KEYS.map((key) => records.find((record) => record.key === key)).filter((r): r is PromptRecord => Boolean(r)) : [];
  return (
    <AdminLayout>
      <div className="mx-auto max-w-5xl space-y-6 p-6">
        <header>
          <h1 className="text-2xl font-bold text-slate-900">Feedback Prompts</h1>
          <p className="mt-1 text-sm text-slate-600">Edit the instructions used when feedback is generated. Each save is a new revision. It applies to future reviews only; saved reviews and scores keep the revision they were created with. The required output format is fixed in code, so a prompt must keep naming its output fields.</p>
        </header>
        {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {!records && !error && <p className="flex items-center text-sm text-slate-600"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading prompts…</p>}
        {ordered.map((record) => <PromptEditor key={record.key} record={record} onSaved={reload} />)}
      </div>
    </AdminLayout>
  );
}
