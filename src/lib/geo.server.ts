import { readEnv } from "./config.server";
import { validateCoordinates } from "./delivery-eligibility.server";

export type GeoPlaceResult = {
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

type RateBucket = {
  timestamps: number[];
};

const rateBuckets = new Map<string, RateBucket>();
const searchCache = new Map<string, { expiresAt: number; results: GeoPlaceResult[] }>();
const reverseCache = new Map<string, { expiresAt: number; result: GeoPlaceResult | null }>();

const CACHE_TTL_MS = 10 * 60 * 1000;
const MIN_NOMINATIM_INTERVAL_MS = 1050;
let lastUpstreamCallAt = 0;
let upstreamQueue: Promise<void> = Promise.resolve();

export function resetGeoStateForTests() {
  rateBuckets.clear();
  searchCache.clear();
  reverseCache.clear();
  lastUpstreamCallAt = 0;
}

export function extractRequesterKey(request: Request, scope: string): string {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    request.headers.get("x-real-ip")?.trim() ??
    "local";
  return `${scope}|${ip.slice(0, 80)}`;
}

export function checkSlidingRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
  now = Date.now(),
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  if (rateBuckets.size > 2000) {
    for (const [k, bucket] of rateBuckets) {
      if (!bucket.timestamps.some((ts) => ts > now - windowMs)) {
        rateBuckets.delete(k);
      }
    }
  }
  const bucket = rateBuckets.get(key) ?? { timestamps: [] };
  const active = bucket.timestamps.filter((ts) => ts > now - windowMs);
  if (active.length >= maxRequests) {
    const oldest = active[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    bucket.timestamps = active;
    rateBuckets.set(key, bucket);
    return { allowed: false, retryAfterSeconds };
  }
  active.push(now);
  bucket.timestamps = active;
  rateBuckets.set(key, bucket);
  return { allowed: true };
}

function geocoderBaseUrl(): string {
  return (readEnv("GEOCODER_BASE_URL") ?? "https://nominatim.openstreetmap.org").replace(/\/+$/, "");
}

function geocoderUserAgent(): string {
  const email = readEnv("GEOCODER_CONTACT_EMAIL");
  return email
    ? `SpencersEnterprisesDelivery/1.0 (${email}; https://spencersenterprises.in)`
    : "SpencersEnterprisesDelivery/1.0 (https://spencersenterprises.in)";
}

async function throttledUpstreamFetch(url: string): Promise<Response> {
  const task = upstreamQueue.then(async () => {
    const waitMs = Math.max(0, lastUpstreamCallAt + MIN_NOMINATIM_INTERVAL_MS - Date.now());
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    lastUpstreamCallAt = Date.now();
  });
  upstreamQueue = task.catch(() => undefined);
  await task;

  return fetch(url, {
    headers: {
      "User-Agent": geocoderUserAgent(),
      Accept: "application/json",
      "Accept-Language": "en-IN,en;q=0.9",
    },
    signal: AbortSignal.timeout(8000),
  });
}

function parseNominatimPlace(raw: Record<string, unknown>): GeoPlaceResult | null {
  const lat = Number(raw.lat);
  const lon = Number(raw.lon);
  const coords = validateCoordinates(lat, lon);
  if (!coords) return null;

  const addr = (raw.address && typeof raw.address === "object" ? raw.address : {}) as Record<string, unknown>;
  const str = (key: string) => (typeof addr[key] === "string" ? String(addr[key]).trim() : "");

  const houseNumber = str("house_number");
  const building = str("building") || str("amenity") || str("shop");
  const door = [houseNumber, building].filter(Boolean).join(" ").slice(0, 80);
  const road = str("road") || str("pedestrian") || str("residential") || str("footway");
  const street = (road || str("neighbourhood") || str("suburb") || "Street").slice(0, 120);
  const area = (str("suburb") || str("neighbourhood") || str("city_district") || str("quarter") || str("town") || "Local Area").slice(0, 120);
  const city = (str("city") || str("town") || str("village") || str("state_district") || "Chennai").slice(0, 60);
  const rawPostal = str("postcode").replace(/\D/g, "");
  const pincode = /^\d{6}$/.test(rawPostal) ? rawPostal : "";
  const landmark = (str("amenity") || str("attraction") || "").slice(0, 120);
  const displayName = typeof raw.display_name === "string"
    ? raw.display_name.trim().slice(0, 220)
    : [street, area, city, pincode].filter(Boolean).join(", ");

  return {
    displayName,
    door,
    street,
    area,
    landmark,
    city,
    pincode,
    latitude: coords.latitude,
    longitude: coords.longitude,
  };
}

export async function searchPlaces(queryInput: unknown): Promise<{
  ok: true;
  results: GeoPlaceResult[];
} | {
  ok: false;
  status: number;
  error: string;
}> {
  const query = typeof queryInput === "string" ? queryInput.trim().slice(0, 120) : "";
  if (query.length < 3) {
    return { ok: false, status: 400, error: "Enter at least 3 characters to search for a location." };
  }

  const cacheKey = query.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: true, results: cached.results };
  }

  const url = new URL(`${geocoderBaseUrl()}/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("countrycodes", "in");
  url.searchParams.set("limit", "6");

  try {
    const response = await throttledUpstreamFetch(url.toString());
    if (!response.ok) {
      return { ok: false, status: 502, error: "Address search is temporarily unavailable. Pin your location directly on the map." };
    }
    const items = (await response.json().catch(() => [])) as unknown;
    const results = Array.isArray(items)
      ? items
          .map((item) => (item && typeof item === "object" ? parseNominatimPlace(item as Record<string, unknown>) : null))
          .filter((item): item is GeoPlaceResult => item !== null)
      : [];
    if (searchCache.size > 500) searchCache.clear();
    searchCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, results });
    return { ok: true, results };
  } catch {
    return { ok: false, status: 502, error: "Address search timed out. Drag the map pin to your exact doorstep." };
  }
}

export async function reverseGeocodePlace(
  latitudeInput: unknown,
  longitudeInput: unknown,
): Promise<{
  ok: true;
  place: GeoPlaceResult | null;
} | {
  ok: false;
  status: number;
  error: string;
}> {
  const coords = validateCoordinates(
    typeof latitudeInput === "string" ? Number(latitudeInput) : latitudeInput,
    typeof longitudeInput === "string" ? Number(longitudeInput) : longitudeInput,
  );
  if (!coords) {
    return { ok: false, status: 400, error: "Invalid map coordinates." };
  }

  const cacheKey = `${coords.latitude.toFixed(4)},${coords.longitude.toFixed(4)}`;
  const cached = reverseCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: true, place: cached.result };
  }

  const url = new URL(`${geocoderBaseUrl()}/reverse`);
  url.searchParams.set("lat", String(coords.latitude));
  url.searchParams.set("lon", String(coords.longitude));
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");

  try {
    const response = await throttledUpstreamFetch(url.toString());
    if (!response.ok) {
      return { ok: false, status: 502, error: "Could not look up street details for this pin." };
    }
    const raw = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const place = raw && !("error" in raw) ? parseNominatimPlace(raw) : null;
    if (reverseCache.size > 500) reverseCache.clear();
    reverseCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, result: place });
    return { ok: true, place };
  } catch {
    return { ok: false, status: 502, error: "Location lookup timed out. You can still type your address below." };
  }
}
