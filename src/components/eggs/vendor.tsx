import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertCircle,
  Boxes,
  Check,
  ClipboardList,
  Clock,
  ExternalLink,
  IndianRupee,
  LogOut,
  MapPin,
  Navigation,
  Phone,
  RefreshCw,
  ShieldCheck,
  Store,
  X,
} from "lucide-react";
import {
  DeliveryMap,
  type MapCoords,
  type MapPlaceSuggestion,
  type MapZoneOverlay,
} from "@/components/map/DeliveryMap";

type VendorTab = "orders" | "stock" | "coverage" | "summary";

type VendorProfile = {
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
};

type VendorOrder = {
  id: string;
  customerName: string;
  phone: string;
  eggQuantity: number;
  eggUnitPricePaise: number;
  waterCanQuantity: number;
  milkQuantity: number;
  curdQuantity: number;
  milkUnitPricePaise: number;
  curdUnitPricePaise: number;
  bottleDepositPaise: number;
  emptyBottlesToReturn: boolean;
  totalPaise: number;
  paymentMethod: string;
  paymentStatus: string;
  status: string;
  addressLabel: string;
  addressLine: string;
  city: string;
  pincode: string;
  latitude: number | null;
  longitude: number | null;
  deliveryInstructions: string;
  deliveryDistanceMeters: number | null;
  navigationUrl: string | null;
  createdAt: number;
  statusChangedAt: number;
  additionalItems: Array<{ productKey: string; productName: string; iconEmoji: string; packLabel: string; unitPricePaise: number; quantity: number; lineTotalPaise: number }>;
};

type StockRow = {
  productKey: string;
  stockUnits: number;
  lowStockAt: number;
  available: boolean;
  updatedAt: number;
};

type VendorZone = {
  id: string;
  vendorId: string;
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
  zoneId: string | null;
  requestType: "create" | "update" | "toggle";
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

const DEFAULT_CENTER: MapCoords = { latitude: 13.0067, longitude: 80.2571 };
const PRODUCT_LABELS: Record<string, string> = {
  egg: "Fresh Eggs (units)",
  water: "Water Cans (20L)",
  milk: "Milk (packs)",
  curd: "Curd (packs)",
};

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: paise % 100 === 0 ? 0 : 2,
  }).format(paise / 100);

const formatDateTime = (ts: number) =>
  new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(ts));

async function vendorApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/vendor${path}`, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const data = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || "The request could not be completed.");
  }
  return data as T;
}

function VendorPortal({ initialTab }: { initialTab: VendorTab }) {
  const [booting, setBooting] = useState(true);
  const [vendor, setVendor] = useState<VendorProfile | null>(null);
  const [orders, setOrders] = useState<VendorOrder[]>([]);
  const [declinedOnly, setDeclinedOnly] = useState(false);
  const [deliveryCodes, setDeliveryCodes] = useState<Record<string,string>>({});
  const visibleOrders = orders.filter(order => (order.status === 'declined') === declinedOnly);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [zones, setZones] = useState<VendorZone[]>([]);
  const [requests, setRequests] = useState<CoverageRequest[]>([]);

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  // OTP Login state
  const [phoneInput, setPhoneInput] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [resendTimer, setResendTimer] = useState(0);

  // Order decline note state
  const [declineReason, setDeclineReason] = useState<Record<string, string>>({});

  // Stock draft state
  const [stockDraft, setStockDraft] = useState<
    Record<string, { stockUnits: string; lowStockAt: string; available: boolean }>
  >({});

  // Profile / hours draft
  const [hoursDraft, setHoursDraft] = useState({
    acceptingOrders: true,
    opensAt: "05:00",
    closesAt: "14:00",
  });

  // Coverage & Location state
  const [mapMode, setMapMode] = useState<"shop" | "proposal">("shop");
  const [shopPinDraft, setShopPinDraft] = useState<{
    latitude: number | null;
    longitude: number | null;
    address: string;
  }>({ latitude: null, longitude: null, address: "" });
  const [proposalDraft, setProposalDraft] = useState<{
    requestType: "create" | "update" | "toggle";
    zoneId: string | null;
    name: string;
    centerLatitude: number;
    centerLongitude: number;
    radiusKm: string;
    proposedEnabled: boolean;
    note: string;
  }>({
    requestType: "create",
    zoneId: null,
    name: "",
    centerLatitude: DEFAULT_CENTER.latitude,
    centerLongitude: DEFAULT_CENTER.longitude,
    radiusKm: "3",
    proposedEnabled: true,
    note: "",
  });

  useEffect(() => {
    if (resendTimer <= 0) return;
    const t = setTimeout(() => setResendTimer((v) => Math.max(0, v - 1)), 1000);
    return () => clearTimeout(t);
  }, [resendTimer]);

  const syncVendorDerivedState = useCallback(
    (v: VendorProfile, s: StockRow[], z: VendorZone[]) => {
      setHoursDraft({
        acceptingOrders: v.acceptingOrders,
        opensAt: v.opensAt,
        closesAt: v.closesAt,
      });
      setShopPinDraft({
        latitude: v.shopLatitude,
        longitude: v.shopLongitude,
        address: v.shopAddress,
      });
      if (v.shopLatitude !== null && v.shopLongitude !== null) {
        setProposalDraft((prev) => ({
          ...prev,
          centerLatitude: prev.name ? prev.centerLatitude : v.shopLatitude!,
          centerLongitude: prev.name ? prev.centerLongitude : v.shopLongitude!,
        }));
      }
      const nextDraft: Record<string, { stockUnits: string; lowStockAt: string; available: boolean }> = {};
      for (const row of s) {
        nextDraft[row.productKey] = {
          stockUnits: String(row.stockUnits ?? 0),
          lowStockAt: String(row.lowStockAt ?? 10),
          available: Boolean(row.available),
        };
      }
      setStockDraft(nextDraft);
      if (z.length > 0 && !proposalDraft.name) {
        setProposalDraft((prev) => ({
          ...prev,
          centerLatitude: v.shopLatitude ?? z[0].centerLatitude,
          centerLongitude: v.shopLongitude ?? z[0].centerLongitude,
        }));
      }
    },
    [],
  );

  const loadPortalData = useCallback(async () => {
    setRefreshing(true);
    setError("");
    try {
      const sessionRes = await vendorApi<{ ok: true; vendor: VendorProfile }>("/session");
      const [ordersRes, stockRes, covRes] = await Promise.all([
        vendorApi<{ ok: true; orders: VendorOrder[] }>("/orders"),
        vendorApi<{ ok: true; stock: StockRow[] }>("/stock"),
        vendorApi<{ ok: true; vendor: VendorProfile; zones: VendorZone[]; requests: CoverageRequest[] }>("/coverage"),
      ]);
      setVendor(covRes.vendor ?? sessionRes.vendor);
      setOrders(ordersRes.orders);
      setStock(stockRes.stock);
      setZones(covRes.zones);
      setRequests(covRes.requests);
      syncVendorDerivedState(covRes.vendor ?? sessionRes.vendor, stockRes.stock, covRes.zones);
    } catch {
      setVendor(null);
    } finally {
      setBooting(false);
      setRefreshing(false);
    }
  }, [syncVendorDerivedState]);

  useEffect(() => {
    void loadPortalData();
  }, [loadPortalData]);

  const handleRequestOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setAuthBusy(true);
    try {
      const res = await vendorApi<{ ok: true; resendAfterSeconds?: number }>("/auth/request-otp", {
        method: "POST",
        body: JSON.stringify({ phone: phoneInput }),
      });
      setOtpSent(true);
      setResendTimer(res.resendAfterSeconds ?? 60);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send vendor OTP.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerifyOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setAuthBusy(true);
    try {
      const res = await vendorApi<{ ok: true; vendor: VendorProfile }>("/auth/verify-otp", {
        method: "POST",
        body: JSON.stringify({ phone: phoneInput, code: otpCode }),
      });
      setVendor(res.vendor);
      setOtpSent(false);
      setOtpCode("");
      await loadPortalData();
      setNotice(`Signed in to ${res.vendor.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not verify OTP.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await vendorApi("/logout", { method: "POST", body: JSON.stringify({}) });
    } catch {
      // clear state regardless
    }
    setVendor(null);
    setOrders([]);
    setZones([]);
    setRequests([]);
    setNotice("Signed out.");
  };

  const handleOrderStatus = async (
    orderId: string,
    status: string,
    extra: { note?: string; cashCollected?: boolean; deliveryOtp?: string } = {},
  ) => {
    setBusyId(orderId);
    setError("");
    setNotice("");
    try {
      await vendorApi(`/orders/${encodeURIComponent(orderId)}/status`, {
        method: "POST",
        body: JSON.stringify({ status, ...extra }),
      });
      await loadPortalData();
      setNotice(status === "rejected" ? `Order ${orderId} declined and returned to dispatch.` : `Order ${orderId} updated to ${status.replaceAll("_", " ")}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update order.");
    } finally {
      setBusyId("");
    }
  };

  const handleSaveStock = async (productKey: StockRow["productKey"]) => {
    const draft = stockDraft[productKey];
    if (!draft) return;
    setBusyId(`stock:${productKey}`);
    setError("");
    setNotice("");
    try {
      const res = await vendorApi<{ ok: true; stock: StockRow[] }>("/stock", {
        method: "POST",
        body: JSON.stringify({
          productKey,
          stockUnits: Number(draft.stockUnits),
          lowStockAt: Number(draft.lowStockAt),
          available: draft.available,
        }),
      });
      setStock(res.stock);
      setNotice(`${PRODUCT_LABELS[productKey] ?? productKey} inventory saved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update inventory.");
    } finally {
      setBusyId("");
    }
  };

  const handleSaveHours = async (acceptingOverride?: boolean) => {
    setBusyId("hours");
    setError("");
    setNotice("");
    try {
      const nextAccepting = acceptingOverride ?? hoursDraft.acceptingOrders;
      const res = await vendorApi<{ ok: true; vendor: VendorProfile }>("/profile", {
        method: "POST",
        body: JSON.stringify({
          acceptingOrders: nextAccepting,
          opensAt: hoursDraft.opensAt,
          closesAt: hoursDraft.closesAt,
        }),
      });
      setVendor(res.vendor);
      setHoursDraft({
        acceptingOrders: res.vendor.acceptingOrders,
        opensAt: res.vendor.opensAt,
        closesAt: res.vendor.closesAt,
      });
      setNotice(res.vendor.acceptingOrders ? "Shop is accepting orders." : "New orders paused for your shop.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save shop hours.");
    } finally {
      setBusyId("");
    }
  };

  const handleSaveShopLocation = async (e: FormEvent) => {
    e.preventDefault();
    if (shopPinDraft.latitude === null || shopPinDraft.longitude === null) {
      setError("Click on the map or use search/GPS to set your shop pin first.");
      return;
    }
    setBusyId("shop-location");
    setError("");
    setNotice("");
    try {
      const res = await vendorApi<{ ok: true; vendor: VendorProfile }>("/location", {
        method: "POST",
        body: JSON.stringify({
          shopLatitude: shopPinDraft.latitude,
          shopLongitude: shopPinDraft.longitude,
          shopAddress: shopPinDraft.address,
        }),
      });
      setVendor(res.vendor);
      setNotice("Shop coordinates saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save shop location.");
    } finally {
      setBusyId("");
    }
  };

  const handleSubmitCoverageProposal = async (e: FormEvent) => {
    e.preventDefault();
    setBusyId("coverage-proposal");
    setError("");
    setNotice("");
    try {
      const radiusMeters = Math.round(Number(proposalDraft.radiusKm) * 1000);
      await vendorApi("/coverage/requests", {
        method: "POST",
        body: JSON.stringify({
          requestType: proposalDraft.requestType,
          zoneId: proposalDraft.zoneId,
          name: proposalDraft.name.trim(),
          centerLatitude: proposalDraft.centerLatitude,
          centerLongitude: proposalDraft.centerLongitude,
          radiusMeters,
          proposedEnabled: proposalDraft.proposedEnabled,
          note: proposalDraft.note.trim(),
        }),
      });
      setProposalDraft((prev) => ({ ...prev, requestType: "create", zoneId: null, name: "", note: "" }));
      await loadPortalData();
      setNotice("Coverage proposal submitted to Super Admin for approval.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit coverage proposal.");
    } finally {
      setBusyId("");
    }
  };

  const activeOrders = useMemo(
    () => orders.filter((o) => !["delivered", "cancelled", "rejected", "declined"].includes(o.status)),
    [orders],
  );

  const summaryMetrics = useMemo(() => {
    const delivered = orders.filter((o) => o.status === "delivered");
    const codCollected = delivered
      .filter((o) => o.paymentStatus === "paid")
      .reduce((sum, o) => sum + o.totalPaise, 0);
    const codPending = delivered
      .filter((o) => o.paymentStatus !== "paid")
      .reduce((sum, o) => sum + o.totalPaise, 0);
    const gross = delivered.reduce((sum, o) => sum + o.totalPaise, 0);
    return {
      totalOrders: orders.length,
      deliveredCount: delivered.length,
      openCount: activeOrders.length,
      grossPaise: gross,
      codCollectedPaise: codCollected,
      codPendingPaise: codPending,
    };
  }, [orders, activeOrders.length]);

  const mapOverlays: MapZoneOverlay[] = useMemo(() => {
    const saved: MapZoneOverlay[] = zones.map((z) => ({
      id: z.id,
      name: z.name,
      vendorName: vendor?.name,
      centerLatitude: z.centerLatitude,
      centerLongitude: z.centerLongitude,
      radiusMeters: z.radiusMeters,
      enabled: z.enabled,
      adminApproved: z.adminApproved,
      selected: proposalDraft.zoneId === z.id,
    }));
    if (mapMode === "proposal" && Number(proposalDraft.radiusKm) > 0) {
      saved.push({
        id: "draft-proposal",
        name: proposalDraft.name || "Proposed zone",
        centerLatitude: proposalDraft.centerLatitude,
        centerLongitude: proposalDraft.centerLongitude,
        radiusMeters: Math.max(100, Math.round(Number(proposalDraft.radiusKm) * 1000)),
        enabled: true,
        adminApproved: false,
        color: "#b86a12",
        selected: true,
      });
    }
    return saved;
  }, [zones, vendor?.name, mapMode, proposalDraft]);

  if (booting) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#f4f8fc] p-6 text-[#142b40]">
        <p className="text-sm font-semibold">Loading Spencer&apos;s Enterprises Vendor Portal...</p>
      </main>
    );
  }

  if (!vendor) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#082f50] px-4 py-10 text-white">
        <div className="w-full max-w-md">
          <div className="mb-6 flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-[#087dbb] text-white">
              <Store size={24} />
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-sky-300">
                Spencer&apos;s Enterprises
              </p>
              <h1 className="text-xl font-extrabold">Vendor Partner Portal</h1>
            </div>
          </div>

          <div className="rounded-3xl border border-white/10 bg-white/[0.06] p-6 shadow-2xl">
            <p className="text-sm text-slate-300">
              Sign in with your approved partner mobile number via DiOTP SMS verification.
            </p>

            {!otpSent ? (
              <form onSubmit={handleRequestOtp} className="mt-5 space-y-3">
                <div>
                  <label htmlFor="vendor-phone" className="block text-xs font-bold text-slate-300">
                    Registered partner mobile
                  </label>
                  <input
                    id="vendor-phone"
                    type="tel"
                    inputMode="numeric"
                    required
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="10-digit Indian mobile"
                    className="mt-1 min-h-12 w-full rounded-xl border border-white/15 bg-[#0b3860] px-4 text-sm text-white outline-none focus:border-sky-400"
                  />
                </div>
                {error ? (
                  <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-xs text-rose-200">
                    {error}
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={authBusy}
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#087dbb] text-sm font-extrabold text-white disabled:opacity-50"
                >
                  <ShieldCheck size={17} />
                  {authBusy ? "Sending OTP..." : "Send partner OTP"}
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} className="mt-5 space-y-3">
                <p className="text-xs text-slate-300">Enter the OTP sent to {phoneInput}</p>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="6-digit OTP"
                  className="min-h-12 w-full rounded-xl border border-white/15 bg-[#0b3860] px-4 text-center text-lg font-extrabold tracking-[0.35em] text-white outline-none"
                />
                {error ? (
                  <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-xs text-rose-200">
                    {error}
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={authBusy || otpCode.length < 4}
                  className="flex min-h-12 w-full items-center justify-center rounded-xl bg-[#087dbb] text-sm font-extrabold text-white disabled:opacity-50"
                >
                  {authBusy ? "Verifying..." : "Verify & sign in"}
                </button>
                <div className="flex items-center justify-between text-xs text-slate-300">
                  <button type="button" onClick={() => setOtpSent(false)} className="underline">
                    Change number
                  </button>
                  <button
                    type="button"
                    disabled={resendTimer > 0 || authBusy}
                    onClick={(e) => void handleRequestOtp(e)}
                    className="font-bold text-sky-300 disabled:opacity-50"
                  >
                    {resendTimer > 0 ? `Resend in ${resendTimer}s` : "Resend OTP"}
                  </button>
                </div>
              </form>
            )}
          </div>
          <p className="mt-5 text-center text-xs text-slate-400">
            <a href="/" className="underline hover:text-white">Customer Storefront</a>
            {" · "}
            <a href="/superadmin" className="underline hover:text-white">Super Admin</a>
          </p>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-[#f4f8fc] text-[#142b40]">
      <header className="bg-[#082f50] text-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-2xl bg-[#087dbb] text-white">
              <Store size={22} />
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-sky-300">
                Spencer&apos;s Enterprises · Vendor Portal
              </p>
              <h1 className="text-lg font-extrabold">{vendor.name}</h1>
              <p className="text-xs text-white/70">
                {vendor.phone} · {vendor.opensAt}–{vendor.closesAt} IST
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyId === "hours"}
              onClick={() => void handleSaveHours(!vendor.acceptingOrders)}
              className={`min-h-10 rounded-xl px-3.5 text-xs font-extrabold ${
                vendor.acceptingOrders
                  ? "bg-emerald-500 text-[#07241a]"
                  : "bg-amber-400 text-[#332100]"
              }`}
            >
              {vendor.acceptingOrders ? "Accepting orders" : "Orders paused"}
            </button>
            <button
              type="button"
              onClick={() => void loadPortalData()}
              disabled={refreshing}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-white/20 px-3 text-xs font-bold text-white hover:bg-white/10"
            >
              <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} /> Refresh
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-white/20 px-3 text-xs font-bold text-white hover:bg-white/10"
            >
              <LogOut size={14} /> Sign out
            </button>
          </div>
        </div>
      </header>

      <nav className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-4 py-2">
          <Link
            to="/vendor"
            className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl px-3.5 text-xs font-bold ${
              initialTab === "orders" ? "bg-[#082f50] text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <ClipboardList size={15} /> Orders ({activeOrders.length})
          </Link>
          <Link
            to="/vendor/stock"
            className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl px-3.5 text-xs font-bold ${
              initialTab === "stock" ? "bg-[#082f50] text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <Boxes size={15} /> Stock
          </Link>
          <Link
            to="/vendor/streets"
            className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl px-3.5 text-xs font-bold ${
              initialTab === "coverage" ? "bg-[#082f50] text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <MapPin size={15} /> Coverage &amp; Hours
          </Link>
          <Link
            to="/vendor/ledger"
            className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl px-3.5 text-xs font-bold ${
              initialTab === "summary" ? "bg-[#082f50] text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <IndianRupee size={15} /> Summary
          </Link>
        </div>
      </nav>

      <main className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-5">
        {error ? (
          <div role="alert" className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
            <AlertCircle size={17} className="mt-0.5 shrink-0" />
            <span className="flex-1">{error}</span>
            <button type="button" onClick={() => setError("")}><X size={16} /></button>
          </div>
        ) : null}
        {notice ? (
          <div role="status" className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            <Check size={16} className="shrink-0" />
            <span className="flex-1">{notice}</span>
            <button type="button" onClick={() => setNotice("")}><X size={16} /></button>
          </div>
        ) : null}

        {initialTab === "orders" ? (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-extrabold">Assigned orders</h2>
              <span className="text-xs font-semibold text-slate-500">
                {activeOrders.length} active · {orders.length} total
              </span>
            </div>

            <div className="flex gap-3"><button type="button" className="rounded-xl border px-4 py-2" onClick={() => setDeclinedOnly(false)}>Assigned</button><button type="button" className="rounded-xl border px-4 py-2" onClick={() => setDeclinedOnly(true)}>Declined ({orders.filter(o=>o.status==="declined").length})</button></div>
            {visibleOrders.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                No orders routed to your shop yet. Make sure your shop pin, approved delivery zones, and stock are active.
              </div>
            ) : (
              visibleOrders.map((order) => (
                <article key={order.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-bold text-[#087dbb]">
                        {order.id} · {formatDateTime(order.createdAt)}
                      </p>
                      <h3 className="mt-1 text-lg font-extrabold">{order.customerName}</h3>
                      <p className="flex items-center gap-1.5 text-xs text-slate-600">
                        <Phone size={13} /> {order.phone}
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="inline-block rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-bold capitalize">
                        {order.status.replaceAll("_", " ")}
                      </span>
                      <p className="mt-1 text-lg font-extrabold tabular-nums">{money(order.totalPaise)}</p>
                      <p className="text-[11px] text-slate-500">
                        {order.paymentMethod.replaceAll("_", " ")} · {order.paymentStatus}
                      </p>
                    </div>
                  </div>

                  <p className="mt-3 text-sm font-semibold">
                    {[
                      order.eggQuantity > 0 ? `Fresh Eggs × ${order.eggQuantity}` : "",
                      order.waterCanQuantity > 0 ? `Water Cans × ${order.waterCanQuantity}` : "",
                      order.milkQuantity > 0 ? `Milk × ${order.milkQuantity}` : "",
                      order.curdQuantity > 0 ? `Curd × ${order.curdQuantity}` : "",
                    ]
                      .filter(Boolean)
                      .concat(order.additionalItems.map((line) => `${line.iconEmoji} ${line.productName} × ${line.quantity}`))
                      .join(" · ")}
                  </p>

                  <div className="mt-3 rounded-xl bg-slate-50 p-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-bold text-slate-800">
                        {order.addressLabel}: {order.addressLine}, {order.city} - {order.pincode}
                      </p>
                      {order.navigationUrl ? (
                        <a
                          href={order.navigationUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg bg-[#087dbb] px-2.5 py-1.5 text-[11px] font-bold text-white"
                        >
                          <Navigation size={12} /> Navigate <ExternalLink size={11} />
                        </a>
                      ) : null}
                    </div>
                    {order.latitude !== null && order.longitude !== null ? (
                      <p className="font-mono text-[11px] text-slate-500">
                        Pin: {order.latitude.toFixed(5)}, {order.longitude.toFixed(5)}
                        {order.deliveryDistanceMeters !== null
                          ? ` · ${(order.deliveryDistanceMeters / 1000).toFixed(2)} km from zone center`
                          : ""}
                      </p>
                    ) : null}
                    {order.deliveryInstructions ? (
                      <p className="font-semibold text-[#082f50]">
                        Delivery instructions: {order.deliveryInstructions}
                      </p>
                    ) : null}
                  </div>

                  {order.status === "placed" ? (
                    <div className="mt-3 grid gap-2 sm:grid-cols-[auto_1fr_auto]">
                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() => void handleOrderStatus(order.id, "accepted")}
                        className="min-h-11 rounded-xl bg-[#082f50] px-4 text-xs font-extrabold text-white disabled:opacity-50"
                      >
                        Accept order
                      </button>
                      <input
                        value={declineReason[order.id] ?? ""}
                        onChange={(e) => setDeclineReason((p) => ({ ...p, [order.id]: e.target.value }))}
                        placeholder="Decline reason (optional)"
                        className="min-h-11 rounded-xl border border-slate-200 px-3 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() =>
                          void handleOrderStatus(order.id, "rejected", {
                            note: declineReason[order.id] || "Unable to fulfil order",
                          })
                        }
                        className="min-h-11 rounded-xl border border-rose-200 bg-rose-50 px-4 text-xs font-extrabold text-rose-700 disabled:opacity-50"
                      >
                        Decline
                      </button>
                    </div>
                  ) : null}

                  {order.status === "accepted" ? (
                    <div className="mt-3">
                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() => void handleOrderStatus(order.id, "preparing")}
                        className="min-h-11 rounded-xl bg-[#087dbb] px-4 text-xs font-extrabold text-white disabled:opacity-50"
                      >
                        Start packing order
                      </button>
                    </div>
                  ) : null}

                  {order.status === "preparing" ? (
                    <div className="mt-3">
                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() => void handleOrderStatus(order.id, "out_for_delivery")}
                        className="min-h-11 rounded-xl bg-[#087dbb] px-4 text-xs font-extrabold text-white disabled:opacity-50"
                      >
                        Mark out for delivery
                      </button>
                    </div>
                  ) : null}

                  {order.status === "out_for_delivery" ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <input aria-label="Customer delivery OTP" inputMode="numeric" maxLength={6} value={deliveryCodes[order.id] ?? ""}
                        onChange={e=>setDeliveryCodes(codes=>({...codes,[order.id]:e.target.value.replace(/\D/g,"").slice(0,6)}))}
                        placeholder="6-digit delivery OTP" className="rounded-xl border px-3 py-2"/>
                      <button type="button" disabled={busyId===order.id || (deliveryCodes[order.id] ?? "").length !== 6}
                        onClick={()=>void handleOrderStatus(order.id,"delivered",{deliveryOtp:deliveryCodes[order.id], ...(order.paymentMethod==="cash_on_delivery"?{cashCollected:window.confirm("Was cash collected for this legacy order?")}: {})})}
                        className="min-h-11 rounded-xl bg-emerald-600 px-4 text-xs font-extrabold text-white disabled:opacity-50">Verify OTP and deliver</button>
                    </div>
                  ) : null}
                </article>
              ))
            )}
          </section>
        ) : null}

        {initialTab === "stock" ? (
          <section className="space-y-4">
            <div>
              <h2 className="text-xl font-extrabold">Shop inventory</h2>
              <p className="text-xs text-slate-500">
                Customer orders only route to your shop when requested items are marked available with sufficient stock units.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {(["egg", "water", "milk", "curd"] as const).map((key) => {
                const draft = stockDraft[key] ?? { stockUnits: "0", lowStockAt: "10", available: false };
                const low = Number(draft.stockUnits) <= Number(draft.lowStockAt);
                return (
                  <div key={key} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-base font-extrabold">{PRODUCT_LABELS[key]}</h3>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          draft.available && !low
                            ? "bg-emerald-50 text-emerald-700"
                            : draft.available
                              ? "bg-amber-50 text-amber-800"
                              : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {draft.available ? (low ? "Low stock" : "Available") : "Unavailable"}
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <label className="text-[11px] font-bold text-slate-500">
                        Stock units
                        <input
                          type="number"
                          min="0"
                          max="100000"
                          value={draft.stockUnits}
                          onChange={(e) =>
                            setStockDraft((p) => ({
                              ...p,
                              [key]: { ...draft, stockUnits: e.target.value },
                            }))
                          }
                          className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                        />
                      </label>
                      <label className="text-[11px] font-bold text-slate-500">
                        Low stock threshold
                        <input
                          type="number"
                          min="0"
                          max="100000"
                          value={draft.lowStockAt}
                          onChange={(e) =>
                            setStockDraft((p) => ({
                              ...p,
                              [key]: { ...draft, lowStockAt: e.target.value },
                            }))
                          }
                          className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                        />
                      </label>
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 text-xs font-semibold">
                        <input
                          type="checkbox"
                          checked={draft.available}
                          onChange={(e) =>
                            setStockDraft((p) => ({
                              ...p,
                              [key]: { ...draft, available: e.target.checked },
                            }))
                          }
                        />
                        Available for checkout
                      </label>
                      <button
                        type="button"
                        disabled={busyId === `stock:${key}`}
                        onClick={() => void handleSaveStock(key)}
                        className="min-h-10 rounded-xl bg-[#082f50] px-4 text-xs font-extrabold text-white disabled:opacity-50"
                      >
                        {busyId === `stock:${key}` ? "Saving..." : "Save"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {initialTab === "coverage" ? (
          <section className="space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <h2 className="text-lg font-extrabold">Shop map &amp; delivery zones</h2>
                  <p className="text-xs text-slate-500">
                    {mapMode === "shop"
                      ? "Click or drag on the map to pin your shop entrance."
                      : "Click or drag on the map to preview your proposed delivery zone circle."}
                  </p>
                </div>
                <div className="flex gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1">
                  <button
                    type="button"
                    onClick={() => setMapMode("shop")}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                      mapMode === "shop" ? "bg-[#082f50] text-white" : "text-slate-600"
                    }`}
                  >
                    Pin Shop Location
                  </button>
                  <button
                    type="button"
                    onClick={() => setMapMode("proposal")}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                      mapMode === "proposal" ? "bg-[#b86a12] text-white" : "text-slate-600"
                    }`}
                  >
                    Preview Zone Proposal
                  </button>
                </div>
              </div>

              <DeliveryMap
                center={
                  mapMode === "shop"
                    ? shopPinDraft.latitude !== null && shopPinDraft.longitude !== null
                      ? { latitude: shopPinDraft.latitude, longitude: shopPinDraft.longitude }
                      : DEFAULT_CENTER
                    : { latitude: proposalDraft.centerLatitude, longitude: proposalDraft.centerLongitude }
                }
                pin={
                  mapMode === "shop"
                    ? shopPinDraft.latitude !== null && shopPinDraft.longitude !== null
                      ? { latitude: shopPinDraft.latitude, longitude: shopPinDraft.longitude }
                      : null
                    : { latitude: proposalDraft.centerLatitude, longitude: proposalDraft.centerLongitude }
                }
                pinLabel={mapMode === "shop" ? "Shop entrance" : "Proposed zone center"}
                onPinChange={(coords) => {
                  if (mapMode === "shop") {
                    setShopPinDraft((p) => ({ ...p, latitude: coords.latitude, longitude: coords.longitude }));
                  } else {
                    setProposalDraft((p) => ({
                      ...p,
                      centerLatitude: coords.latitude,
                      centerLongitude: coords.longitude,
                    }));
                  }
                }}
                onPlaceSelect={(place: MapPlaceSuggestion) => {
                  if (mapMode === "shop") {
                    setShopPinDraft({
                      latitude: place.latitude,
                      longitude: place.longitude,
                      address: place.displayName.slice(0, 240),
                    });
                  } else {
                    setProposalDraft((p) => ({
                      ...p,
                      name: p.name || place.area || place.street,
                      centerLatitude: place.latitude,
                      centerLongitude: place.longitude,
                    }));
                  }
                }}
                zones={mapOverlays}
                vendorMarkers={
                  shopPinDraft.latitude !== null && shopPinDraft.longitude !== null
                    ? [
                        {
                          id: vendor.id,
                          name: vendor.name,
                          latitude: shopPinDraft.latitude,
                          longitude: shopPinDraft.longitude,
                          acceptingOrders: vendor.acceptingOrders,
                          status: vendor.status,
                        },
                      ]
                    : []
                }
                heightClass="h-72 sm:h-80"
              />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-4">
                <form onSubmit={handleSaveShopLocation} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
                  <h3 className="text-base font-extrabold">Shop map location</h3>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <label className="font-bold text-slate-500">
                      Latitude
                      <input
                        type="number"
                        step="0.000001"
                        value={shopPinDraft.latitude ?? ""}
                        onChange={(e) =>
                          setShopPinDraft((p) => ({ ...p, latitude: e.target.value ? Number(e.target.value) : null }))
                        }
                        className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                      />
                    </label>
                    <label className="font-bold text-slate-500">
                      Longitude
                      <input
                        type="number"
                        step="0.000001"
                        value={shopPinDraft.longitude ?? ""}
                        onChange={(e) =>
                          setShopPinDraft((p) => ({ ...p, longitude: e.target.value ? Number(e.target.value) : null }))
                        }
                        className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                      />
                    </label>
                  </div>
                  <input
                    value={shopPinDraft.address}
                    onChange={(e) => setShopPinDraft((p) => ({ ...p, address: e.target.value }))}
                    placeholder="Shop street / landmark address"
                    maxLength={240}
                    className="min-h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={busyId === "shop-location"}
                    className="min-h-10 rounded-xl bg-[#082f50] px-4 text-xs font-extrabold text-white disabled:opacity-50"
                  >
                    {busyId === "shop-location" ? "Saving..." : "Save shop pin"}
                  </button>
                </form>

                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
                  <h3 className="flex items-center gap-2 text-base font-extrabold">
                    <Clock size={16} className="text-[#087dbb]" /> Operating hours (IST)
                  </h3>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs font-bold text-slate-500">
                      Opens at
                      <input
                        type="time"
                        value={hoursDraft.opensAt}
                        onChange={(e) => setHoursDraft((p) => ({ ...p, opensAt: e.target.value }))}
                        className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                      />
                    </label>
                    <label className="text-xs font-bold text-slate-500">
                      Closes at
                      <input
                        type="time"
                        value={hoursDraft.closesAt}
                        onChange={(e) => setHoursDraft((p) => ({ ...p, closesAt: e.target.value }))}
                        className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyId === "hours"}
                      onClick={() => void handleSaveHours()}
                      className="min-h-10 rounded-xl bg-[#087dbb] px-4 text-xs font-extrabold text-white disabled:opacity-50"
                    >
                      Save schedule
                    </button>
                    <button
                      type="button"
                      disabled={busyId === "hours"}
                      onClick={() => void handleSaveHours(!hoursDraft.acceptingOrders)}
                      className="min-h-10 rounded-xl border border-slate-200 px-4 text-xs font-bold text-slate-700"
                    >
                      {hoursDraft.acceptingOrders ? "Pause accepting orders" : "Resume accepting orders"}
                    </button>
                  </div>
                </div>
              </div>

              <form onSubmit={handleSubmitCoverageProposal} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
                <h3 className="text-base font-extrabold">Request new or updated delivery zone</h3>
                <p className="text-xs text-slate-500">
                  All coverage expansions and radius changes require Super Admin approval before going live.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={proposalDraft.requestType}
                    onChange={(e) =>
                      setProposalDraft((p) => ({
                        ...p,
                        requestType: e.target.value as CoverageRequest["requestType"],
                        zoneId: e.target.value === "create" ? null : p.zoneId,
                      }))
                    }
                    className="min-h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold"
                  >
                    <option value="create">New delivery zone</option>
                    {zones.length > 0 ? <option value="update">Modify existing zone</option> : null}
                    {zones.length > 0 ? <option value="toggle">Enable / disable zone</option> : null}
                  </select>
                  {proposalDraft.requestType !== "create" ? (
                    <select
                      value={proposalDraft.zoneId ?? ""}
                      onChange={(e) => {
                        const chosen = zones.find((z) => z.id === e.target.value);
                        if (!chosen) return;
                        setMapMode("proposal");
                        setProposalDraft((p) => ({
                          ...p,
                          zoneId: chosen.id,
                          name: chosen.name,
                          centerLatitude: chosen.centerLatitude,
                          centerLongitude: chosen.centerLongitude,
                          radiusKm: String((chosen.radiusMeters / 1000).toFixed(2)),
                          proposedEnabled: chosen.enabled,
                        }));
                      }}
                      className="min-h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs"
                    >
                      <option value="">Select zone...</option>
                      {zones.map((z) => (
                        <option key={z.id} value={z.id}>{z.name}</option>
                      ))}
                    </select>
                  ) : null}
                </div>

                <input
                  required
                  value={proposalDraft.name}
                  onChange={(e) => setProposalDraft((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Zone name (e.g., Besant Nagar 3km)"
                  maxLength={80}
                  className="min-h-10 w-full rounded-xl border border-slate-200 px-3 text-sm"
                />

                <div className="grid grid-cols-3 gap-2">
                  <label className="text-[11px] font-bold text-slate-500">
                    Center lat
                    <input
                      type="number"
                      step="0.000001"
                      value={proposalDraft.centerLatitude}
                      onChange={(e) => setProposalDraft((p) => ({ ...p, centerLatitude: Number(e.target.value) }))}
                      className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-2 text-xs text-slate-900"
                    />
                  </label>
                  <label className="text-[11px] font-bold text-slate-500">
                    Center lng
                    <input
                      type="number"
                      step="0.000001"
                      value={proposalDraft.centerLongitude}
                      onChange={(e) => setProposalDraft((p) => ({ ...p, centerLongitude: Number(e.target.value) }))}
                      className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-2 text-xs text-slate-900"
                    />
                  </label>
                  <label className="text-[11px] font-bold text-slate-500">
                    Radius (km)
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="50"
                      value={proposalDraft.radiusKm}
                      onChange={(e) => setProposalDraft((p) => ({ ...p, radiusKm: e.target.value }))}
                      className="mt-1 min-h-10 w-full rounded-xl border border-slate-200 px-2 text-xs text-slate-900"
                    />
                  </label>
                </div>

                <label className="flex items-center gap-2 text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={proposalDraft.proposedEnabled}
                    onChange={(e) => setProposalDraft((p) => ({ ...p, proposedEnabled: e.target.checked }))}
                  />
                  Zone enabled once approved
                </label>

                <input
                  value={proposalDraft.note}
                  onChange={(e) => setProposalDraft((p) => ({ ...p, note: e.target.value }))}
                  placeholder="Optional note for Super Admin"
                  maxLength={240}
                  className="min-h-10 w-full rounded-xl border border-slate-200 px-3 text-xs"
                />

                <button
                  type="submit"
                  disabled={busyId === "coverage-proposal"}
                  onClick={() => setMapMode("proposal")}
                  className="min-h-11 w-full rounded-xl bg-[#b86a12] px-4 text-xs font-extrabold text-white disabled:opacity-50"
                >
                  {busyId === "coverage-proposal" ? "Submitting..." : "Submit coverage request"}
                </button>
              </form>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <h3 className="text-base font-extrabold">Your delivery zones ({zones.length})</h3>
                <div className="mt-3 space-y-2">
                  {zones.length === 0 ? (
                    <p className="text-xs text-slate-500">No delivery zones assigned yet. Submit a proposal above or ask Super Admin to assign a zone.</p>
                  ) : (
                    zones.map((z) => (
                      <div key={z.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <strong className="text-sm">{z.name}</strong>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              z.enabled && z.adminApproved
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-amber-100 text-amber-800"
                            }`}
                          >
                            {z.enabled && z.adminApproved
                              ? "Live"
                              : !z.adminApproved
                                ? "Pending Admin"
                                : "Paused"}
                          </span>
                        </div>
                        <p className="mt-1 text-slate-600">
                          Radius: {(z.radiusMeters / 1000).toFixed(2)} km · {z.centerLatitude.toFixed(4)}, {z.centerLongitude.toFixed(4)}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setMapMode("proposal");
                            setProposalDraft({
                              requestType: "update",
                              zoneId: z.id,
                              name: z.name,
                              centerLatitude: z.centerLatitude,
                              centerLongitude: z.centerLongitude,
                              radiusKm: String((z.radiusMeters / 1000).toFixed(2)),
                              proposedEnabled: z.enabled,
                              note: "",
                            });
                          }}
                          className="mt-2 font-bold text-[#087dbb] underline"
                        >
                          Propose change
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <h3 className="text-base font-extrabold">Recent coverage proposals ({requests.length})</h3>
                <div className="mt-3 space-y-2">
                  {requests.length === 0 ? (
                    <p className="text-xs text-slate-500">No coverage proposals submitted yet.</p>
                  ) : (
                    requests.map((r) => (
                      <div key={r.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <strong>{r.name} ({r.requestType})</strong>
                          <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold capitalize">
                            {r.status}
                          </span>
                        </div>
                        <p className="mt-1 text-slate-600">
                          Radius {(r.radiusMeters / 1000).toFixed(2)} km · {formatDateTime(r.createdAt)}
                        </p>
                        {r.adminNote ? (
                          <p className="mt-1 font-semibold text-[#082f50]">Admin note: {r.adminNote}</p>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </section>
        ) : null}

        {initialTab === "summary" ? (
          <section className="space-y-4">
            <h2 className="text-xl font-extrabold">Order &amp; cash summary</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <p className="text-xs font-bold text-slate-500">Delivered gross value</p>
                <p className="mt-2 text-2xl font-extrabold tabular-nums">{money(summaryMetrics.grossPaise)}</p>
                <p className="mt-1 text-xs text-slate-500">{summaryMetrics.deliveredCount} delivered order(s)</p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <p className="text-xs font-bold text-slate-500">Cash / paid collected</p>
                <p className="mt-2 text-2xl font-extrabold tabular-nums text-emerald-700">
                  {money(summaryMetrics.codCollectedPaise)}
                </p>
                <p className="mt-1 text-xs text-slate-500">Marked paid on delivery</p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <p className="text-xs font-bold text-slate-500">Pending collection</p>
                <p className="mt-2 text-2xl font-extrabold tabular-nums text-amber-700">
                  {money(summaryMetrics.codPendingPaise)}
                </p>
                <p className="mt-1 text-xs text-slate-500">{summaryMetrics.openCount} active orders in progress</p>
              </div>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}

export function VendorHome() {
  return <VendorPortal initialTab="orders" />;
}
export function VendorStock() {
  return <VendorPortal initialTab="stock" />;
}
export function VendorStreets() {
  return <VendorPortal initialTab="coverage" />;
}
export function VendorLedger() {
  return <VendorPortal initialTab="summary" />;
}
