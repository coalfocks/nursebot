import { useEffect, useId, useRef } from 'react';
import { formatElapsed } from './clock';
import { supportLabel } from './oximetry';
import type { StageSamples } from './types';

export function TelemetryStrip({ data, live = false }: { data: StageSamples; live?: boolean }) {
  const grid = useId().replace(/:/g, '');
  const line = useRef<SVGGElement>(null);
  const ecg = data.ecg;
  const hr = data.maternal.at(-1);
  const sat = data.spo2.at(-1);
  const support = data.supportSegments.at(-1)?.support;
  const end = data.toSec;
  // Pan only over received samples. Stop at the last real point during latency or signal loss.
  useEffect(() => {
    const node = line.current;
    if (!node?.animate || !live || !ecg || end < 1 || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const animation = node.animate([{ transform: 'translateX(120px)' }, { transform: 'translateX(0px)' }], { duration: 1000 });
    return () => animation.cancel();
  }, [end, live, ecg]);
  if (!ecg) return <p role="status">Waiting for telemetry…</p>;
  let path = '';
  let draw = false;
  const start = end - 6;
  ecg.microvolts.forEach((uv, i) => {
    const t = ecg.start + i / ecg.hz;
    if (uv == null || t < start - 1 || t > end) { draw = false; return; }
    path += (draw ? 'L' : 'M') + ((t - start) * 120).toFixed(2) + ' ' + (135 - uv * .088).toFixed(1);
    draw = true;
  });
  return <div className="flex min-h-[175px] flex-1 flex-col overflow-hidden rounded-md bg-[#07181f] text-slate-100" data-testid="telemetry-strip">
    <div className="flex flex-wrap items-center justify-between gap-1 border-b border-white/15 px-3 py-2 text-xs font-medium">
      <span className="font-semibold tracking-wide text-emerald-300">ECG &nbsp; II</span>
      <span>Simulated telemetry</span>
      <span className="font-mono">{formatElapsed(Math.max(0,start))} – {formatElapsed(end)}</span>
    </div>
    <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
      <div className="relative min-h-[112px] min-w-0 flex-1 overflow-hidden">
        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 720 240" preserveAspectRatio="none" role="img" aria-label="Simulated lead II ECG, six-second strip">
          <defs>
            <pattern id={grid+'minor'} width="4.8" height="8.8" patternUnits="userSpaceOnUse">
              <path d="M0 8.8V0H4.8" stroke="#14363e" fill="none" strokeWidth=".55" />
            </pattern>
            <pattern id={grid+'major'} width="24" height="44" patternUnits="userSpaceOnUse">
              <rect width="24" height="44" fill={'url(#'+grid+'minor)'} />
              <path d="M0 44V0H24" stroke="#24535a" fill="none" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="720" height="240" fill={'url(#'+grid+'major)'} />
          {[0,1,2,3,4,5,6].map(s=><path key={s} d={'M'+s*120+' 0v10m0 220v10'} stroke="#96b7bc" strokeWidth="2" />)}
          <g ref={line}><path d={path} vectorEffect="non-scaling-stroke" stroke="#62ffad" strokeWidth="1.8" strokeLinejoin="round" fill="none" /></g>
        </svg>
        {hr == null && <span className="absolute right-2 top-2 rounded bg-amber-100 px-2 py-1 text-xs text-amber-950">ECG signal lost</span>}
      </div>
      <div className="flex flex-wrap items-center justify-around gap-2 border-white/15 px-3 py-2 font-mono sm:w-40 sm:flex-col sm:items-stretch sm:border-l">
        <div className="text-emerald-300"><div className="text-xs">HR · bpm</div><strong className="text-3xl font-medium sm:text-5xl">{hr ?? '—'}</strong></div>
        {sat !== undefined && <div className="text-cyan-300"><div className="text-xs">SpO₂ · %</div><strong className="text-3xl font-medium sm:text-4xl">{sat ?? '—'}</strong>
          {sat === null && <div className="text-xs">Signal lost</div>}</div>}
        {support && <div className="max-w-40 font-sans text-xs text-slate-200">{supportLabel(support)}</div>}
      </div>
    </div>
  </div>;
}
