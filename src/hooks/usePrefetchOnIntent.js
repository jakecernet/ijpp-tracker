import { useCallback, useEffect, useMemo, useRef } from "react";

const HOVER_INTENT_MS = 120;

/**
 * Props za element seznama, ki ob "nameri" (miška se ustavi nad elementom,
 * dotik, fokus s tipkovnico) pokliče `prefetch`. Podrobnosti poti so tako
 * pogosto že naložene, ko uporabnik tapne - spodnji list se odpre brez čakanja.
 * Mimogrede podrsana miška ne sproži nič (kratka zakasnitev).
 */
export function usePrefetchOnIntent(prefetch) {
	const prefetchRef = useRef(prefetch);
	useEffect(() => {
		prefetchRef.current = prefetch;
	});
	const timer = useRef(null);

	const cancel = useCallback(() => {
		clearTimeout(timer.current);
		timer.current = null;
	}, []);
	useEffect(() => cancel, [cancel]);

	return useMemo(() => {
		const run = () => prefetchRef.current?.();
		return {
			onPointerEnter: (event) => {
				if (event.pointerType === "touch") return; // pokrije onPointerDown
				cancel();
				timer.current = setTimeout(run, HOVER_INTENT_MS);
			},
			onPointerLeave: cancel,
			onPointerDown: () => {
				cancel();
				run();
			},
			onFocus: run,
		};
	}, [cancel]);
}
