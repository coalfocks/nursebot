// Test stand-in for an EMR tab component that keeps a local draft and a local dialog (like the real lab/notes/
// order/MAR/imaging/vitals components). Used to check that chart changes drop tab-local state.
import { useState } from 'react';

export function probe(name: string) {
  return function ChartDraftProbe() {
    const [draft, setDraft] = useState('');
    const [open, setOpen] = useState(false);
    return (
      <div>
        <input data-testid={`${name}-draft`} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button type="button" onClick={() => setOpen(true)}>{`open ${name} dialog`}</button>
        {open && <div role="dialog" data-testid={`${name}-dialog`} />}
      </div>
    );
  };
}
