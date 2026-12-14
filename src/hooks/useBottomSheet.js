import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const DISMISS_THRESHOLD = 90; // px pod "peek" položajem
const SNAP_THRESHOLD = 60; // px vlečenja za preskok peek <-> full
const FLICK_VELOCITY = 0.5; // px/ms; hitrejši zamah preskoči prag razdalje
const VELOCITY_STALE_MS = 80; // dlje zadržan prst ni zamah
const FALLBACK_NAV_SPACE = 80;

export function useBottomSheet({ peekHeight = 160, onDismiss } = {}) {
	const ref = useRef(null);
	const [isOpen, setIsOpen] = useState(false);
	const [snap, setSnap] = useState("peek");
	const [height, setHeight] = useState(0);
	const [navSpace, setNavSpace] = useState(FALLBACK_NAV_SPACE);
	const [dragY, setDragY] = useState(null);
	const drag = useRef({
		active: false,
		startY: 0,
		startOffset: 0,
		y: 0,
		lastY: 0,
		lastT: 0,
		velocity: 0,
	});
	const onDismissRef = useRef(onDismiss);
	useEffect(() => {
		onDismissRef.current = onDismiss;
	});

	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const measure = () => {
			setHeight(el.offsetHeight);
			const bottom = parseFloat(getComputedStyle(el).bottom);
			if (Number.isFinite(bottom)) setNavSpace(bottom);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const peekOffset = Math.max(0, height - peekHeight - navSpace);
	const restingOffset = snap === "full" ? 0 : peekOffset;

	const open = useCallback(() => {
		setSnap("peek");
		setIsOpen(true);
	}, []);
	const close = useCallback(() => {
		setIsOpen(false);
		setDragY(null);
	}, []);

	const onPointerDown = useCallback(
		(event) => {
			drag.current = {
				active: true,
				startY: event.clientY,
				startOffset: restingOffset,
				y: restingOffset,
				lastY: event.clientY,
				lastT: event.timeStamp,
				velocity: 0,
			};
			event.currentTarget.setPointerCapture?.(event.pointerId);
		},
		[restingOffset],
	);

	const onPointerMove = useCallback((event) => {
		const d = drag.current;
		if (!d.active) return;
		const dt = event.timeStamp - d.lastT;
		if (dt > 0) {
			d.velocity =
				d.velocity * 0.6 + ((event.clientY - d.lastY) / dt) * 0.4;
			d.lastY = event.clientY;
			d.lastT = event.timeStamp;
		}
		d.y = Math.max(0, d.startOffset + (event.clientY - d.startY));
		setDragY(d.y);
	}, []);

	const endDrag = useCallback(
		(event) => {
			const d = drag.current;
			if (!d.active) return;
			d.active = false;
			event.currentTarget.releasePointerCapture?.(event.pointerId);
			setDragY(null);

			const moving = event.timeStamp - d.lastT < VELOCITY_STALE_MS;
			const velocity = moving ? d.velocity : 0;
			const flickDown = velocity > FLICK_VELOCITY;
			const flickUp = velocity < -FLICK_VELOCITY;

			if (
				d.y > peekOffset + DISMISS_THRESHOLD ||
				(flickDown && snap === "peek" && d.y > peekOffset + 12)
			) {
				close();
				onDismissRef.current?.();
			} else if (snap === "full" && (d.y > SNAP_THRESHOLD || flickDown)) {
				setSnap("peek");
			} else if (
				snap === "peek" &&
				(d.y < peekOffset - SNAP_THRESHOLD ||
					(flickUp && d.y < peekOffset))
			) {
				setSnap("full");
			}
		},
		[close, peekOffset, snap],
	);

	const dragHandlers = useMemo(
		() => ({
			onPointerDown,
			onPointerMove,
			onPointerUp: endDrag,
			onPointerCancel: endDrag,
		}),
		[onPointerDown, onPointerMove, endDrag],
	);

	const style = isOpen
		? {
				transform: `translateY(${dragY ?? restingOffset}px)`,
				transition: dragY != null ? "none" : undefined,
			}
		: undefined;

	return {
		ref,
		isOpen,
		style,
		open,
		close,
		dragHandlers,
	};
}
