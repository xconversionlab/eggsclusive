import type { Sql } from "./db";

export type Coordinates = {
  latitude: number;
  longitude: number;
};

export type RequestedQuantities = {
  egg: number;
  water: number;
  milk: number;
  curd: number;
};

export type ZoneCandidateDiagnostic = {
  zoneId: string;
  zoneName: string;
  vendorId: string;
  vendorName: string;
  vendorPhone: string;
  vendorStatus: string;
  acceptingOrders: boolean;
  withinHours: boolean;
  opensAt: string;
  closesAt: string;
  zoneEnabled: boolean;
  zoneApproved: boolean;
  priority: number;
  activeOrders: number;
  distanceMeters: number;
  radiusMeters: number;
  insideRadius: boolean;
  stockSufficient: boolean;
  stockIssues: string[];
  eligible: boolean;
  exclusionReason: string | null;
};

export type EligibilityResult = {
  deliverable: boolean;
  reasonCode:
    | "eligible"
    | "invalid_coordinates"
    | "no_active_zones"
    | "outside_service_area"
    | "vendor_closed_or_paused"
    | "insufficient_stock";
  customerMessage: string;
  selectedVendor: {
    id: string;
    name: string;
    phone: string;
    zoneId: string;
    zoneName: string;
    distanceMeters: number;
    priority: number;
  } | null;
  coveringZoneCount: number;
  nearestZoneDistanceMeters: number | null;
  candidates: ZoneCandidateDiagnostic[];
};

const EARTH_RADIUS_METERS = 6371008.8;

export function validateCoordinates(latitude: unknown, longitude: unknown): Coordinates | null {
  if (typeof latitude !== "number" || typeof longitude !== "number") return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  if (latitude === 0 && longitude === 0) return null;
  return { latitude, longitude };
}

export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

function parseMinutes(hhmm: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function getIstMinutesOfDay(date: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return hour * 60 + minute;
}

export function isWithinOperatingHours(
  opensAt: string,
  closesAt: string,
  nowDate: Date = new Date(),
): boolean {
  const openMinutes = parseMinutes(opensAt);
  const closeMinutes = parseMinutes(closesAt);
  if (openMinutes === null || closeMinutes === null) return true;
  if (openMinutes === closeMinutes) return true; // 24-hour schedule
  const current = getIstMinutesOfDay(nowDate);
  if (openMinutes < closeMinutes) {
    return current >= openMinutes && current <= closeMinutes;
  }
  // Overnight operating window
  return current >= openMinutes || current <= closeMinutes;
}

type RawZoneRow = {
  zone_id: string;
  zone_name: string;
  center_latitude: number;
  center_longitude: number;
  radius_meters: number;
  zone_enabled: boolean;
  admin_approved: boolean;
  vendor_id: string;
  vendor_name: string;
  vendor_phone: string;
  vendor_status: string;
  accepting_orders: boolean;
  opens_at: string;
  closes_at: string;
  priority: number;
  vendor_created_at: string;
  active_orders: number;
};

type RawInventoryRow = {
  vendor_id: string;
  product_key: "egg" | "water" | "milk" | "curd";
  stock_units: number;
  available: boolean;
};

export async function evaluateDeliveryEligibility(
  sql: Sql,
  params: {
    latitude: unknown;
    longitude: unknown;
    quantities?: Partial<RequestedQuantities>;
    requireInventory?: boolean;
    now?: Date;
  },
): Promise<EligibilityResult> {
  const coords = validateCoordinates(params.latitude, params.longitude);
  if (!coords) {
    return {
      deliverable: false,
      reasonCode: "invalid_coordinates",
      customerMessage: "Pin a valid delivery location on the map to check serviceability.",
      selectedVendor: null,
      coveringZoneCount: 0,
      nearestZoneDistanceMeters: null,
      candidates: [],
    };
  }

  const now = params.now ?? new Date();
  const requireInventory = params.requireInventory !== false;
  const requested: RequestedQuantities = {
    egg: Math.max(0, Number(params.quantities?.egg ?? 0)),
    water: Math.max(0, Number(params.quantities?.water ?? 0)),
    milk: Math.max(0, Number(params.quantities?.milk ?? 0)),
    curd: Math.max(0, Number(params.quantities?.curd ?? 0)),
  };
  const hasProductRequirements =
    requireInventory &&
    (requested.egg > 0 || requested.water > 0 || requested.milk > 0 || requested.curd > 0);

  const [zoneRows, inventoryRows] = await Promise.all([
    sql.query<RawZoneRow>(
      `select z.id as zone_id,
              z.name as zone_name,
              z.center_latitude,
              z.center_longitude,
              z.radius_meters,
              z.enabled as zone_enabled,
              z.admin_approved,
              v.id as vendor_id,
              v.name as vendor_name,
              v.phone as vendor_phone,
              v.status as vendor_status,
              v.accepting_orders,
              v.opens_at,
              v.closes_at,
              coalesce(v.priority, 100) as priority,
              v.created_at as vendor_created_at,
              (select count(*)::int
                 from native_orders o
                where o.vendor_id = v.id
                  and o.status in ('placed', 'accepted', 'preparing', 'out_for_delivery')) as active_orders
         from native_vendor_delivery_zones z
         join native_vendors v on v.id = z.vendor_id
        order by coalesce(v.priority, 100) asc, v.created_at asc, z.created_at asc`,
    ),
    sql.query<RawInventoryRow>(
      `select vendor_id, product_key, stock_units, available
         from native_vendor_inventory`,
    ),
  ]);

  if (zoneRows.length === 0) {
    return {
      deliverable: false,
      reasonCode: "no_active_zones",
      customerMessage: "We're not delivering here yet.",
      selectedVendor: null,
      coveringZoneCount: 0,
      nearestZoneDistanceMeters: null,
      candidates: [],
    };
  }

  const inventoryMap = new Map<string, Map<string, { stockUnits: number; available: boolean }>>();
  for (const row of inventoryRows) {
    let vendorInv = inventoryMap.get(String(row.vendor_id));
    if (!vendorInv) {
      vendorInv = new Map();
      inventoryMap.set(String(row.vendor_id), vendorInv);
    }
    vendorInv.set(String(row.product_key), {
      stockUnits: Number(row.stock_units ?? 0),
      available: Boolean(row.available),
    });
  }

  const vendorCreatedAtById = new Map<string, number>();
  let nearestZoneDistanceMeters: number | null = null;

  const candidates: ZoneCandidateDiagnostic[] = zoneRows.map((row) => {
    const distanceExact = haversineDistanceMeters(
      coords.latitude,
      coords.longitude,
      Number(row.center_latitude),
      Number(row.center_longitude),
    );
    const distanceMeters = Math.round(distanceExact);
    const radiusMeters = Number(row.radius_meters);
    const insideRadius = distanceExact <= radiusMeters;
    const zoneEnabled = Boolean(row.zone_enabled);
    const zoneApproved = Boolean(row.admin_approved);
    const withinHours = isWithinOperatingHours(String(row.opens_at), String(row.closes_at), now);
    const vendorApproved = String(row.vendor_status) === "approved";
    const acceptingOrders = Boolean(row.accepting_orders);
    vendorCreatedAtById.set(String(row.vendor_id), new Date(String(row.vendor_created_at)).getTime());

    if (
      zoneEnabled &&
      zoneApproved &&
      vendorApproved &&
      (nearestZoneDistanceMeters === null || distanceMeters < nearestZoneDistanceMeters)
    ) {
      nearestZoneDistanceMeters = distanceMeters;
    }

    const vendorInv = inventoryMap.get(String(row.vendor_id));
    const stockIssues: string[] = [];
    if (hasProductRequirements) {
      for (const product of ["egg", "water", "milk", "curd"] as const) {
        const needed = requested[product];
        if (needed <= 0) continue;
        const item = vendorInv?.get(product);
        if (!item || !item.available) {
          stockIssues.push(`${product} unavailable`);
        } else if (item.stockUnits < needed) {
          stockIssues.push(`${product} stock (${item.stockUnits}) < requested (${needed})`);
        }
      }
    }
    const stockSufficient = stockIssues.length === 0;

    let exclusionReason: string | null = null;
    if (!zoneApproved) {
      exclusionReason = "Zone awaiting admin approval";
    } else if (!zoneEnabled) {
      exclusionReason = "Zone disabled";
    } else if (!vendorApproved) {
      exclusionReason = `Vendor status is ${row.vendor_status}`;
    } else if (!insideRadius) {
      exclusionReason = `Outside ${radiusMeters}m radius (${distanceMeters}m away)`;
    } else if (!acceptingOrders) {
      exclusionReason = "Vendor not accepting orders";
    } else if (!withinHours) {
      exclusionReason = `Outside operating hours (${row.opens_at}–${row.closes_at} IST)`;
    } else if (!stockSufficient) {
      exclusionReason = `Insufficient stock: ${stockIssues.join(", ")}`;
    }

    return {
      zoneId: String(row.zone_id),
      zoneName: String(row.zone_name),
      vendorId: String(row.vendor_id),
      vendorName: String(row.vendor_name),
      vendorPhone: String(row.vendor_phone),
      vendorStatus: String(row.vendor_status),
      acceptingOrders,
      withinHours,
      opensAt: String(row.opens_at),
      closesAt: String(row.closes_at),
      zoneEnabled,
      zoneApproved,
      priority: Number(row.priority ?? 100),
      activeOrders: Number(row.active_orders ?? 0),
      distanceMeters,
      radiusMeters,
      insideRadius,
      stockSufficient,
      stockIssues,
      eligible: exclusionReason === null,
      exclusionReason,
    };
  });

  const approvedEnabledInside = candidates.filter(
    (c) => c.zoneApproved && c.zoneEnabled && c.vendorStatus === "approved" && c.insideRadius,
  );
  const eligible = approvedEnabledInside.filter((c) => c.eligible);

  eligible.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.distanceMeters !== b.distanceMeters) return a.distanceMeters - b.distanceMeters;
    if (a.activeOrders !== b.activeOrders) return a.activeOrders - b.activeOrders;
    const createdA = vendorCreatedAtById.get(a.vendorId) ?? 0;
    const createdB = vendorCreatedAtById.get(b.vendorId) ?? 0;
    return createdA - createdB;
  });

  if (eligible.length > 0) {
    const winner = eligible[0];
    return {
      deliverable: true,
      reasonCode: "eligible",
      customerMessage: "Delivery available",
      selectedVendor: {
        id: winner.vendorId,
        name: winner.vendorName,
        phone: winner.vendorPhone,
        zoneId: winner.zoneId,
        zoneName: winner.zoneName,
        distanceMeters: winner.distanceMeters,
        priority: winner.priority,
      },
      coveringZoneCount: eligible.length,
      nearestZoneDistanceMeters: winner.distanceMeters,
      candidates,
    };
  }

  if (approvedEnabledInside.length === 0) {
    return {
      deliverable: false,
      reasonCode: "outside_service_area",
      customerMessage: "We're not delivering here yet.",
      selectedVendor: null,
      coveringZoneCount: 0,
      nearestZoneDistanceMeters,
      candidates,
    };
  }

  const openAcceptingInside = approvedEnabledInside.filter((c) => c.acceptingOrders && c.withinHours);
  if (openAcceptingInside.length === 0) {
    return {
      deliverable: false,
      reasonCode: "vendor_closed_or_paused",
      customerMessage: "Local delivery partners for this area are currently closed or paused.",
      selectedVendor: null,
      coveringZoneCount: 0,
      nearestZoneDistanceMeters,
      candidates,
    };
  }

  return {
    deliverable: false,
    reasonCode: "insufficient_stock",
    customerMessage: "The requested item quantities are currently out of stock for this delivery area.",
    selectedVendor: null,
    coveringZoneCount: 0,
    nearestZoneDistanceMeters,
    candidates,
  };
}
