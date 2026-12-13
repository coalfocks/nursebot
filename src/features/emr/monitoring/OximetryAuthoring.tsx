import { DEVICE_LABELS, defaultOximetry } from './oximetry';
import { newId } from './config';
import type { AuthorConfig, OximetryConfig, SupportDevice, SupportState } from './types';

const inputCls = 'mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm';
const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
const optional = (v: string): number | null => (v.trim() === '' ? null : Number(v));

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <label className="block text-xs font-medium text-slate-600">{label}{children}{hint && <span className="block font-normal text-slate-500">{hint}</span>}</label>;
}

/** Edits one support state. Flow and FiO₂ can be left blank, which means "not documented" (nothing is filled in for the author). */
export function SupportEditor({ label, value, onChange, allowUnknown }: { label: string; value: SupportState; onChange: (s: SupportState) => void; allowUnknown: boolean }) {
  const kind = value.kind;
  return (
    <div className="grid items-end gap-3 md:grid-cols-4">
      <Field label={label}>
        <select className={inputCls} value={kind} onChange={(e) => {
          const k = e.target.value as SupportState['kind'];
          onChange(k === 'device' ? { kind: 'device', device: 'nasal_cannula', flowLpm: null, fio2Pct: null } : { kind: k } as SupportState);
        }}>
          <option value="room_air">Room air</option>
          {allowUnknown && <option value="unknown">Unknown (not documented)</option>}
          <option value="device">Applied device</option>
        </select>
      </Field>
      {value.kind === 'device' && (
        <>
          <Field label="Device">
            <select className={inputCls} value={value.device} onChange={(e) => onChange({ ...value, device: e.target.value as SupportDevice })}>
              {(Object.keys(DEVICE_LABELS) as SupportDevice[]).map((d) => <option key={d} value={d}>{DEVICE_LABELS[d]}</option>)}
            </select>
          </Field>
          <Field label="Flow (L/min)" hint="Blank = not documented">
            <input type="number" step="0.5" className={inputCls} value={value.flowLpm ?? ''} onChange={(e) => onChange({ ...value, flowLpm: optional(e.target.value) })} />
          </Field>
          <Field label="FiO₂ (%)" hint="Blank = not documented">
            <input type="number" className={inputCls} value={value.fio2Pct ?? ''} onChange={(e) => onChange({ ...value, fio2Pct: optional(e.target.value) })} />
          </Field>
        </>
      )}
    </div>
  );
}

const orderedSupportDefault: SupportState = { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null };
const nextTime = (rows: { atSec: number }[], dur: number) => Math.min(Math.max(0, dur - 60), rows.length ? Math.max(...rows.map((r) => r.atSec)) + 120 : 300);

/** Super Admin only (it lives inside MonitoringAuthoring, which refuses everyone else). Nothing here is ever sent to a learner. */
export default function OximetryAuthoring({ draft, set }: { draft: AuthorConfig; set: (patch: Partial<AuthorConfig>) => void }) {
  const stored = draft.oximetry ?? null; // kept even while switched off
  const on = stored != null && stored.enabled !== false;
  const o = on ? stored : null;
  const patch = (p: Partial<OximetryConfig>) => set({ oximetry: { ...(o as OximetryConfig), ...p } });
  const dur = draft.stageDurationSec;

  return (
    <fieldset className="rounded-md border border-slate-200 p-4" data-testid="oximetry-authoring">
      <legend className="px-1 text-sm font-semibold text-slate-800">Pulse oximetry and oxygen support</legend>
      <label className="mb-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={on} onChange={(e) => set({ oximetry: e.target.checked ? (stored ? { ...stored, enabled: true } : defaultOximetry()) : stored ? { ...stored, enabled: false } : null })} />
        Show SpO₂ and oxygen support in this stage (works for postpartum rooms too)
      </label>
      {stored && !on && (
        <p className="rounded border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700" data-testid="oximetry-off-note">
          SpO₂ is off for this stage: learners get no SpO₂, support or oxygen timeline. Your {stored.points.length} sample{stored.points.length === 1 ? '' : 's'}, {stored.supportChanges.length} applied change{stored.supportChanges.length === 1 ? '' : 's'}, {stored.orders.length} order{stored.orders.length === 1 ? '' : 's'} and any SpO₂ signal gaps are kept and come back when you turn it on again.
        </p>
      )}
      {o && (
        <div className="space-y-5">
          <div className="grid gap-4 md:grid-cols-4">
            <Field label="Starting SpO₂ (%)"><input type="number" className={inputCls} value={Number.isNaN(o.startSpo2) ? '' : o.startSpo2} onChange={(e) => patch({ startSpo2: num(e.target.value) })} /></Field>
            <div className="md:col-span-3"><SupportEditor label="Starting support (applied at 0:00)" value={o.startSupport} onChange={(s) => patch({ startSupport: s })} allowUnknown /></div>
          </div>

          <div>
            <h4 className="text-sm font-semibold text-slate-800">SpO₂ samples (timed trend points)</h4>
            <p className="text-xs text-slate-500">The trace runs from the starting value through each sample in time order. Signal gaps are set under Signal gaps below (channel: SpO₂).</p>
            {o.points.length === 0 && <p className="text-sm text-slate-500">No samples. The trace stays at the starting value.</p>}
            <div className="mt-2 space-y-2">
              {o.points.map((p, i) => (
                <div key={p.id} className="grid items-end gap-3 rounded border border-slate-100 bg-slate-50 p-3 md:grid-cols-3" data-testid="spo2-row">
                  <Field label={`Sample ${i + 1} time (s)`}><input type="number" className={inputCls} value={Number.isNaN(p.atSec) ? '' : p.atSec} onChange={(e) => patch({ points: o.points.map((x) => (x.id === p.id ? { ...x, atSec: num(e.target.value) } : x)) })} /></Field>
                  <Field label="SpO₂ (%)"><input type="number" className={inputCls} value={Number.isNaN(p.spo2) ? '' : p.spo2} onChange={(e) => patch({ points: o.points.map((x) => (x.id === p.id ? { ...x, spo2: num(e.target.value) } : x)) })} /></Field>
                  <button type="button" className="rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-700" onClick={() => patch({ points: o.points.filter((x) => x.id !== p.id) })}>Remove</button>
                </div>
              ))}
            </div>
            <button type="button" className="mt-2 rounded border border-slate-300 px-3 py-1.5 text-sm" onClick={() => patch({ points: [...o.points, { id: newId(), atSec: nextTime(o.points, dur), spo2: o.startSpo2 }] })}>Add SpO₂ sample</button>
          </div>

          <div>
            <h4 className="text-sm font-semibold text-slate-800">Applied support changes</h4>
            <p className="text-xs text-slate-500">What is actually in place from that time. These are the only entries that change the support strip.</p>
            {o.supportChanges.length === 0 && <p className="text-sm text-slate-500">No changes. The starting support continues for the whole stage.</p>}
            <div className="mt-2 space-y-2">
              {o.supportChanges.map((c, i) => (
                <div key={c.id} className="grid items-end gap-3 rounded border border-green-100 bg-green-50 p-3 md:grid-cols-[8rem_1fr_auto]" data-testid="support-change-row">
                  <Field label={`Change ${i + 1} time (s)`}><input type="number" className={inputCls} value={Number.isNaN(c.atSec) ? '' : c.atSec} onChange={(e) => patch({ supportChanges: o.supportChanges.map((x) => (x.id === c.id ? { ...x, atSec: num(e.target.value) } : x)) })} /></Field>
                  <SupportEditor label="Applied support" value={c.support} onChange={(s) => patch({ supportChanges: o.supportChanges.map((x) => (x.id === c.id ? { ...x, support: s } : x)) })} allowUnknown />
                  <button type="button" className="rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-700" onClick={() => patch({ supportChanges: o.supportChanges.filter((x) => x.id !== c.id) })}>Remove</button>
                </div>
              ))}
            </div>
            <button type="button" className="mt-2 rounded border border-slate-300 px-3 py-1.5 text-sm" onClick={() => patch({ supportChanges: [...o.supportChanges, { id: newId(), atSec: nextTime(o.supportChanges, dur), support: { ...orderedSupportDefault } }] })}>Add applied change</button>
          </div>

          <div>
            <h4 className="text-sm font-semibold text-slate-800">Oxygen orders (ordered, not applied)</h4>
            <p className="text-xs text-slate-500">Listed as “Ordered” in the learner’s timeline. An order never changes support or the SpO₂ trace; add an applied change above if the support actually starts.</p>
            {o.orders.length === 0 && <p className="text-sm text-slate-500">No authored orders.</p>}
            <div className="mt-2 space-y-2">
              {o.orders.map((r, i) => (
                <div key={r.id} className="grid items-end gap-3 rounded border border-dashed border-blue-300 bg-white p-3 md:grid-cols-[8rem_1fr_auto]" data-testid="order-row">
                  <Field label={`Order ${i + 1} time (s)`}><input type="number" className={inputCls} value={Number.isNaN(r.atSec) ? '' : r.atSec} onChange={(e) => patch({ orders: o.orders.map((x) => (x.id === r.id ? { ...x, atSec: num(e.target.value) } : x)) })} /></Field>
                  <SupportEditor label="Ordered support" value={r.support} onChange={(s) => patch({ orders: o.orders.map((x) => (x.id === r.id ? { ...x, support: s } : x)) })} allowUnknown={false} />
                  <button type="button" className="rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-700" onClick={() => patch({ orders: o.orders.filter((x) => x.id !== r.id) })}>Remove</button>
                </div>
              ))}
            </div>
            <button type="button" className="mt-2 rounded border border-slate-300 px-3 py-1.5 text-sm" onClick={() => patch({ orders: [...o.orders, { id: newId(), atSec: nextTime(o.orders, dur), support: { ...orderedSupportDefault } }] })}>Add order</button>
          </div>
        </div>
      )}
    </fieldset>
  );
}
