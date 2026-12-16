import { disciplines, type ChartEntry } from '../lib/chartHistory';
import { Button } from './ui/Button';

interface Props {
  entries: ChartEntry[];
  disabled: boolean;
  linked?: boolean;
  change: (entries: ChartEntry[]) => void;
}

export function ChartHistoryEditor({ entries, disabled, linked, change }: Props) {
  const update = (index: number, edit: Partial<ChartEntry>) =>
    change(entries.map((row, i) => i === index ? { ...row, ...edit } : row));
  const move = (index: number, delta: number) => {
    const rows = entries.slice();
    rows.splice(index + delta, 0, ...rows.splice(index, 1));
    change(rows);
  };
  const input = 'mt-1 block w-full rounded-md border bg-background p-2';
  return <fieldset disabled={disabled} className="space-y-3">
    <legend className="font-semibold">{linked ? 'Chart entries' : 'Earlier chart entries'}</legend>
    <p className="text-sm">{linked ? 'Choose when each entry occurred relative to the selected nursing assessment. List entries on each side newest first.' : 'List newest first.'} Use only facts known at this stage. Mark planned services as plans until the chart documents a visit.</p>
    {entries.map((item, i) => (
      <fieldset key={i} className="space-y-3 rounded-md border p-3">
        <legend>Entry {i+1}</legend>
        <div className="grid gap-3 md:grid-cols-2">
          <label>Discipline
            <select className={input} value={item.discipline}
              onChange={e => update(i, {discipline: e.target.value as ChartEntry['discipline']})}>
              {disciplines.map(name => <option key={name}>{name}</option>)}
            </select>
          </label>
          <label>When in the case
            <input required className={input} maxLength={100} placeholder="Admission or hospital day 2"
              value={item.phase} onChange={e => update(i, {phase: e.target.value})} />
          </label>
        </div>
        {linked && (
          <label className="block">Timing relative to assessment
            <select className={input} value={item.afterSource ? 'after' : 'before'}
              onChange={event => {
                const updated = { ...item };
                if (event.target.value === 'after') updated.afterSource = true;
                else delete updated.afterSource;
                change(entries.map((row, index) => index === i ? updated : row));
              }}>
              <option value="before">Before the selected assessment</option>
              <option value="after">After the assessment, before the case starts</option>
            </select>
          </label>
        )}
        <label className="block">Entry title
          <input required className={input} maxLength={160} value={item.title}
            onChange={e => update(i, {title: e.target.value})} />
        </label>
        <label className="block">Entry text
          <textarea required rows={7} maxLength={16000} className={input} value={item.content}
            onChange={e => update(i, {content: e.target.value})} />
        </label>
        <label className="block"><input type="checkbox" checked={item.planned}
          onChange={e => update(i, {planned: e.target.checked})} /> Plan only</label>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={!i} onClick={() => move(i,-1)}>Move up</Button>
          <Button type="button" variant="outline" disabled={i === entries.length-1} onClick={() => move(i,1)}>Move down</Button>
          <Button type="button" variant="outline" onClick={() => change(entries.filter((_, j) => i !== j))}>Remove from draft</Button>
        </div>
      </fieldset>
    ))}
    <Button type="button" variant="outline" disabled={entries.length >= 60} onClick={() => change([...entries,
      {discipline: 'Nursing', phase: '', title: '', content: '', planned: false}])}>{linked ? 'Add chart entry' : 'Add earlier note'}</Button>
  </fieldset>;
}
