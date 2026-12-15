import { useCallback, useRef, useState } from 'react';
import type { MutableRefObject, SetStateAction } from 'react';

/**
 * Chart context epoch for the EMR page: changes whenever the context key (account, role, school scope,
 * chart-link params) changes, INCLUDING when an earlier key comes back (A -> B -> A gets a new epoch).
 * The ref is updated during render, so a response that lands before effects run is already stale.
 */
export function useChartContextEpoch(key: string) {
  const keyRef = useRef(key);
  const generation = useRef(0);
  if (keyRef.current !== key) {
    keyRef.current = key;
    generation.current += 1;
  }
  const epoch = `${generation.current}|${key}`;
  const epochRef = useRef(epoch);
  epochRef.current = epoch;
  const capture = useCallback(() => epochRef.current, []);
  const isCurrent = useCallback((token: string) => epochRef.current === token, []);
  return { epoch, epochRef, capture, isCurrent };
}

/**
 * State that belongs to one chart context epoch: it reads as `empty` as soon as the epoch changes (no stale
 * chart, list or denial is ever rendered for the next context). Writes are stamped with the epoch current at
 * write time, so async code must still check `isCurrent(token)` before writing.
 * `empty` must be referentially stable (module constant).
 */
export function useEpochState<T>(epochRef: MutableRefObject<string>, epoch: string, empty: T) {
  const [state, setState] = useState<{ epoch: string; value: T }>(() => ({ epoch, value: empty }));
  const value = state.epoch === epoch ? state.value : empty;
  const set = useCallback(
    (next: SetStateAction<T>) => {
      const target = epochRef.current;
      setState((prev) => {
        const current = prev.epoch === target ? prev.value : empty;
        const resolved = typeof next === 'function' ? (next as (p: T) => T)(current) : next;
        return prev.epoch === target && Object.is(resolved, prev.value) ? prev : { epoch: target, value: resolved };
      });
    },
    [epochRef, empty],
  );
  return [value, set] as const;
}
