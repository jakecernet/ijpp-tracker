export const STATION_RADIUS_KEY = "stationRadius";
/** Privzeti radij iskanja postaj "v bližini" (km). */
export const DEFAULT_STATION_RADIUS = { busRadius: 5, szRadius: 20 };

const isRadius = (value) => Number.isFinite(value) && value > 0;

/** Popravi shranjeno vrednost (manjkajoča/pokvarjena polja dobijo privzeto). */
export const normalizeStationRadius = (stored, fallback) => ({
	busRadius: isRadius(stored?.busRadius)
		? stored.busRadius
		: fallback.busRadius,
	szRadius: isRadius(stored?.szRadius) ? stored.szRadius : fallback.szRadius,
});
