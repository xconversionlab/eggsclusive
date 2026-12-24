import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  Activity,
  AlertCircle,
  Boxes,
  Check,
  CircleDollarSign,
  ClipboardList,
  Egg,
  History,
  KeyRound,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  MapPin,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
  Store,
  Ticket,
  Trash2,
  Truck,
  Users,
} from "lucide-react";
import {
  DeliveryMap,
  type MapCoords,
  type MapVendorMarker,
  type MapZoneOverlay,
} from "@/components/map/DeliveryMap";

type Stats = {
  orders: { total: number; open: number; delivered: number; deliveredValuePaise: number; today: number };
  vendors: { total: number; pending: number; approved: number; suspended: number };
  customers: number;
  openComplaints: number;
};

type Vendor = {
  id: string;
  name: string;
  phone: string;
  status: "pending" | "approved" | "suspended";
  servicePincodes: string[];
  acceptingOrders: boolean;
  opensAt: string;
  closesAt: string;
  shopLatitude: number | null;
  shopLongitude: number | null;
  shopAddress: string;
  priority: number;
  createdAt: number;
};

type CoverageVendor = Vendor & {
  activeOrders: number;
  inventory: Array<{ productKey: string; stockUnits: number; lowStockAt: number; available: boolean }>;
};

type CoverageZone = {
  id: string;
  vendorId: string;
  vendorName: string;
  vendorStatus: string;
  vendorAcceptingOrders: boolean;
  vendorPriority: number;
  name: string;
  centerLatitude: number;
  centerLongitude: number;
  radiusMeters: number;
  enabled: boolean;
  adminApproved: boolean;
  createdAt: number;
  updatedAt: number;
};

type CoverageRequest = {
  id: string;
  vendorId: string;
  vendorName: string;
  zoneId: string | null;
  requestType: string;
  name: string;
  centerLatitude: number;
  centerLongitude: number;
  radiusMeters: number;
  proposedEnabled: boolean;
  note: string;
  status: "pending" | "approved" | "rejected";
  adminNote: string;
  createdAt: number;
  reviewedAt: number | null;
};

type CoverageAuditLog = {
  id: string;
  actorType: string;
  actorId: string;
  action: string;
  vendorId: string | null;
  vendorName: string | null;
  zoneId: string | null;
  requestId: string | null;
  details: Record<string, unknown>;
  createdAt: number;
};

type CoverageCheckCandidate = {
  zoneId: string;
  zoneName: string;
  vendorId: string;
  vendorName: string;
  priority: number;
  distanceMeters: number;
  radiusMeters: number;
  insideRadius: boolean;
  acceptingOrders: boolean;
  withinHours: boolean;
  stockSufficient: boolean;
  eligible: boolean;
  exclusionReason: string | null;
};

type CoverageCheckResult = {
  deliverable: boolean;
  reasonCode: string;
  customerMessage: string;
  selectedVendor: {
    id: string;
    name: string;
    zoneName: string;
    distanceMeters: number;
    priority: number;
  } | null;
  coveringZoneCount: number;
  candidates: CoverageCheckCandidate[];
};

type SuperOrder = {
  id: string;
  everDeclined?: boolean;
  customerName: string;
  phone: string;
  eggQuantity: number;
  waterCanQuantity: number;
  milkQuantity: number;
  curdQuantity: number;
  totalPaise: number;
  paymentMethod: string;
  paymentStatus: string;
  status: string;
  partnerName: string;
  partnerPhone: string;
  deliveryAddress: string;
  createdAt: number;
  vendorId: string | null;
  vendorName: string;
  additionalItems: Array<{ productKey: string; productName: string; iconEmoji: string; packLabel: string; unitPricePaise: number; quantity: number; lineTotalPaise: number }>;
};

type Complaint = {
  id: string;
  customerName: string;
  phone: string;
  message: string;
  status: string;
  createdAt: number;
};

type InventoryRow = {
  vendorId: string;
  vendorName: string;
  vendorStatus: string;
  productKey: string;
  stockUnits: number;
  lowStockAt: number;
  available: boolean;
  updatedAt: number;
};

type CatalogProduct = {
  productKey: string;
  productName: string;
  iconEmoji: string;
  unitPricePaise: number;
  packLabel: string;
  enabled: boolean;
  sortOrder: number;
  maxPerOrder: number;
  updatedAt?: number;
};

type Tab = "overview" | "coverage" | "orders" | "vendors" | "support" | "inventory" | "catalog";

const API = "/api/superadmin";
const DEFAULT_CENTER: MapCoords = { latitude: 13.0067, longitude: 80.2571 };
const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(paise / 100);
const dateTime = (timestamp: number) =>
  new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestamp));

const EMPTY_STATS: Stats = {
  orders: { total: 0, open: 0, delivered: 0, deliveredValuePaise: 0, today: 0 },
  vendors: { total: 0, pending: 0, approved: 0, suspended: 0 },
  customers: 0,
  openComplaints: 0,
};

async function api<T>(_key: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(API + path, {
    ...init,
    cache: "no-store",
    headers: {
      "content-type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const data = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!response.ok || !data.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

function statusStyle(status: string) {
  if (["approved", "delivered", "resolved", "paid"].includes(status)) return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (["pending", "placed", "open", "in_progress", "accepted", "preparing"].includes(status)) return "border-amber-200 bg-amber-50 text-amber-800";
  if (["suspended", "cancelled", "closed", "rejected"].includes(status)) return "border-rose-200 bg-rose-50 text-rose-700";
  return "border-slate-200 bg-slate-50 text-slate-600";
}

function Status({ value }: { value: string }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-bold capitalize ${statusStyle(value)}`}>
      {value.replaceAll("_", " ")}
    </span>
  );
}

function Metric({ label, value, hint, icon: Icon }: {
  label: string;
  value: string;
  hint: string;
  icon: typeof Activity;
}) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.055] p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-semibold text-slate-400">{label}</p>
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-sky-400/10 text-sky-300">
          <Icon size={17} />
        </span>
      </div>
      <p className="mt-3 text-2xl font-extrabold tracking-tight text-white">{value}</p>
      <p className="mt-1 text-[11px] text-slate-400">{hint}</p>
    </div>
  );
}

function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:p-5 ${className}`}>{children}</section>;
}

function ActionButton({ children, onClick, disabled, tone = "dark", type = "button" }: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: "dark" | "blue" | "line" | "danger";
  type?: "button" | "submit";
}) {
  const tones = {
    dark: "bg-slate-950 text-white hover:bg-slate-800",
    blue: "bg-sky-600 text-white hover:bg-sky-500",
    line: "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
    danger: "bg-rose-600 text-white hover:bg-rose-500",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-3.5 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-45 ${tones[tone]}`}
    >
      {children}
    </button>
  );
}

export function SuperAdminApp() {
  const [secretInput, setSecretInput] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState<"loading" | "login" | "setup" | "recover">("loading");
  const [recoveryAvailable, setRecoveryAvailable] = useState(false);
  const [secret, setSecret] = useState("");
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [orders, setOrders] = useState<SuperOrder[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [inventory, setInventory] = useState<InventoryRow[]>([]);

  // Coverage state
  const [coverageVendors, setCoverageVendors] = useState<CoverageVendor[]>([]);
  const [zones, setZones] = useState<CoverageZone[]>([]);
  const [coverageRequests, setCoverageRequests] = useState<CoverageRequest[]>([]);
  const [auditLogs, setAuditLogs] = useState<CoverageAuditLog[]>([]);
  const [mapPin, setMapPin] = useState<MapCoords>(DEFAULT_CENTER);
  const [coverageCheck, setCoverageCheck] = useState<CoverageCheckResult | null>(null);
  const [zoneForm, setZoneForm] = useState({
    editingId: "",
    vendorId: "",
    name: "",
    centerLatitude: String(DEFAULT_CENTER.latitude),
    centerLongitude: String(DEFAULT_CENTER.longitude),
    radiusKm: "3",
    enabled: true,
    adminApproved: true,
  });
  const [priorityDraft, setPriorityDraft] = useState<Record<string, string>>({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [assignment, setAssignment] = useState<Record<string, string>>({});
  const [ticketStatus, setTicketStatus] = useState<Record<string, string>>({});
  const [inventoryDraft, setInventoryDraft] = useState<Record<string, { stockUnits: string; lowStockAt: string; available: boolean }>>({});
  const [vendorForm, setVendorForm] = useState({ name: "", phone: "", pincodes: "" });
  const [catalogDraft, setCatalogDraft] = useState<CatalogProduct[]>([]);
  const iconChoices = ["🥚", "💧", "🥛", "🥣", "🍞", "🥬", "🍎", "🍌", "🥕", "🧃", "🧴", "🧼", "🧻", "🍚", "🫙", "📦"];

  async function loadAll(key: string) {
    setBusy(true);
    setError("");
    try {
      const [dashboard, vendorData, orderData, supportData, inventoryData, catalogData, coverageData] = await Promise.all([
        api<{ stats: Stats }>(key, "/dashboard"),
        api<{ vendors: Vendor[] }>(key, "/vendors"),
        api<{ orders: SuperOrder[] }>(key, "/orders"),
        api<{ complaints: Complaint[] }>(key, "/complaints"),
        api<{ inventory: InventoryRow[] }>(key, "/inventory"),
        api<{ catalog: CatalogProduct[] }>(key, "/catalog"),
        api<{
          vendors: CoverageVendor[];
          zones: CoverageZone[];
          requests: CoverageRequest[];
          auditLogs: CoverageAuditLog[];
        }>(key, "/coverage"),
      ]);
      setStats(dashboard.stats);
      setVendors(vendorData.vendors);
      setOrders(orderData.orders);
      setComplaints(supportData.complaints);
      setInventory(inventoryData.inventory);

      setCoverageVendors(coverageData.vendors);
      setZones(coverageData.zones);
      setCoverageRequests(coverageData.requests);
      setAuditLogs(coverageData.auditLogs);
      setPriorityDraft(Object.fromEntries(coverageData.vendors.map((v) => [v.id, String(v.priority)])));
      if (!zoneForm.vendorId && coverageData.vendors[0]) {
        setZoneForm((f) => ({ ...f, vendorId: coverageData.vendors[0].id }));
      }

      setAssignment(Object.fromEntries(orderData.orders.map((order) => [order.id, order.vendorId ?? ""])));
      setTicketStatus(Object.fromEntries(supportData.complaints.map((ticket) => [ticket.id, ticket.status])));
      setInventoryDraft(Object.fromEntries(inventoryData.inventory.map((item) => [
        item.vendorId + ":" + item.productKey,
        { stockUnits: String(item.stockUnits), lowStockAt: String(item.lowStockAt), available: item.available },
      ])));
      setCatalogDraft(catalogData.catalog.map((item) => ({ ...item })));
      setSecret(key);
      setConnected(true);
      setNotice("Platform data refreshed.");
    } catch (value) {
      setError(value instanceof Error ? value.message : "Could not connect to Super Admin.");
      setConnected(false);
    } finally {
      setBusy(false);
    }
  }

  async function refreshCoverageOnly(key = secret) {
    if (!key) return;
    const coverageData = await api<{
      vendors: CoverageVendor[];
      zones: CoverageZone[];
      requests: CoverageRequest[];
      auditLogs: CoverageAuditLog[];
    }>(key, "/coverage");
    setCoverageVendors(coverageData.vendors);
    setZones(coverageData.zones);
    setCoverageRequests(coverageData.requests);
    setAuditLogs(coverageData.auditLogs);
    setPriorityDraft(Object.fromEntries(coverageData.vendors.map((v) => [v.id, String(v.priority)])));
  }

  useEffect(() => {
    void (async () => {
      try {
        const status = await api<{ setupRequired: boolean; recoveryAvailable: boolean; authenticated: boolean }>("", "/auth/status");
        setAuthMode(status.setupRequired ? "setup" : "login");
        setRecoveryAvailable(status.recoveryAvailable);
        if (status.authenticated) await loadAll("session");
      } catch (value) {
        setError(value instanceof Error ? value.message : "Unable to check access. Refresh to retry.");
      }
    })();
  }, []);

  async function connect(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("", "/auth/" + authMode, { method: "POST", body: JSON.stringify({ email, password, setupKey: secretInput }) });
      setSecretInput("");
      setPassword("");
      setAuthMode("login");
      setRecoveryAvailable(false);
      await loadAll("session");
    } catch (value) {
      setError(value instanceof Error ? value.message : "Sign in failed.");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await api("", "/auth/logout", { method: "POST", body: "{}" });
      setConnected(false);
      setSecret("");
      setSecretInput("");
      setPassword("");
      setNotice("");
      setError("");
    } catch (value) {
      setError(value instanceof Error ? value.message : "Could not sign out. Try again.");
    }
  }

  async function refresh() {
    if (secret) await loadAll(secret);
  }

  async function mutate(id: string, path: string, body: unknown, done: (value: any) => void | Promise<void>, message: string) {
    setBusyId(id);
    setError("");
    setNotice("");
    try {
      const result = await api<any>(secret, path, { method: "POST", body: JSON.stringify(body) });
      await done(result);
      setNotice(message);
    } catch (value) {
      setError(value instanceof Error ? value.message : "Could not save the change.");
    } finally {
      setBusyId("");
    }
  }

  async function setVendorStatus(vendor: Vendor, status: Vendor["status"]) {
    await mutate(
      vendor.id,
      `/vendors/${encodeURIComponent(vendor.id)}/status`,
      { status },
      async (result) => {
        setVendors((items) => items.map((item) => (item.id === vendor.id ? result.vendor : item)));
        setStats((previous) => {
          const next = { ...previous.vendors };
          next[vendor.status] = Math.max(0, next[vendor.status] - 1);
          next[status] += 1;
          return { ...previous, vendors: next };
        });
        await refreshCoverageOnly();
      },
      `${vendor.name} is now ${status}.`,
    );
  }

  async function createVendor(event: FormEvent) {
    event.preventDefault();
    const pins = [...new Set(vendorForm.pincodes.split(/[\s,;]+/).map((v) => v.trim()).filter(Boolean))];
    await mutate(
      "new-vendor",
      "/vendors",
      { name: vendorForm.name, phone: vendorForm.phone, servicePincodes: pins },
      async (result) => {
        setVendors((items) => [result.vendor, ...items.filter((item) => item.id !== result.vendor.id)]);
        setStats((previous) => ({
          ...previous,
          vendors: { ...previous.vendors, total: previous.vendors.total + 1, pending: previous.vendors.pending + 1 },
        }));
        setVendorForm({ name: "", phone: "", pincodes: "" });
        await refreshCoverageOnly();
      },
      "Vendor application saved as pending approval.",
    );
  }

  async function saveZone(event: FormEvent) {
    event.preventDefault();
    const radiusMeters = Math.round(Number(zoneForm.radiusKm) * 1000);
    const payload = {
      vendorId: zoneForm.vendorId,
      name: zoneForm.name.trim(),
      centerLatitude: Number(zoneForm.centerLatitude),
      centerLongitude: Number(zoneForm.centerLongitude),
      radiusMeters,
      enabled: zoneForm.enabled,
      adminApproved: zoneForm.adminApproved,
    };
    const path = zoneForm.editingId
      ? `/zones/${encodeURIComponent(zoneForm.editingId)}`
      : "/zones";
    await mutate(
      zoneForm.editingId || "new-zone",
      path,
      payload,
      async () => {
        setZoneForm((f) => ({ ...f, editingId: "", name: "" }));
        await refreshCoverageOnly();
      },
      zoneForm.editingId ? "Delivery zone updated." : "Delivery zone created.",
    );
  }

  async function toggleZoneFlag(zone: CoverageZone, patch: { enabled?: boolean; adminApproved?: boolean }) {
    await mutate(
      zone.id,
      `/zones/${encodeURIComponent(zone.id)}`,
      patch,
      async () => {
        await refreshCoverageOnly();
      },
      `Updated zone ${zone.name}.`,
    );
  }

  async function deleteZone(zone: CoverageZone) {
    await mutate(
      zone.id,
      `/zones/${encodeURIComponent(zone.id)}/delete`,
      {},
      async () => {
        await refreshCoverageOnly();
      },
      `Deleted zone ${zone.name}.`,
    );
  }

  async function saveVendorPriority(vendorId: string) {
    const priority = Math.round(Number(priorityDraft[vendorId]));
    await mutate(
      `prio:${vendorId}`,
      `/vendors/${encodeURIComponent(vendorId)}/priority`,
      { priority },
      async () => {
        await refreshCoverageOnly();
      },
      `Updated vendor priority rank to ${priority}.`,
    );
  }

  async function toggleVendorAccepting(vendor: CoverageVendor) {
    const next = !vendor.acceptingOrders;
    await mutate(
      `accept:${vendor.id}`,
      `/vendors/${encodeURIComponent(vendor.id)}/accepting-orders`,
      { acceptingOrders: next },
      async () => {
        await refreshCoverageOnly();
      },
      next ? `${vendor.name} resumed accepting orders.` : `${vendor.name} emergency paused.`,
    );
  }

  async function pinVendorShopFromMap(vendor: CoverageVendor) {
    await mutate(
      `loc:${vendor.id}`,
      `/vendors/${encodeURIComponent(vendor.id)}/location`,
      {
        shopLatitude: mapPin.latitude,
        shopLongitude: mapPin.longitude,
        shopAddress: vendor.shopAddress || "Pinned via Super Admin",
      },
      async () => {
        await refreshCoverageOnly();
      },
      `Updated shop coordinates for ${vendor.name}.`,
    );
  }

  async function reviewCoverageRequest(req: CoverageRequest, decision: "approved" | "rejected") {
    await mutate(
      `req:${req.id}`,
      `/coverage-requests/${encodeURIComponent(req.id)}/review`,
      { decision, adminNote: reviewNotes[req.id] ?? "" },
      async () => {
        await refreshCoverageOnly();
      },
      `Coverage proposal ${decision}.`,
    );
  }

  async function runCoverageTester() {
    setBusyId("coverage-check");
    setError("");
    try {
      const res = await api<{ ok: true } & CoverageCheckResult>(secret, "/coverage/check", {
        method: "POST",
        body: JSON.stringify({
          latitude: mapPin.latitude,
          longitude: mapPin.longitude,
          quantities: { egg: 10 },
        }),
      });
      setCoverageCheck(res);
    } catch (value) {
      setError(value instanceof Error ? value.message : "Could not check coordinate serviceability.");
    } finally {
      setBusyId("");
    }
  }

  async function assignOrder(order: SuperOrder) {
    const vendorId = assignment[order.id];
    if (!vendorId) {
      setError("Choose an approved vendor before assigning the order.");
      return;
    }
    await mutate(
      order.id,
      `/orders/${encodeURIComponent(order.id)}/assign`,
      { vendorId },
      (result) => {
        const vendor = vendors.find((item) => item.id === vendorId);
        setOrders((items) =>
          items.map((item) =>
            item.id === order.id ? { ...item, vendorId, vendorName: result.vendorName ?? vendor?.name ?? "" } : item,
          ),
        );
      },
      "Order assigned successfully.",
    );
  }

  async function saveTicket(ticket: Complaint) {
    const status = ticketStatus[ticket.id] ?? ticket.status;
    await mutate(
      ticket.id,
      `/complaints/${encodeURIComponent(ticket.id)}/status`,
      { status },
      (result) => {
        setComplaints((items) => items.map((item) => (item.id === ticket.id ? result.complaint : item)));
      },
      "Support ticket updated.",
    );
  }

  async function saveInventory(item: InventoryRow) {
    const id = item.vendorId + ":" + item.productKey;
    const draft = inventoryDraft[id];
    await mutate(
      id,
      `/inventory/${encodeURIComponent(item.vendorId)}/${encodeURIComponent(item.productKey)}`,
      {
        stockUnits: Number(draft.stockUnits),
        lowStockAt: Number(draft.lowStockAt),
        available: draft.available,
      },
      (result) => {
        setInventory((items) =>
          items.map((current) =>
            current.vendorId === item.vendorId && current.productKey === item.productKey
              ? { ...current, stockUnits: result.stockUnits, lowStockAt: result.lowStockAt, available: result.available, updatedAt: Date.now() }
              : current,
          ),
        );
      },
      `${item.vendorName} · ${item.productKey} stock saved.`,
    );
  }

  async function saveCatalog(event: FormEvent) {
    event.preventDefault();
    const payload = {
      products: catalogDraft.map((item, index) => ({
        productKey: item.productKey.trim(),
        productName: item.productName.trim(),
        iconEmoji: item.iconEmoji,
        unitPricePaise: Math.round(Number(item.unitPricePaise || 0)),
        packLabel: item.packLabel.trim(),
        enabled: item.enabled,
        sortOrder: index * 10,
        maxPerOrder: item.maxPerOrder,
      })),
    };
    await mutate(
      "catalog",
      "/catalog",
      payload,
      async (result) => {
        if (result.catalog) setCatalogDraft(result.catalog);
        const refreshed = await api<{ inventory: InventoryRow[] }>(secret, "/inventory");
        setInventory(refreshed.inventory);
        setInventoryDraft(Object.fromEntries(refreshed.inventory.map((item) => [
          item.vendorId + ":" + item.productKey,
          { stockUnits: String(item.stockUnits), lowStockAt: String(item.lowStockAt), available: item.available },
        ])));
      },
      "Customer catalogue saved. Customer ordering reflects availability; existing orders and stock are retained.",
    );
  }

  function addCatalogProduct() {
    const nextNumber = catalogDraft.length + 1;
    setCatalogDraft((items) => [...items, {
      productKey: `new_product_${Date.now().toString(36)}`,
      productName: "",
      iconEmoji: "📦",
      unitPricePaise: 0,
      packLabel: "",
      enabled: false,
      sortOrder: nextNumber * 10,
      maxPerOrder: 60,
    }]);
  }

  function updateCatalogProduct(productKey: string, patch: Partial<CatalogProduct>) {
    setCatalogDraft((items) => items.map((item) => item.productKey === productKey ? { ...item, ...patch } : item));
  }

  const pendingCoverageCount = useMemo(
    () => coverageRequests.filter((r) => r.status === "pending").length,
    [coverageRequests],
  );

  const coverageOverlays: MapZoneOverlay[] = useMemo(() => {
    const base: MapZoneOverlay[] = zones.map((z) => ({
      id: z.id,
      name: z.name,
      vendorName: z.vendorName,
      centerLatitude: z.centerLatitude,
      centerLongitude: z.centerLongitude,
      radiusMeters: z.radiusMeters,
      enabled: z.enabled,
      adminApproved: z.adminApproved,
      selected: zoneForm.editingId === z.id,
    }));
    const lat = Number(zoneForm.centerLatitude);
    const lng = Number(zoneForm.centerLongitude);
    const radiusKm = Number(zoneForm.radiusKm);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(radiusKm) && radiusKm > 0) {
      base.push({
        id: "draft-admin-zone",
        name: zoneForm.name || "Zone preview",
        centerLatitude: lat,
        centerLongitude: lng,
        radiusMeters: Math.max(100, Math.round(radiusKm * 1000)),
        enabled: true,
        adminApproved: false,
        color: "#0f766e",
        selected: true,
      });
    }
    return base;
  }, [zones, zoneForm]);

  const coverageVendorMarkers: MapVendorMarker[] = useMemo(
    () =>
      coverageVendors
        .filter((v) => v.shopLatitude !== null && v.shopLongitude !== null)
        .map((v) => ({
          id: v.id,
          name: `${v.name} (P${v.priority})`,
          latitude: v.shopLatitude!,
          longitude: v.shopLongitude!,
          acceptingOrders: v.acceptingOrders,
          status: v.status,
        })),
    [coverageVendors],
  );

  const visibleOrders = useMemo(
    () =>
      orders.filter((order) => {
        const matchesQuery = [order.id, order.customerName, order.phone, order.vendorName, order.deliveryAddress]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase());
        return matchesQuery && (statusFilter === "all" || order.status === statusFilter || (statusFilter === "declined" && order.everDeclined));
      }),
    [orders, query, statusFilter],
  );

  const visibleVendors = useMemo(
    () =>
      vendors.filter((vendor) =>
        [vendor.name, vendor.phone, vendor.id, ...vendor.servicePincodes]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
      ),
    [vendors, query],
  );

  const tabs: { id: Tab; label: string; icon: typeof LayoutDashboard; count?: number }[] = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "coverage", label: "Delivery Coverage", icon: MapPin, count: pendingCoverageCount },
    { id: "orders", label: "Orders", icon: ClipboardList, count: stats.orders.open },
    { id: "vendors", label: "Vendors", icon: Store, count: stats.vendors.pending },
    { id: "support", label: "Support", icon: Ticket, count: stats.openComplaints },
    { id: "inventory", label: "Inventory", icon: Boxes },
    { id: "catalog", label: "Catalogue", icon: Package },
  ];

  if (!connected) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#071426] px-4 py-10 text-white">
        <div className="w-full max-w-md">
          <div className="mb-7 flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-sky-400 text-[#071426]">
              <Egg size={25} />
            </div>
            <div>
              <p className="text-[10px] font-extrabold tracking-[.22em] text-sky-300">SPENCER&apos;S ENTERPRISES</p>
              <p className="text-lg font-bold">Platform Control</p>
            </div>
          </div>
          <div className="rounded-3xl border border-white/10 bg-white/[.06] p-6 shadow-2xl">
            <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-2xl bg-white/10 text-sky-300">
              <LockKeyhole size={22} />
            </div>
            <p className="text-xs font-bold uppercase tracking-[.18em] text-sky-300">Restricted access</p>
            <h1 className="mt-2 text-3xl font-extrabold tracking-tight">Super Admin</h1>
            <p className="mt-2 text-sm leading-6 text-slate-400">
              {authMode === "setup" ? "Use the existing setup key once to create your owner account." : authMode === "recover" ? "Enter the new recovery key and choose a new password." : "Sign in with your registered email and password."}
            </p>
            <form className="mt-6 space-y-3" onSubmit={connect}>
              <label htmlFor="superadmin-email" className="block text-xs font-bold text-slate-300">Email address</label>
              <input id="superadmin-email" type="email" autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} className="min-h-12 w-full rounded-xl border border-white/15 bg-[#0b1d33] px-4 text-sm text-white outline-none focus:border-sky-400" />
              <label htmlFor="superadmin-password" className="block text-xs font-bold text-slate-300">Password</label>
              <input id="superadmin-password" type="password" minLength={12} maxLength={128} required autoComplete={authMode === "login" ? "current-password" : "new-password"} value={password} onChange={event => setPassword(event.target.value)} className="min-h-12 w-full rounded-xl border border-white/15 bg-[#0b1d33] px-4 text-sm text-white outline-none focus:border-sky-400" />
              {authMode === "setup" || authMode === "recover" ? <>
                <label htmlFor="superadmin-key" className="block text-xs font-bold text-slate-300">{authMode === "setup" ? "One-time setup key" : "Recovery key"}</label>
                <input id="superadmin-key" type="password" autoComplete="off" required value={secretInput} onChange={event => setSecretInput(event.target.value)} className="min-h-12 w-full rounded-xl border border-white/15 bg-[#0b1d33] px-4 text-sm text-white outline-none focus:border-sky-400" />
              </> : null}
              {error ? (
                <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200">
                  {error}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={busy || authMode === "loading" || !email.trim() || password.length < 12 || (authMode !== "login" && !secretInput.trim())}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 text-sm font-extrabold text-[#071426] disabled:opacity-50"
              >
                {busy ? <RefreshCw size={16} className="animate-spin" /> : <ShieldCheck size={17} />}
                {busy ? "Verifying access…" : authMode === "loading" ? "Checking access…" : authMode === "setup" ? "Create owner account" : authMode === "recover" ? "Reset password" : "Sign in"}
              </button>
            </form>
            {recoveryAvailable && authMode === "login" ? <button type="button" onClick={() => setAuthMode("recover")} className="mt-4 text-sm text-sky-300">Recover account</button> : null}
            {authMode === "recover" ? <button type="button" onClick={() => setAuthMode("login")} className="mt-4 text-sm text-sky-300">Back to sign in</button> : null}
            <p className="mt-5 flex items-center gap-2 text-[11px] text-slate-500">
              <KeyRound size={13} /> Access is verified by the server on every request.
            </p>
          </div>
          <p className="mt-5 text-center text-[10px] text-slate-500">Spencer&apos;s Enterprises · Private platform administration</p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#f3f6fa] text-[#14243a]">
      <header className="bg-[#071426] text-white">
        <div className="mx-auto max-w-7xl px-4 pb-5 pt-5 md:px-7">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="grid h-11 w-11 place-items-center rounded-2xl bg-sky-400 text-[#071426]">
                <Egg size={23} />
              </div>
              <div>
                <p className="text-[10px] font-extrabold tracking-[.2em] text-sky-300">SPENCER&apos;S ENTERPRISES · PLATFORM</p>
                <h1 className="text-xl font-extrabold">Super Admin</h1>
              </div>
              <span className="ml-1 hidden rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1 text-[10px] font-bold text-emerald-300 sm:inline-flex">
                Authenticated
              </span>
            </div>
            <div className="flex items-center gap-2">
              <ActionButton tone="line" onClick={refresh} disabled={busy}>
                <RefreshCw size={14} className={busy ? "animate-spin" : ""} /> Refresh
              </ActionButton>
              <ActionButton
                tone="line"
                onClick={() => void logout()}
              >
                <LogOut size={14} /> Sign out
              </ActionButton>
            </div>
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Metric label="Total orders" value={String(stats.orders.total)} hint={`${stats.orders.today} received today`} icon={ClipboardList} />
            <Metric label="Open orders" value={String(stats.orders.open)} hint={`${stats.orders.delivered} delivered`} icon={Truck} />
            <Metric label="Delivered value" value={money(stats.orders.deliveredValuePaise)} hint="Value of delivered orders" icon={CircleDollarSign} />
            <Metric label="Customers" value={String(stats.customers)} hint={`${stats.openComplaints} open support tickets`} icon={Users} />
          </div>
        </div>
      </header>

      <div className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-3 py-2 md:px-7" aria-label="Super Admin sections">
          {tabs.map(({ id, label, icon: Icon, count }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setQuery("");
              }}
              className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-xs font-bold transition ${
                tab === id ? "bg-[#071426] text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Icon size={15} /> {label}
              {count ? (
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${tab === id ? "bg-white/15 text-white" : "bg-sky-100 text-sky-800"}`}>
                  {count}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
      </div>

      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-5 md:px-7 md:py-7">
        {error ? (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
            <AlertCircle size={17} className="mt-0.5 shrink-0" />
            {error}
          </div>
        ) : null}
        {notice ? (
          <div role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            <Check size={16} />
            {notice}
          </div>
        ) : null}

        {tab === "overview" ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Metric label="Approved vendors" value={String(stats.vendors.approved)} hint={`${stats.vendors.total} registered vendors`} icon={Store} />
              <Metric label="Pending approval" value={String(stats.vendors.pending)} hint="Vendor applications waiting" icon={Activity} />
              <Metric label="Active zones" value={String(zones.filter((z) => z.enabled && z.adminApproved).length)} hint={`${zones.length} total configured zones`} icon={MapPin} />
              <Metric label="Support queue" value={String(stats.openComplaints)} hint="Open and in progress" icon={Ticket} />
            </div>
            <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
              <Panel>
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-extrabold">Latest orders</h2>
                    <p className="text-xs text-slate-500">Most recent customer activity</p>
                  </div>
                  <button onClick={() => setTab("orders")} className="text-xs font-bold text-sky-700">
                    View all
                  </button>
                </div>
                <div className="space-y-3">
                  {orders.slice(0, 6).map((order) => (
                    <div key={order.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3 last:border-0 last:pb-0">
                      <div className="min-w-0">
                        <p className="text-sm font-bold">
                          {order.id} · {order.customerName}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-slate-500">
                          {order.eggQuantity} eggs · {order.vendorName || "Awaiting vendor"} · {dateTime(order.createdAt)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Status value={order.status} />
                        <strong className="text-sm tabular-nums">{money(order.totalPaise)}</strong>
                      </div>
                    </div>
                  ))}
                  {orders.length === 0 ? <p className="py-5 text-center text-sm text-slate-500">No orders in the database yet.</p> : null}
                </div>
              </Panel>
              <Panel>
                <h2 className="text-lg font-extrabold">Operations shortcuts</h2>
                <p className="mt-1 text-xs text-slate-500">Quick platform actions</p>
                <div className="mt-4 space-y-4">
                  {[
                    ["Order fulfilment", stats.orders.total ? Math.round((stats.orders.delivered / stats.orders.total) * 100) : 0, "of all orders delivered"],
                    ["Vendor approval", stats.vendors.total ? Math.round((stats.vendors.approved / stats.vendors.total) * 100) : 0, "vendors approved"],
                  ].map(([label, value, helper]) => (
                    <div key={String(label)}>
                      <div className="mb-1.5 flex justify-between text-xs">
                        <strong>{label}</strong>
                        <span className="tabular-nums text-slate-500">{value}%</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full bg-sky-500" style={{ width: `${value}%` }} />
                      </div>
                      <p className="mt-1 text-[10px] text-slate-500">{helper}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-5 grid grid-cols-2 gap-2">
                  <button onClick={() => setTab("coverage")} className="rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50">
                    <MapPin size={17} className="text-sky-700" />
                    <strong className="mt-2 block text-sm">Delivery coverage</strong>
                    <span className="text-[10px] text-slate-500">Map zones &amp; priorities</span>
                  </button>
                  <button onClick={() => setTab("support")} className="rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50">
                    <Ticket size={17} className="text-sky-700" />
                    <strong className="mt-2 block text-sm">Support desk</strong>
                    <span className="text-[10px] text-slate-500">Resolve customer issues</span>
                  </button>
                </div>
              </Panel>
            </div>
          </>
        ) : null}

        {tab === "coverage" ? (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-2xl font-extrabold">Delivery coverage &amp; routing control</h2>
                <p className="mt-1 text-sm text-slate-500">
                  Manage active delivery zones, test address coordinates, configure vendor priority ranks (1 = highest), and review vendor proposals.
                </p>
              </div>
              <ActionButton tone="blue" onClick={() => void runCoverageTester()} disabled={busyId === "coverage-check"}>
                <MapPin size={14} /> {busyId === "coverage-check" ? "Testing..." : "Test pinned coordinate"}
              </ActionButton>
            </div>

            <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
              <Panel className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-extrabold">Live coverage map</h3>
                  <span className="font-mono text-xs text-slate-500">
                    Pin: {mapPin.latitude.toFixed(5)}, {mapPin.longitude.toFixed(5)}
                  </span>
                </div>
                <DeliveryMap
                  center={mapPin}
                  pin={mapPin}
                  pinLabel="Admin test / zone center pin"
                  onPinChange={(coords) => {
                    setMapPin(coords);
                    setZoneForm((f) => ({
                      ...f,
                      centerLatitude: String(coords.latitude),
                      centerLongitude: String(coords.longitude),
                    }));
                  }}
                  onPlaceSelect={(place) => {
                    setMapPin({ latitude: place.latitude, longitude: place.longitude });
                    setZoneForm((f) => ({
                      ...f,
                      name: f.name || place.area || place.street,
                      centerLatitude: String(place.latitude),
                      centerLongitude: String(place.longitude),
                    }));
                  }}
                  zones={coverageOverlays}
                  vendorMarkers={coverageVendorMarkers}
                  heightClass="h-80 sm:h-96"
                />

                {coverageCheck ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>
                        Result: {coverageCheck.deliverable ? "DELIVERABLE" : "NOT DELIVERABLE"} ({coverageCheck.reasonCode})
                      </strong>
                      {coverageCheck.selectedVendor ? (
                        <span className="rounded-lg bg-emerald-100 px-2 py-0.5 font-bold text-emerald-800">
                          Winner: {coverageCheck.selectedVendor.name} · Zone {coverageCheck.selectedVendor.zoneName} (P{coverageCheck.selectedVendor.priority}, {coverageCheck.selectedVendor.distanceMeters}m)
                        </span>
                      ) : (
                        <span className="font-semibold text-rose-700">{coverageCheck.customerMessage}</span>
                      )}
                    </div>
                    {coverageCheck.candidates.length > 0 ? (
                      <div className="max-h-40 overflow-y-auto space-y-1">
                        {coverageCheck.candidates.map((c) => (
                          <div key={c.zoneId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                            <span>
                              <strong>{c.zoneName}</strong> ({c.vendorName}, P{c.priority}) · {c.distanceMeters}m / {c.radiusMeters}m
                            </span>
                            <span className={c.eligible ? "font-bold text-emerald-700" : "text-slate-500"}>
                              {c.eligible ? "Eligible" : c.exclusionReason}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </Panel>

              <Panel>
                <h3 className="text-base font-extrabold">
                  {zoneForm.editingId ? "Edit delivery zone" : "Create delivery zone"}
                </h3>
                <form onSubmit={saveZone} className="mt-3 space-y-2.5">
                  <label className="block text-xs font-bold text-slate-500">
                    Vendor
                    <select
                      required
                      disabled={Boolean(zoneForm.editingId)}
                      value={zoneForm.vendorId}
                      onChange={(e) => setZoneForm((f) => ({ ...f, vendorId: e.target.value }))}
                      className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
                    >
                      <option value="">Select vendor...</option>
                      {coverageVendors.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} ({v.status}, P{v.priority})
                        </option>
                      ))}
                    </select>
                  </label>
                  <input
                    required
                    value={zoneForm.name}
                    onChange={(e) => setZoneForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Zone name (e.g. Adyar / Besant Nagar 3km)"
                    maxLength={80}
                    className="min-h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  />
                  <div className="grid grid-cols-3 gap-2">
                    <label className="text-[11px] font-bold text-slate-500">
                      Latitude
                      <input
                        required
                        type="number"
                        step="0.000001"
                        value={zoneForm.centerLatitude}
                        onChange={(e) => setZoneForm((f) => ({ ...f, centerLatitude: e.target.value }))}
                        className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-2 text-xs text-slate-900"
                      />
                    </label>
                    <label className="text-[11px] font-bold text-slate-500">
                      Longitude
                      <input
                        required
                        type="number"
                        step="0.000001"
                        value={zoneForm.centerLongitude}
                        onChange={(e) => setZoneForm((f) => ({ ...f, centerLongitude: e.target.value }))}
                        className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-2 text-xs text-slate-900"
                      />
                    </label>
                    <label className="text-[11px] font-bold text-slate-500">
                      Radius (km)
                      <input
                        required
                        type="number"
                        step="0.1"
                        min="0.1"
                        max="50"
                        value={zoneForm.radiusKm}
                        onChange={(e) => setZoneForm((f) => ({ ...f, radiusKm: e.target.value }))}
                        className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-2 text-xs text-slate-900"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-4 text-xs font-semibold">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={zoneForm.enabled}
                        onChange={(e) => setZoneForm((f) => ({ ...f, enabled: e.target.checked }))}
                      />
                      Enabled
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={zoneForm.adminApproved}
                        onChange={(e) => setZoneForm((f) => ({ ...f, adminApproved: e.target.checked }))}
                      />
                      Admin approved
                    </label>
                  </div>
                  <div className="flex gap-2 pt-1">
                    <ActionButton type="submit" tone="blue" onClick={() => undefined} disabled={busyId === (zoneForm.editingId || "new-zone")}>
                      {zoneForm.editingId ? "Update zone" : "Create zone"}
                    </ActionButton>
                    {zoneForm.editingId ? (
                      <ActionButton
                        tone="line"
                        onClick={() => setZoneForm((f) => ({ ...f, editingId: "", name: "" }))}
                      >
                        Cancel edit
                      </ActionButton>
                    ) : null}
                  </div>
                </form>

                <div className="mt-5 border-t border-slate-200 pt-4">
                  <h4 className="text-sm font-extrabold">Configured zones ({zones.length})</h4>
                  <div className="mt-2 max-h-60 space-y-2 overflow-y-auto">
                    {zones.length === 0 ? (
                      <p className="text-xs text-slate-500">No delivery zones configured yet.</p>
                    ) : (
                      zones.map((z) => (
                        <div key={z.id} className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <strong>{z.name}</strong>
                              <p className="text-[11px] text-slate-500">
                                {z.vendorName} (P{z.vendorPriority}) · {(z.radiusMeters / 1000).toFixed(2)} km
                              </p>
                            </div>
                            <Status value={z.enabled && z.adminApproved ? "approved" : !z.adminApproved ? "pending" : "suspended"} />
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setMapPin({ latitude: z.centerLatitude, longitude: z.centerLongitude });
                                setZoneForm({
                                  editingId: z.id,
                                  vendorId: z.vendorId,
                                  name: z.name,
                                  centerLatitude: String(z.centerLatitude),
                                  centerLongitude: String(z.centerLongitude),
                                  radiusKm: String((z.radiusMeters / 1000).toFixed(2)),
                                  enabled: z.enabled,
                                  adminApproved: z.adminApproved,
                                });
                              }}
                              className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-bold"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void toggleZoneFlag(z, { enabled: !z.enabled })}
                              className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-bold"
                            >
                              {z.enabled ? "Disable" : "Enable"}
                            </button>
                            {!z.adminApproved ? (
                              <button
                                type="button"
                                onClick={() => void toggleZoneFlag(z, { adminApproved: true })}
                                className="rounded-lg bg-sky-600 px-2 py-1 font-bold text-white"
                              >
                                Approve
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void deleteZone(z)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-1 font-bold text-rose-700"
                            >
                              <Trash2 size={11} /> Delete
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </Panel>
            </div>

            {/* Vendor priority, coordinates, hours, stock & emergency pause */}
            <Panel>
              <h3 className="text-base font-extrabold">Vendor routing priority, shop coordinates &amp; emergency controls</h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Overlapping zones route to the lowest priority rank number first (1 = highest), then closest distance, then lowest active load.
              </p>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                {coverageVendors.map((v) => (
                  <div key={v.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <strong className="text-sm">{v.name}</strong>
                        <p className="text-[11px] text-slate-500">
                          {v.phone} · {v.opensAt}–{v.closesAt} IST · {v.activeOrders} active order(s)
                        </p>
                      </div>
                      <Status value={v.status} />
                    </div>
                    <p className="text-[11px] text-slate-600">
                      Shop pin:{" "}
                      {v.shopLatitude !== null && v.shopLongitude !== null
                        ? `${v.shopLatitude.toFixed(5)}, ${v.shopLongitude.toFixed(5)}`
                        : "Not set"}
                    </p>
                    <p className="text-[11px] text-slate-600">
                      Stock:{" "}
                      {v.inventory.length > 0
                        ? v.inventory.map((i) => `${i.productKey}:${i.available ? i.stockUnits : "off"}`).join(" · ")
                        : "No inventory rows"}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <label className="flex items-center gap-1 text-[11px] font-bold text-slate-600">
                        Priority
                        <input
                          type="number"
                          min="1"
                          max="10000"
                          value={priorityDraft[v.id] ?? String(v.priority)}
                          onChange={(e) => setPriorityDraft((p) => ({ ...p, [v.id]: e.target.value }))}
                          className="min-h-8 w-20 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => void saveVendorPriority(v.id)}
                        disabled={busyId === `prio:${v.id}`}
                        className="min-h-8 rounded-lg bg-slate-900 px-2.5 font-bold text-white"
                      >
                        Save rank
                      </button>
                      <button
                        type="button"
                        onClick={() => void pinVendorShopFromMap(v)}
                        disabled={busyId === `loc:${v.id}`}
                        className="min-h-8 rounded-lg border border-slate-200 bg-white px-2.5 font-bold"
                      >
                        Set shop to map pin
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleVendorAccepting(v)}
                        disabled={busyId === `accept:${v.id}`}
                        className={`min-h-8 rounded-lg px-2.5 font-bold ${
                          v.acceptingOrders
                            ? "border border-amber-300 bg-amber-50 text-amber-900"
                            : "bg-emerald-600 text-white"
                        }`}
                      >
                        {v.acceptingOrders ? "Emergency pause" : "Resume orders"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </Panel>

            {/* Coverage Proposals & Audit Logs */}
            <div className="grid gap-4 lg:grid-cols-2">
              <Panel>
                <h3 className="text-base font-extrabold">Vendor coverage proposals ({coverageRequests.length})</h3>
                <div className="mt-3 max-h-80 space-y-2.5 overflow-y-auto">
                  {coverageRequests.length === 0 ? (
                    <p className="text-xs text-slate-500">No vendor coverage change requests yet.</p>
                  ) : (
                    coverageRequests.map((req) => (
                      <div key={req.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <strong>
                              {req.vendorName} · {req.name}
                            </strong>
                            <p className="text-[11px] text-slate-500">
                              {req.requestType} · {(req.radiusMeters / 1000).toFixed(2)} km · {req.centerLatitude.toFixed(4)}, {req.centerLongitude.toFixed(4)}
                            </p>
                          </div>
                          <Status value={req.status} />
                        </div>
                        {req.note ? <p className="text-slate-700">Vendor note: {req.note}</p> : null}
                        {req.status === "pending" ? (
                          <div className="flex flex-wrap gap-2">
                            <input
                              value={reviewNotes[req.id] ?? ""}
                              onChange={(e) => setReviewNotes((p) => ({ ...p, [req.id]: e.target.value }))}
                              placeholder="Optional decision note"
                              className="min-h-9 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                            />
                            <ActionButton
                              tone="blue"
                              disabled={busyId === `req:${req.id}`}
                              onClick={() => void reviewCoverageRequest(req, "approved")}
                            >
                              Approve
                            </ActionButton>
                            <ActionButton
                              tone="danger"
                              disabled={busyId === `req:${req.id}`}
                              onClick={() => void reviewCoverageRequest(req, "rejected")}
                            >
                              Reject
                            </ActionButton>
                          </div>
                        ) : req.adminNote ? (
                          <p className="text-[11px] text-slate-600">Decision note: {req.adminNote}</p>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>
              </Panel>

              <Panel>
                <h3 className="flex items-center gap-2 text-base font-extrabold">
                  <History size={16} className="text-sky-700" /> Coverage audit log
                </h3>
                <div className="mt-3 max-h-80 space-y-2 overflow-y-auto">
                  {auditLogs.length === 0 ? (
                    <p className="text-xs text-slate-500">No coverage audit events recorded yet.</p>
                  ) : (
                    auditLogs.map((log) => (
                      <div key={log.id} className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <strong className="capitalize">{log.action.replaceAll("_", " ")}</strong>
                          <span className="text-[10px] text-slate-500">{dateTime(log.createdAt)}</span>
                        </div>
                        <p className="text-[11px] text-slate-600">
                          Actor: {log.actorType}
                          {log.vendorName ? ` · Vendor: ${log.vendorName}` : ""}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </Panel>
            </div>
          </>
        ) : null}

        {tab === "orders" ? (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-2xl font-extrabold">Order control</h2>
                <p className="mt-1 text-sm text-slate-500">Review every order and allocate an approved shop.</p>
              </div>
              <p className="text-xs font-semibold text-slate-500">{visibleOrders.length} order(s)</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-[1fr_190px]">
              <div className="relative">
                <Search size={16} className="absolute left-3 top-3.5 text-slate-400" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search order, customer, phone, address…"
                  className="min-h-11 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-sky-500"
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
              >
                <option value="all">All statuses</option>
                {["awaiting_payment", "placed", "accepted", "preparing", "out_for_delivery", "delivered", "declined", "cancelled"].map((value) => (
                  <option key={value} value={value}>
                    {value.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </div>
            {visibleOrders.map((order) => (
              <Panel key={order.id}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-sky-700">
                      {order.id} · {dateTime(order.createdAt)}
                    </p>
                    <h3 className="mt-1 text-base font-extrabold">{order.customerName}</h3>
                    <p className="text-xs text-slate-500">
                      {order.phone} · {order.deliveryAddress}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Status value={order.status} />
                    {order.everDeclined ? <span className="text-xs text-amber-700">Declined previously</span> : null}
                    <strong className="text-base tabular-nums">{money(order.totalPaise)}</strong>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-600">
                  {order.eggQuantity > 0 ? <span className="rounded-lg bg-slate-100 px-2 py-1">{order.eggQuantity} eggs</span> : null}
                  {order.waterCanQuantity > 0 ? <span className="rounded-lg bg-slate-100 px-2 py-1">{order.waterCanQuantity} water cans</span> : null}
                  {order.milkQuantity > 0 ? <span className="rounded-lg bg-slate-100 px-2 py-1">{order.milkQuantity} milk</span> : null}
                  {order.curdQuantity > 0 ? <span className="rounded-lg bg-slate-100 px-2 py-1">{order.curdQuantity} curd</span> : null}
                  {order.additionalItems.map((item) => <span key={item.productKey} className="rounded-lg bg-slate-100 px-2 py-1">{item.iconEmoji} {item.productName} × {item.quantity}</span>)}
                  <span className="rounded-lg bg-slate-100 px-2 py-1">{order.paymentStatus}</span>
                </div>
                <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto]">
                  <select
                    value={assignment[order.id] ?? ""}
                    onChange={(e) => setAssignment((items) => ({ ...items, [order.id]: e.target.value }))}
                    disabled={["delivered", "cancelled", "awaiting_payment"].includes(order.status)}
                    className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm disabled:bg-slate-100"
                  >
                    <option value="">Select approved vendor…</option>
                    {vendors
                      .filter((vendor) => vendor.status === "approved")
                      .map((vendor) => (
                        <option key={vendor.id} value={vendor.id}>
                          {vendor.name} · P{vendor.priority}
                        </option>
                      ))}
                  </select>
                  <ActionButton
                    tone="blue"
                    disabled={busyId === order.id || !assignment[order.id] || ["delivered", "cancelled", "awaiting_payment"].includes(order.status)}
                    onClick={() => assignOrder(order)}
                  >
                    {busyId === order.id ? "Saving…" : order.vendorId ? "Reassign vendor" : "Assign vendor"}
                  </ActionButton>
                </div>
                <p className="mt-2 text-[11px] text-slate-500">
                  Assigned shop: <strong className="text-slate-700">{order.vendorName || "Not assigned"}</strong> · {order.partnerPhone || "No partner phone"}
                </p>
              </Panel>
            ))}
            {visibleOrders.length === 0 ? (
              <Panel>
                <p className="py-6 text-center text-sm text-slate-500">No orders match this filter.</p>
              </Panel>
            ) : null}
          </>
        ) : null}

        {tab === "vendors" ? (
          <>
            <div>
              <h2 className="text-2xl font-extrabold">Vendor network</h2>
              <p className="mt-1 text-sm text-slate-500">Review applications from the Vendor app, approve access and manage service coverage.</p>
            </div>
            <Panel>
              <h3 className="text-base font-extrabold">Add a vendor manually</h3>
              <form onSubmit={createVendor} className="mt-3 grid gap-3 md:grid-cols-4">
                <input
                  required
                  value={vendorForm.name}
                  onChange={(e) => setVendorForm((v) => ({ ...v, name: e.target.value }))}
                  placeholder="Shop name"
                  className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm"
                />
                <input
                  required
                  inputMode="tel"
                  value={vendorForm.phone}
                  onChange={(e) => setVendorForm((v) => ({ ...v, phone: e.target.value }))}
                  placeholder="10-digit mobile"
                  className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm"
                />
                <input
                  required
                  value={vendorForm.pincodes}
                  onChange={(e) => setVendorForm((v) => ({ ...v, pincodes: e.target.value }))}
                  placeholder="6-digit pincodes, comma separated"
                  className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm"
                />
                <ActionButton type="submit" tone="blue" onClick={() => undefined} disabled={busyId === "new-vendor"}>
                  {busyId === "new-vendor" ? "Saving…" : "Create vendor"}
                </ActionButton>
              </form>
              <p className="mt-2 text-[10px] text-slate-500">New vendors are created as Pending and cannot accept customer orders until approved.</p>
            </Panel>
            <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm font-semibold text-sky-900">{vendors.filter((v) => v.status === "pending").length} vendor application(s) awaiting approval. Refresh to review new submissions.</div>
            <div className="grid gap-3 sm:grid-cols-2">
              {[...visibleVendors].sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending")).map((vendor) => (
                <Panel key={vendor.id}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="font-extrabold">{vendor.name}</h3>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {vendor.phone} · {vendor.id}
                      </p>
                    </div>
                    <Status value={vendor.status} />
                  </div>
                  <p className="mt-3 text-xs text-slate-600">
                    Service pincodes: <strong>{vendor.servicePincodes.join(", ") || "Not set"}</strong>
                  </p>
                  <p className="mt-1 text-xs text-slate-600">Shop address: <strong>{vendor.shopAddress || "Not provided"}</strong></p>
                  <p className="mt-1 text-xs text-slate-600">
                    Orders: <strong>{vendor.acceptingOrders ? "Accepting" : "Not accepting"}</strong> · {vendor.opensAt}–{vendor.closesAt} · Priority {vendor.priority}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {vendor.status !== "approved" ? (
                      <ActionButton tone="blue" onClick={() => setVendorStatus(vendor, "approved")} disabled={busyId === vendor.id}>
                        <Check size={13} /> Approve
                      </ActionButton>
                    ) : null}
                    {vendor.status !== "suspended" ? (
                      <ActionButton tone="danger" onClick={() => setVendorStatus(vendor, "suspended")} disabled={busyId === vendor.id}>
                        Suspend
                      </ActionButton>
                    ) : null}
                    {vendor.status === "suspended" ? (
                      <ActionButton tone="line" onClick={() => setVendorStatus(vendor, "pending")} disabled={busyId === vendor.id}>
                        Return to pending
                      </ActionButton>
                    ) : null}
                  </div>
                </Panel>
              ))}
            </div>
            {vendors.length === 0 ? (
              <Panel>
                <p className="py-5 text-center text-sm text-slate-500">No vendors registered yet.</p>
              </Panel>
            ) : null}
          </>
        ) : null}

        {tab === "support" ? (
          <>
            <div>
              <h2 className="text-2xl font-extrabold">Customer support</h2>
              <p className="mt-1 text-sm text-slate-500">Review issues and move tickets through resolution.</p>
            </div>
            {complaints.map((ticket) => (
              <Panel key={ticket.id}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-sky-700">
                      {ticket.id} · {dateTime(ticket.createdAt)}
                    </p>
                    <h3 className="mt-1 font-extrabold">{ticket.customerName}</h3>
                    <p className="text-xs text-slate-500">{ticket.phone}</p>
                  </div>
                  <Status value={ticket.status} />
                </div>
                <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700">{ticket.message}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <select
                    value={ticketStatus[ticket.id] ?? ticket.status}
                    onChange={(e) => setTicketStatus((items) => ({ ...items, [ticket.id]: e.target.value }))}
                    className="min-h-10 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs"
                  >
                    <option value="open">Open</option>
                    <option value="in_progress">In progress</option>
                    <option value="resolved">Resolved</option>
                    <option value="closed">Closed</option>
                  </select>
                  <ActionButton tone="blue" onClick={() => saveTicket(ticket)} disabled={busyId === ticket.id}>
                    {busyId === ticket.id ? "Saving…" : "Update ticket"}
                  </ActionButton>
                </div>
              </Panel>
            ))}
            {complaints.length === 0 ? (
              <Panel>
                <p className="py-6 text-center text-sm text-slate-500">No customer support tickets yet.</p>
              </Panel>
            ) : null}
          </>
        ) : null}

        {tab === "inventory" ? (
          <>
            <div>
              <h2 className="text-2xl font-extrabold">Vendor inventory</h2>
              <p className="mt-1 text-sm text-slate-500">Update stock and product availability for every partner shop.</p>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              {inventory.map((item) => {
                const id = item.vendorId + ":" + item.productKey;
                const draft = inventoryDraft[id] ?? { stockUnits: String(item.stockUnits), lowStockAt: String(item.lowStockAt), available: item.available };
                return (
                  <Panel key={id}>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="font-extrabold capitalize">
                          {item.productKey} · {item.vendorName}
                        </h3>
                        <p className="text-[11px] text-slate-500">
                          {item.vendorId} · {item.vendorStatus}
                        </p>
                      </div>
                      <Status value={item.available ? "available" : "unavailable"} />
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <label className="text-[11px] font-bold text-slate-500">
                        Stock units
                        <input
                          type="number"
                          min="0"
                          max="100000"
                          value={draft.stockUnits}
                          onChange={(e) => setInventoryDraft((all) => ({ ...all, [id]: { ...draft, stockUnits: e.target.value } }))}
                          className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 px-2 text-sm text-slate-900"
                        />
                      </label>
                      <label className="text-[11px] font-bold text-slate-500">
                        Low stock alert
                        <input
                          type="number"
                          min="0"
                          max="100000"
                          value={draft.lowStockAt}
                          onChange={(e) => setInventoryDraft((all) => ({ ...all, [id]: { ...draft, lowStockAt: e.target.value } }))}
                          className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 px-2 text-sm text-slate-900"
                        />
                      </label>
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-3">
                      <label className="flex items-center gap-2 text-xs font-semibold">
                        <input
                          type="checkbox"
                          checked={draft.available}
                          onChange={(e) => setInventoryDraft((all) => ({ ...all, [id]: { ...draft, available: e.target.checked } }))}
                        />{" "}
                        Available to customers
                      </label>
                      <ActionButton tone="blue" onClick={() => saveInventory(item)} disabled={busyId === id}>
                        {busyId === id ? "Saving…" : "Save stock"}
                      </ActionButton>
                    </div>
                  </Panel>
                );
              })}
            </div>
            {inventory.length === 0 ? (
              <Panel>
                <p className="py-5 text-center text-sm text-slate-500">No vendor inventory records yet.</p>
              </Panel>
            ) : null}
          </>
        ) : null}

        {tab === "catalog" ? (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-2xl font-extrabold">Customer catalogue</h2>
                <p className="mt-1 text-sm text-slate-500">Control every product, including eggs and water cans. Disabled products are removed from customer ordering; existing orders and vendor stock are retained.</p>
              </div>
              <ActionButton type="button" tone="blue" onClick={addCatalogProduct}>
                <Package size={15} /> Add product
              </ActionButton>
            </div>
            <Panel>
              <form onSubmit={saveCatalog} className="space-y-4">
                {catalogDraft.map((item, productIndex) => (
                  <div key={item.updatedAt ? item.productKey : `new-product-${productIndex}`} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <span className="grid size-11 place-items-center rounded-xl bg-white text-2xl shadow-sm">{item.iconEmoji}</span>
                        <div>
                          <h3 className="font-extrabold text-slate-900">{item.productName || "New product"}</h3>
                          <p className="text-[10px] font-semibold tracking-wide text-slate-400">{item.productKey}</p>
                        </div>
                      </div>
                      <label className="flex items-center gap-2 rounded-full bg-white px-3 py-2 text-xs font-bold">
                        <input type="checkbox" checked={item.enabled} onChange={(e) => updateCatalogProduct(item.productKey, { enabled: e.target.checked })}/>
                        Available to customers
                      </label>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                      <label className="text-[11px] font-bold text-slate-500">
                        Product name
                        <input required maxLength={60} value={item.productName} onChange={(e) => updateCatalogProduct(item.productKey, { productName: e.target.value })} placeholder="e.g. Fresh paneer" className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"/>
                      </label>
                      <label className="text-[11px] font-bold text-slate-500">
                        Product ID
                        <input required pattern="[a-z][a-z0-9_]{1,39}" title="Use lowercase letters, numbers and underscores; start with a letter." value={item.productKey} readOnly={Boolean(item.updatedAt)} onChange={(e) => updateCatalogProduct(item.productKey, { productKey: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"/>
                      </label>
                      <label className="text-[11px] font-bold text-slate-500">
                        Icon
                        <select value={item.iconEmoji} onChange={(e) => updateCatalogProduct(item.productKey, { iconEmoji: e.target.value })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-lg text-slate-900">
                          {iconChoices.map((icon) => <option key={icon} value={icon}>{icon}</option>)}
                        </select>
                      </label>
                      <label className="text-[11px] font-bold text-slate-500">
                        Pack size / unit
                        <input required maxLength={60} value={item.packLabel} onChange={(e) => updateCatalogProduct(item.productKey, { packLabel: e.target.value })} placeholder="e.g. 500 g pack" className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"/>
                      </label>
                      <label className="text-[11px] font-bold text-slate-500">
                        Price (₹)
                        <input required type="number" min="0" step="0.01" value={(item.unitPricePaise / 100).toFixed(2)} onChange={(e) => updateCatalogProduct(item.productKey, { unitPricePaise: Math.round(Number(e.target.value || 0) * 100) })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"/>
                      </label>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <label className="text-[11px] font-bold text-slate-500">
                        Maximum quantity per order
                        <input type="number" min="1" max="500" value={item.maxPerOrder} onChange={(e) => updateCatalogProduct(item.productKey, { maxPerOrder: Number(e.target.value || 1) })} className="ml-2 min-h-9 w-24 rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900"/>
                      </label>
                      <p className="text-[10px] text-slate-400">To remove a product from sale, turn off availability. Historical order details remain intact.</p>
                    </div>
                  </div>
                ))}
                {catalogDraft.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-300 py-10 text-center">
                    <Package className="mx-auto mb-2 text-slate-400" size={26}/>
                    <p className="font-bold text-slate-700">Your catalogue is empty</p>
                    <p className="mt-1 text-xs text-slate-500">Select Add product to create your first product.</p>
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                  <p className="text-xs text-slate-500">{catalogDraft.length} products · New products start with zero stock at every vendor.</p>
                  <ActionButton type="submit" tone="blue" onClick={() => undefined} disabled={busyId === "catalog"}>
                    {busyId === "catalog" ? "Saving…" : "Save catalogue"}
                  </ActionButton>
                </div>
              </form>
            </Panel>
          </>
        ) : null}

        <footer className="flex flex-wrap items-center justify-between gap-2 pt-3 text-[10px] text-slate-400">
          <span>Spencer&apos;s Enterprises Super Admin · Protected server API</span>
          <span>Showing up to 300 recent orders</span>
        </footer>
      </div>
    </main>
  );
}
