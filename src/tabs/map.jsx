import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

import { useBottomSheet } from "../hooks/useBottomSheet";
import {
	DEFAULT_CENTER,
	DEFAULT_ZOOM,
	ICON_SOURCES,
	OSM_STYLE_DARK,
	OSM_STYLE_LIGHT,
} from "./map/config";
import {
	buildBusesGeoJSON,
	buildBusStopsGeoJSON,
	buildTripOverlay,
	buildTrainStopsGeoJSON,
	createTrainsAnimator,
	isTrainRoute,
} from "./map/geojson";
import { registerMapInteractions } from "./map/interactions";
import {
	clearTripOverlay,
	registerClusterInteractions,
	setPrefixVisible,
	setupSourcesAndLayers,
	setupTripOverlay,
	updateSourceData,
	updateTripOverlay,
} from "./map/layers";
import MapSearch from "./map/MapSearch.jsx";
import { registerLineIconGenerator } from "./map/lineColors";
import { busPopupProps, hasRoute } from "./map/search";
import { ensureIcons, preloadIcons } from "./map/utils";
import RouteTab from "./route.jsx";

maplibregl.setWorkerUrl(maplibreWorkerUrl);
// Ikone se dekodirajo, medtem ko se zemljevid in slog še nalagata.
preloadIcons(ICON_SOURCES);

const PROVIDER_PREFIXES = ["ijpp", "lpp", "sz"];
const ROUTE_DRAWER_PEEK_HEIGHT = 140;
const MIN_ZOOM = 6; // Slovenija s sosedi; nižje ni nič za pokazati
const MAX_PIXEL_RATIO = 2; // 3x zasloni bi sicer risali ~2,25x več pikslov

// Vlak v sekundi prevozi do ~40 m; pri nizkem zoomu je to manj kot piksel,
// zato pozicij ne osvežujemo vsako sekundo.
const trainTickMs = (zoom) =>
	zoom >= 13 ? 500 : zoom >= 11 ? 1000 : zoom >= 9 ? 3000 : 6000;

const FIT_OPTIONS = {
	padding: {
		top: 90,
		right: 50,
		bottom: ROUTE_DRAWER_PEEK_HEIGHT + 80 + 50,
		left: 50,
	},
	maxZoom: 15,
	duration: 800,
};

const getMapStyle = (theme) =>
	theme === "dark" ? OSM_STYLE_DARK : OSM_STYLE_LIGHT;

/**
 * Ikone, (prazni) viri in sloji - po vsaki (ponovni) naložitvi sloga.
 * Vrne false, če je bil zemljevid ali slog medtem zamenjan (`isCurrent`).
 */
async function setupMapContent(map, isCurrent) {
	await ensureIcons(map, ICON_SOURCES);
	if (!isCurrent()) return false;
	setupSourcesAndLayers(map);
	PROVIDER_PREFIXES.forEach((prefix) => setupTripOverlay(map, prefix));
	return true;
}

/** Stabilen ključ izbrane vožnje (za odpiranje spodnjega lista). */
function getVehicleKey(vehicle) {
	if (!vehicle) return null;
	if (vehicle.tripId) return String(vehicle.tripId);
	return JSON.stringify([
		vehicle.lineNumber || null,
		vehicle.lineId ?? null,
		vehicle.routeId ?? null,
		vehicle.vehicleId ?? null,
		vehicle.from?.stopId ?? vehicle.from?.name ?? null,
		vehicle.to?.stopId ?? vehicle.to?.name ?? null,
	]);
}

const MapTab = memo(function MapTab({
	gpsPositions,
	trains,
	busStops,
	trainStops = [],
	activeStation,
	onSelectStation,
	userLocation,
	setSelectedVehicle,
	selectedVehicle,
	routeLoading,
	visibility,
	busOperators,
	mapTheme,
	isActive = true,
}) {
	const containerRef = useRef(null);
	const mapRef = useRef(null);
	const [isMapLoaded, setIsMapLoaded] = useState(false);
	const [mapError, setMapError] = useState(false);
	const initialCenterRef = useRef(
		userLocation || activeStation?.coordinates || DEFAULT_CENTER,
	);
	const appliedThemeRef = useRef(mapTheme);
	// Zadnji podatki, poslani posameznemu viru (po menjavi sloga se ponastavi).
	const pushedRef = useRef({});
	// Poveča se ob menjavi sloga; zastareli async postavitvi tako ne posegata v nov slog.
	const styleEpochRef = useRef(0);
	const pendingFitRef = useRef(null);
	const fittedKeyRef = useRef(null);

	const [shownVehicle, setShownVehicle] = useState(selectedVehicle);
	if (selectedVehicle && selectedVehicle !== shownVehicle) {
		setShownVehicle(selectedVehicle);
	}
	const drawerVehicle = selectedVehicle ?? shownVehicle;

	// --- Stanje izbrane poti (vse izpeljano iz selectedVehicle) ---------------

	const routeMode = selectedVehicle != null;
	const routeIsTrain = useMemo(
		() => isTrainRoute(selectedVehicle),
		[selectedVehicle],
	);
	const selectedRoute = routeMode ? selectedVehicle : null;
	const selectedVehicleKey = useMemo(
		() => getVehicleKey(selectedVehicle),
		[selectedVehicle],
	);

	// Med prikazom poti so vidni samo vozila/vlaki te poti, ne pa postaje.
	const effectiveVisibility = useMemo(
		() =>
			routeMode
				? {
						buses: !routeIsTrain,
						busStops: false,
						trainPositions: routeIsTrain,
						trainStops: false,
					}
				: visibility,
		[routeMode, routeIsTrain, visibility],
	);

	// --- GeoJSON ---------------------------------------------------------------

	const busesGeoJSON = useMemo(
		() => buildBusesGeoJSON(gpsPositions, busOperators, selectedRoute),
		[gpsPositions, busOperators, selectedRoute],
	);
	const busStopsGeoJSON = useMemo(
		() => buildBusStopsGeoJSON(busStops),
		[busStops],
	);
	const trainStopsGeoJSON = useMemo(
		() => buildTrainStopsGeoJSON(trainStops),
		[trainStops],
	);

	const handlersRef = useRef({});
	const interactionsRef = useRef(null);
	useEffect(() => {
		handlersRef.current = {
			onSelectStation,
			onSelectVehicle: setSelectedVehicle,
		};
	}, [onSelectStation, setSelectedVehicle]);

	// --- Spodnji list z potjo --------------------------------------------------

	const clearPathOverlays = useCallback(() => {
		const map = mapRef.current;
		if (!map) return;
		PROVIDER_PREFIXES.forEach((prefix) => clearTripOverlay(map, prefix));
	}, []);

	const resetRouteView = useCallback(() => {
		clearPathOverlays();
		setSelectedVehicle(null);
	}, [clearPathOverlays, setSelectedVehicle]);

	const sheet = useBottomSheet({
		peekHeight: ROUTE_DRAWER_PEEK_HEIGHT,
		onDismiss: resetRouteView,
	});
	const { open: openSheet, close: closeSheet, isOpen: isSheetOpen } = sheet;

	const lastKeyRef = useRef(selectedVehicleKey);
	const [pendingOpen, setPendingOpen] = useState(false);

	// Nova vožnja -> list se odpre, ko so podatki naloženi.
	useEffect(() => {
		if (!selectedVehicleKey) {
			lastKeyRef.current = null;
			setPendingOpen(false);
			return;
		}
		if (lastKeyRef.current !== selectedVehicleKey) {
			lastKeyRef.current = selectedVehicleKey;
			setPendingOpen(true);
		}
	}, [selectedVehicleKey]);

	useEffect(() => {
		if (pendingOpen && !routeLoading) {
			setPendingOpen(false);
			openSheet();
		}
	}, [pendingOpen, routeLoading, openSheet]);

	// Izbira je bila od zunaj počiščena (npr. menjava zavihka) -> zapri list.
	useEffect(() => {
		if (!selectedVehicle && isSheetOpen) closeSheet();
	}, [selectedVehicle, isSheetOpen, closeSheet]);

	// --- Zemljevid: ustvarjanje ---------------------------------------------------

	useEffect(() => {
		let map;
		try {
			map = new maplibregl.Map({
				container: containerRef.current,
				style: getMapStyle(appliedThemeRef.current),
				center: [
					initialCenterRef.current[1],
					initialCenterRef.current[0],
				],
				zoom: DEFAULT_ZOOM,
				attributionControl: { compact: true },
				minZoom: MIN_ZOOM,
				maxZoom: 22,
				renderWorldCopies: false,
				fadeDuration: 0, // ikone vozil se ob osvežitvi ne prelivajo
				pixelRatio: Math.min(
					window.devicePixelRatio || 1,
					MAX_PIXEL_RATIO,
				),
			});
		} catch (error) {
			console.error("Failed to initialize map:", error);
			setMapError(true);
			return;
		}

		mapRef.current = map;
		map.addControl(
			new maplibregl.NavigationControl({ showCompass: true }),
			"top-right",
		);
		map.addControl(
			new maplibregl.GeolocateControl({
				positionOptions: { enableHighAccuracy: true },
				trackUserLocation: true,
				showUserLocation: true,
				showAccuracyCircle: true,
				fitBoundsOptions: { maxZoom: 15 },
			}),
			"top-right",
		);
		map.addControl(
			new maplibregl.FullscreenControl({ container: document.body }),
			"top-right",
		);

		registerLineIconGenerator(map);

		// `style.load` (ne `load`): sloje postavimo, takoj ko je slog razčlenjen,
		// ne šele po prvih ploščicah podlage. Velja za začetni slog in za menjavo teme.
		let interactionsRegistered = false;
		map.on("style.load", async () => {
			const epoch = styleEpochRef.current;
			const ready = await setupMapContent(
				map,
				() => mapRef.current === map && styleEpochRef.current === epoch,
			);
			if (!ready) return;
			pushedRef.current = {}; // viri so novi in prazni
			// Poslušalce registriramo ENKRAT - preživijo menjavo sloga.
			if (!interactionsRegistered) {
				interactionsRegistered = true;
				registerClusterInteractions(map);
				interactionsRef.current = registerMapInteractions(
					map,
					() => handlersRef.current,
				);
			}
			setIsMapLoaded(true);
		});

		return () => {
			map.remove();
			mapRef.current = null;
			setIsMapLoaded(false);
		};
	}, []);

	// Menjava teme: nov slog, nato znova postavimo naše vire in sloje.
	useEffect(() => {
		const map = mapRef.current;
		if (!map || !isMapLoaded || appliedThemeRef.current === mapTheme)
			return;

		appliedThemeRef.current = mapTheme;
		styleEpochRef.current += 1;
		setIsMapLoaded(false);
		// Brez diffa: razlika bi odstranila naše vire in sloje in `style.load` ne bi sprožila.
		map.setStyle(getMapStyle(mapTheme), { diff: false });
	}, [mapTheme, isMapLoaded]);

	// Skrit zavihek ima velikost 0: ob vrnitvi popravimo velikost in izvedemo zamaknjen fitBounds.
	useEffect(() => {
		if (!isActive) return;
		const map = mapRef.current;
		if (!map) return;
		const frame = requestAnimationFrame(() => {
			map.resize();
			if (pendingFitRef.current) {
				map.fitBounds(pendingFitRef.current, FIT_OPTIONS);
				pendingFitRef.current = null;
			}
		});
		return () => cancelAnimationFrame(frame);
	}, [isActive, isMapLoaded]);

	// --- Zemljevid: podatki --------------------------------------------------------
	// Vsak vir posebej (posodobitev avtobusov ne pošilja znova 11.000+ postaj v
	// worker), in le kadar je to smiselno: zemljevid je viden (skrit zavihek se
	// ob vrnitvi osveži z zadnjimi podatki), sloj je vklopljen, podatki pa so
	// se od zadnjega pošiljanja dejansko spremenili.

	const pushSource = useCallback((id, data) => {
		const map = mapRef.current;
		if (!map || pushedRef.current[id] === data) return;
		pushedRef.current[id] = data;
		updateSourceData(map, id, data);
	}, []);

	const canSync = isMapLoaded && isActive;
	const { buses: busesVisible, busStops: busStopsVisible } =
		effectiveVisibility;
	const trainStopsVisible = effectiveVisibility.trainStops;

	useEffect(() => {
		if (canSync && busesVisible) pushSource("buses", busesGeoJSON);
	}, [canSync, busesVisible, busesGeoJSON, pushSource]);

	useEffect(() => {
		if (canSync && busStopsVisible) pushSource("busStops", busStopsGeoJSON);
	}, [canSync, busStopsVisible, busStopsGeoJSON, pushSource]);

	useEffect(() => {
		if (canSync && trainStopsVisible) {
			pushSource("trainStops", trainStopsGeoJSON);
		}
	}, [canSync, trainStopsVisible, trainStopsGeoJSON, pushSource]);

	// Vlaki: pozicijo interpoliramo neposredno v viru zemljevida, brez React
	// stanja. Osvežujemo le viden sloj, s frekvenco glede na zoom, ne med
	// premikanjem kamere (takrat bi worker predelal vir sredi geste).
	const onlyTripId = routeMode ? (selectedVehicle?.tripId ?? null) : null;
	const trainsVisible = effectiveVisibility.trainPositions;
	useEffect(() => {
		const map = mapRef.current;
		if (!map || !canSync || !trainsVisible) return;

		const frame = createTrainsAnimator(trains, onlyTripId);
		const render = () =>
			updateSourceData(map, "trainPositions", frame(Date.now()));
		render();
		if (!trains?.length) return;

		let timer = null;
		const schedule = () => {
			clearTimeout(timer);
			timer = setTimeout(tick, trainTickMs(map.getZoom()));
		};
		const tick = () => {
			if (!document.hidden && !map.isMoving()) render();
			schedule();
		};
		const onMoveEnd = () => {
			render();
			schedule();
		};

		schedule();
		map.on("moveend", onMoveEnd);
		return () => {
			clearTimeout(timer);
			map.off("moveend", onMoveEnd);
		};
	}, [trains, canSync, trainsVisible, onlyTripId]);

	useEffect(() => {
		const map = mapRef.current;
		if (!map || !isMapLoaded) return;
		[
			["buses", effectiveVisibility.buses],
			["busStops", effectiveVisibility.busStops],
			["trainStops", effectiveVisibility.trainStops],
			["trainPositions", effectiveVisibility.trainPositions],
		].forEach(([prefix, visible]) =>
			setPrefixVisible(map, prefix, visible),
		);
	}, [effectiveVisibility, isMapLoaded]);

	// Črta in postaje izbrane poti + prilagoditev pogleda.
	useEffect(() => {
		const map = mapRef.current;
		if (!map || !isMapLoaded) return;

		PROVIDER_PREFIXES.forEach((prefix) => clearTripOverlay(map, prefix));
		if (!selectedVehicle) {
			fittedKeyRef.current = null;
			pendingFitRef.current = null;
			return;
		}

		const overlay = buildTripOverlay(selectedVehicle);
		if (!overlay) return;
		updateTripOverlay(
			map,
			overlay.prefix,
			overlay.lineCoords,
			overlay.stopsFeatures,
			overlay.brand,
			overlay.lineColor,
		);

		// Pogled prilagodimo le enkrat na vožnjo (ne ob menjavi teme ipd.).
		if (
			overlay.fitCoords.length === 0 ||
			fittedKeyRef.current === selectedVehicleKey
		) {
			return;
		}
		fittedKeyRef.current = selectedVehicleKey;
		const bounds = new maplibregl.LngLatBounds();
		overlay.fitCoords.forEach((coord) => bounds.extend(coord));
		if (bounds.isEmpty()) return;

		if (isActive) map.fitBounds(bounds, FIT_OPTIONS);
		else pendingFitRef.current = bounds; // skrit zemljevid nima velikosti
	}, [selectedVehicle, selectedVehicleKey, isMapLoaded, isActive]);

	// Izbira zadetka iskanja: izberemo vožnjo (naloži pot) in se pomaknemo k vozilu.
	const handleSearchPick = useCallback(
		(item) => {
			const map = mapRef.current;
			if (!map) return;

			// Avtobus brez poti: samo pomik in popup (kot ob kliku na označbo).
			if (
				item.kind !== "train" &&
				!hasRoute(item.selection) &&
				item.pos
			) {
				setSelectedVehicle(null);
				interactionsRef.current?.showBusPopup(
					busPopupProps(item.pos),
					item.center,
				);
				return;
			}

			setSelectedVehicle(item.selection);
			map.flyTo({
				center: item.center,
				zoom: Math.max(map.getZoom(), 14),
				duration: 800,
			});
		},
		[setSelectedVehicle],
	);

	const handleClose = (event) => {
		event.stopPropagation();
		closeSheet();
		resetRouteView();
	};

	return (
		<div>
			<div className="map-container">
				<div ref={containerRef} className="map-canvas" />
				<MapSearch
					gpsPositions={gpsPositions}
					trains={trains}
					busOperators={busOperators}
					visibility={visibility}
					onPick={handleSearchPick}
				/>
				{mapError && (
					<div className="map-error" role="alert">
						<p>Zemljevid se ne more naložiti</p>
						<p>Preverite grafični gonilnik ali osvežite stran.</p>
					</div>
				)}
				{routeLoading && (
					<div className="map-route-loading" role="status">
						<span className="spinner" aria-hidden="true" />
						Nalaganje poti...
					</div>
				)}
				<div
					className={
						isSheetOpen
							? "route-drawer route-drawer--open"
							: "route-drawer"
					}
					ref={sheet.ref}
					style={sheet.style}
					role="dialog"
					aria-label="Pot"
					aria-hidden={!isSheetOpen}
					inert={!isSheetOpen}>
					<div
						className="route-drawer__header"
						{...sheet.dragHandlers}>
						<div
							className="route-drawer__grab"
							aria-hidden="true"
						/>
						<button
							type="button"
							className="route-drawer__close"
							aria-label="Zapri"
							onPointerDown={(event) => event.stopPropagation()}
							onClick={handleClose}>
							×
						</button>
					</div>
					<div className="route-drawer__content">
						{drawerVehicle ? (
							<RouteTab
								selectedVehicle={drawerVehicle}
								gpsPositions={gpsPositions}
								onSelectStation={onSelectStation}
								dragHandlers={sheet.dragHandlers}
							/>
						) : (
							<p className="route-drawer__empty">
								Ni izbrane linije.
							</p>
						)}
					</div>
				</div>
			</div>
		</div>
	);
});

export default MapTab;
