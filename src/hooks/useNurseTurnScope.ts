import { useCallback, useEffect, useRef } from 'react';
import { useRequestIdentity, type RequestToken } from './useRequestIdentity';

/** A request belongs to one mounted assignment generation, even across A→B→A. */
export function useNurseTurnScope(assignmentId: string | undefined) {
  const { capture, isCurrent: identityIsCurrent } = useRequestIdentity(assignmentId ?? '');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isCurrent = useCallback((token: RequestToken) => mounted.current && identityIsCurrent(token), [identityIsCurrent]);
  return { capture, isCurrent };
}
