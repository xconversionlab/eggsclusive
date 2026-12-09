import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { LocateFixed, MapPin, Navigation, Search, WifiOff } from "lucide-react";

export type MapCoords = {
  latitude: number;
  longitude: number;
};

export type MapPlaceSuggestion = {
  displayName: string;
  door: string;
  street: string;
  area: string;
  landmark: string;
  city: string;
  pincode: string;
  latitude: number;
  longitude: number;
};

export type MapZoneOverlay = {
  id: string;
  name: string;
  vendorName?: string;
  centerLatitude: number;
  centerLongitude: number;
  radiusMeters: number;
  enabled: boolean;
  adminApproved: boolean;
  color?: string;
  selected?: boolean;
};

export type MapVendorMarker = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  acceptingOrders: boolean;
  status: string;
};

type DeliveryMapProps = {
  center: MapCoords;
  pin?: MapCoords | null;
  pinLabel?: string;
  onPinChange?: (coords: MapCoords) => void;
  onPlaceSelect?: (place: MapPlaceSuggestion) => void;
  zones?: MapZoneOverlay[];
  vendorMarkers?: MapVendorMarker[];
  showSearch?: boolean;
  showGpsButton?: boolean;
  interactive?: boolean;
  heightClass?: string;
  zoom?: number;
};

const DEFAULT_STYLE_URL =
  import.meta.env.VITE_MAP_STYLE_URL?.trim() || "https://tiles.openfreemap.org/styles/liberty";

const OSM_FALLBACK_STYLE = {
  version: 8 as const,
  sources: {
    "osm-tiles": {
      type: "raster" as const,
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [
    {
      id: "osm-tiles-layer",
      type: "raster" as const,
      source: "osm-tiles",
      minzoom: 0,
      maxzoom: 19,
    },
  ],
};

function createCircleRing(lng: number, lat: number, radiusMeters: number, steps = 64): number[][] {
  const coords: number[][] = [];
  const earthRadius = 6371008.8;
  const latRad = (lat * Math.PI) / 180;
  const lngRad = (lng * Math.PI) / 180;
  const angularDistance = radiusMeters / earthRadius;

  for (let i = 0; i <= steps; i += 1) {
    const bearing = (2 * Math.PI * i) / steps;
    const pLat = Math.asin(
      Math.sin(latRad) * Math.cos(angularDistance) +
        Math.cos(latRad) * Math.sin(angularDistance) * Math.cos(bearing),
    );
    const pLng =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latRad),
        Math.cos(angularDistance) - Math.sin(latRad) * Math.sin(pLat),
      );
    coords.push([(pLng * 180) / Math.PI, (pLat * 180) / Math.PI]);
  }
  return coords;
}

export function DeliveryMap({
  center,
  pin,
  pinLabel = "Delivery pin",
  onPinChange,
  onPlaceSelect,
  zones = [],
  vendorMarkers = [],
  showSearch = true,
  showGpsButton = true,
  interactive = true,
  heightClass = "h-64 sm:h-72",
  zoom = 13,
}: DeliveryMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<import("maplibre-gl").Map | null>(null);
  const pinMarkerRef = useRef<import("maplibre-gl").Marker | null>(null);
  const vendorMarkersRef = useRef<import("maplibre-gl").Marker[]>([]);
  const onPinChangeRef = useRef(onPinChange);
  onPinChangeRef.current = onPinChange;

  const [mapReady, setMapReady] = useState(false);
  const [mapFailed, setMapFailed] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [gpsStatus, setGpsStatus] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchResults, setSearchResults] = useState<MapPlaceSuggestion[]>([]);
  const [searchError, setSearchError] = useState("");
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const zonesGeoJson = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: zones.map((zone) => {
        const active = zone.enabled && zone.adminApproved;
        const fillColor = zone.color ?? (active ? "#087dbb" : zone.adminApproved ? "#d97706" : "#64748b");
        return {
          type: "Feature" as const,
          properties: {
            id: zone.id,
            name: zone.name,
            vendorName: zone.vendorName ?? "",
            fillColor,
            fillOpacity: zone.selected ? 0.24 : active ? 0.14 : 0.08,
            lineWidth: zone.selected ? 2.5 : 1.75,
          },
          geometry: {
            type: "Polygon" as const,
            coordinates: [createCircleRing(zone.centerLongitude, zone.centerLatitude, zone.radiusMeters)],
          },
        };
      }),
    }),
    [zones],
  );

  // Initialize MapLibre client-side only
  useEffect(() => {
    let cancelled = false;
    let mapInstance: import("maplibre-gl").Map | null = null;

    async function init() {
      const container = containerRef.current;
      if (!container) return;
      try {
        const maplibreglMod = await import("maplibre-gl");
        const maplibregl = ("default" in maplibreglMod ? (maplibreglMod as { default: typeof maplibreglMod }).default : maplibreglMod);
        if (cancelled || !containerRef.current) return;

        let fallbackApplied = false;
        const map = new maplibregl.Map({
          container,
          style: DEFAULT_STYLE_URL,
          center: [center.longitude, center.latitude],
          zoom,
          interactive,
          attributionControl: false,
        });
        mapInstance = map;

        map.addControl(
          new maplibregl.AttributionControl({
            compact: true,
            customAttribution: "OpenStreetMap contributors",
          }),
          "bottom-right",
        );

        if (interactive) {
          map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
        }

        const ensureLayers = () => {
          if (cancelled) return;
          if (!map.getSource("delivery-zones")) {
            map.addSource("delivery-zones", {
              type: "geojson",
              data: zonesGeoJson,
            });
            map.addLayer({
              id: "delivery-zones-fill",
              type: "fill",
              source: "delivery-zones",
              paint: {
                "fill-color": ["get", "fillColor"],
                "fill-opacity": ["get", "fillOpacity"],
              },
            });
            map.addLayer({
              id: "delivery-zones-outline",
              type: "line",
              source: "delivery-zones",
              paint: {
                "line-color": ["get", "fillColor"],
                "line-width": ["get", "lineWidth"],
              },
            });
          }
          setMapReady(true);
        };

        map.on("load", ensureLayers);
        map.on("styledata", () => {
          if (map.isStyleLoaded()) ensureLayers();
        });
        map.on("error", () => {
          if (!fallbackApplied) {
            fallbackApplied = true;
            try {
              map.setStyle(OSM_FALLBACK_STYLE as never);
            } catch {
              setMapFailed(true);
            }
          }
        });

        if (interactive) {
          map.on("click", (ev) => {
            onPinChangeRef.current?.({
              latitude: Number(ev.lngLat.lat.toFixed(6)),
              longitude: Number(ev.lngLat.lng.toFixed(6)),
            });
          });
        }

        mapRef.current = map;
      } catch {
        if (!cancelled) setMapFailed(true);
      }
    }

    void init();
    return () => {
      cancelled = true;
      pinMarkerRef.current?.remove();
      pinMarkerRef.current = null;
      vendorMarkersRef.current.forEach((m) => m.remove());
      vendorMarkersRef.current = [];
      mapInstance?.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, [interactive]);

  // Update center when explicitly moved
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const current = map.getCenter();
    const dist = Math.abs(current.lat - center.latitude) + Math.abs(current.lng - center.longitude);
    if (dist > 0.0005) {
      map.flyTo({ center: [center.longitude, center.latitude], essential: true, duration: 500 });
    }
  }, [center.latitude, center.longitude]);

  // Sync GeoJSON zones
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource("delivery-zones") as import("maplibre-gl").GeoJSONSource | undefined;
    if (src) {
      src.setData(zonesGeoJson);
    }
  }, [zonesGeoJson, mapReady]);

  // Sync primary pin marker
  useEffect(() => {
    let active = true;
    async function syncPin() {
      const map = mapRef.current;
      if (!map) return;
      const maplibreglMod = await import("maplibre-gl");
      const maplibregl = ("default" in maplibreglMod ? (maplibreglMod as { default: typeof maplibreglMod }).default : maplibreglMod);
      if (!active || !mapRef.current) return;

      if (!pin) {
        pinMarkerRef.current?.remove();
        pinMarkerRef.current = null;
        return;
      }
      if (!pinMarkerRef.current) {
        const marker = new maplibregl.Marker({
          color: "#087dbb",
          draggable: Boolean(interactive && onPinChangeRef.current),
        })
          .setLngLat([pin.longitude, pin.latitude])
          .setPopup(new maplibregl.Popup({ offset: 22 }).setText(pinLabel))
          .addTo(map);
        marker.on("dragend", () => {
          const pos = marker.getLngLat();
          onPinChangeRef.current?.({
            latitude: Number(pos.lat.toFixed(6)),
            longitude: Number(pos.lng.toFixed(6)),
          });
        });
        pinMarkerRef.current = marker;
      } else {
        pinMarkerRef.current.setLngLat([pin.longitude, pin.latitude]);
      }
    }
    void syncPin();
    return () => {
      active = false;
    };
  }, [pin?.latitude, pin?.longitude, pinLabel, interactive, mapReady]);

  // Sync vendor shop markers
  useEffect(() => {
    let active = true;
    async function syncVendors() {
      const map = mapRef.current;
      if (!map) return;
      const maplibreglMod = await import("maplibre-gl");
      const maplibregl = ("default" in maplibreglMod ? (maplibreglMod as { default: typeof maplibreglMod }).default : maplibreglMod);
      if (!active || !mapRef.current) return;

      vendorMarkersRef.current.forEach((m) => m.remove());
      vendorMarkersRef.current = vendorMarkers.map((v) =>
        new maplibregl.Marker({
          color: v.status === "approved" ? (v.acceptingOrders ? "#0f766e" : "#d97706") : "#64748b",
        })
          .setLngLat([v.longitude, v.latitude])
          .setPopup(
            new maplibregl.Popup({ offset: 20 }).setText(
              `${v.name} · ${v.status === "approved" ? (v.acceptingOrders ? "Accepting orders" : "Paused") : v.status}`,
            ),
          )
          .addTo(map),
      );
    }
    void syncVendors();
    return () => {
      active = false;
    };
  }, [vendorMarkers, mapReady]);

  const handleUseCurrentLocation = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("Location access is not supported on this browser. Search or tap on the map instead.");
      return;
    }
    setGpsBusy(true);
    setGpsStatus("");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords = {
          latitude: Number(position.coords.latitude.toFixed(6)),
          longitude: Number(position.coords.longitude.toFixed(6)),
        };
        setGpsBusy(false);
        setGpsStatus("Current GPS location pinned. Drag the pin if your entrance is a few doors away.");
        onPinChange?.(coords);
        mapRef.current?.flyTo({ center: [coords.longitude, coords.latitude], zoom: 16, essential: true });
      },
      (err) => {
        setGpsBusy(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGpsStatus("Location permission was denied. Enable browser location or search your street above.");
        } else if (err.code === err.TIMEOUT) {
          setGpsStatus("GPS took too long to respond. Tap the map or search your area instead.");
        } else {
          setGpsStatus("Unable to detect current location. Move the pin manually on the map.");
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (q.length < 3) {
      setSearchError("Enter at least 3 characters (street, apartment, or area).");
      return;
    }
    setSearchBusy(true);
    setSearchError("");
    try {
      const response = await fetch(`/api/native/geocode/search?q=${encodeURIComponent(q)}`, {
        cache: "no-store",
      });
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        results?: MapPlaceSuggestion[];
        error?: string;
      };
      if (!response.ok || !data.ok) {
        setSearchResults([]);
        setSearchError(data.error || "Could not search that address.");
      } else {
        setSearchResults(data.results ?? []);
        if ((data.results ?? []).length === 0) {
          setSearchError("No matching streets found. Try a broader locality name or tap directly on the map.");
        }
      }
    } catch {
      setSearchError("Network error while searching. Check connection or tap directly on the map.");
    } finally {
      setSearchBusy(false);
    }
  };

  return (
    <div className="space-y-2.5">
      {(showSearch || showGpsButton) && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {showSearch ? (
            <form onSubmit={handleSearch} className="flex flex-1 gap-2">
              <div className="relative flex-1">
                <Search size={15} className="pointer-events-none absolute left-3 top-3.5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search street, apartment, or Chennai locality..."
                  className="min-h-11 w-full rounded-xl border border-customer-line bg-white pl-9 pr-3 text-sm text-customer-ink outline-none focus:border-brand focus:ring-2 focus:ring-brand/15"
                />
              </div>
              <button
                type="submit"
                disabled={searchBusy}
                className="min-h-11 shrink-0 rounded-xl bg-brand-dark px-3.5 text-xs font-semibold text-white transition hover:bg-brand disabled:opacity-50"
              >
                {searchBusy ? "Searching..." : "Find"}
              </button>
            </form>
          ) : null}
          {showGpsButton ? (
            <button
              type="button"
              onClick={handleUseCurrentLocation}
              disabled={gpsBusy}
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-customer-line bg-white px-3.5 text-xs font-semibold text-brand-dark transition hover:bg-brand-pale/60 disabled:opacity-50"
            >
              <LocateFixed size={15} className={gpsBusy ? "animate-pulse text-brand" : "text-brand"} />
              {gpsBusy ? "Locating..." : "Use current location"}
            </button>
          ) : null}
        </div>
      )}

      {searchResults.length > 0 ? (
        <ul className="max-h-44 divide-y divide-customer-line overflow-y-auto rounded-xl border border-customer-line bg-white shadow-sm">
          {searchResults.map((place, index) => (
            <li key={`${place.latitude}-${place.longitude}-${index}`}>
              <button
                type="button"
                onClick={() => {
                  onPinChange?.({ latitude: place.latitude, longitude: place.longitude });
                  onPlaceSelect?.(place);
                  setSearchResults([]);
                  mapRef.current?.flyTo({ center: [place.longitude, place.latitude], zoom: 16, essential: true });
                }}
                className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left text-xs hover:bg-brand-pale/45"
              >
                <MapPin size={14} className="mt-0.5 shrink-0 text-brand" />
                <span className="line-clamp-2 text-customer-ink">{place.displayName}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {searchError ? (
        <p role="alert" className="text-xs font-medium text-amber-800">
          {searchError}
        </p>
      ) : null}
      {gpsStatus ? (
        <p role="status" className="text-xs font-medium text-brand-dark">
          {gpsStatus}
        </p>
      ) : null}
      {isOffline ? (
        <p role="status" className="flex items-center gap-1.5 text-xs font-medium text-amber-800">
          <WifiOff size={14} /> Map tiles may not load while offline, but saved coordinates remain intact.
        </p>
      ) : null}

      <div className={`relative w-full overflow-hidden rounded-2xl border border-customer-line bg-slate-100 ${heightClass}`}>
        <div ref={containerRef} className="h-full w-full" />
        {mapFailed ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-50/95 p-4 text-center">
            <Navigation size={22} className="text-brand" />
            <p className="mt-2 text-sm font-semibold text-customer-ink">Interactive map unavailable here</p>
            <p className="mt-1 max-w-xs text-xs text-customer-muted">
              Search an address above or use current GPS coordinates.{" "}
              {pin ? `Pinned: ${pin.latitude.toFixed(5)}, ${pin.longitude.toFixed(5)}` : ""}
            </p>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-customer-muted">
        <span>
          {interactive
            ? "Tap anywhere on the map or drag the blue pin to mark your doorstep."
            : "Coverage map"}
        </span>
        {pin ? (
          <span className="font-mono tabular-nums text-customer-ink">
            {pin.latitude.toFixed(5)}, {pin.longitude.toFixed(5)}
          </span>
        ) : null}
      </div>
    </div>
  );
}
