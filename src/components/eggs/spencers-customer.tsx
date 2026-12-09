import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  Briefcase,
  Building2,
  Check,
  ChevronRight,
  ClipboardList,
  Copy,
  Egg,
  House,
  LogOut,
  MapPin,
  MessageCircle,
  Milk,
  Minus,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  ShieldCheck,
  Soup,
  Trash2,
  UserRound,
  Wallet,
  X,
} from "lucide-react";
import { DeliveryMap, type MapCoords, type MapPlaceSuggestion } from "@/components/map/DeliveryMap";

type Tab = "home" | "activity" | "wallet" | "profile";
type ProductKey = "egg" | "water" | "milk" | "curd";
type AddressType = "Home" | "Work" | "Hostel / PG" | "Other";
type OrderFilter = "all" | "active" | "completed";

type CustomerSession = {
  id: string;
  name: string;
  phone: string;
};

type HealthState = {
  persistentDatabaseReady: boolean;
  otpConfigured: boolean;
  onlinePaymentsEnabled: boolean;
};

type CatalogItem = {
  unitPricePaise: number;
  packLabel: string;
  enabled: boolean;
};

type NativeCatalog = {
  egg: CatalogItem;
  water: CatalogItem;
  milk: CatalogItem;
  curd: CatalogItem;
};

type SavedAddress = {
  id: string;
  label: string;
  door: string;
  street: string;
  area: string;
  landmark: string;
  deliveryInstructions: string;
  city: string;
  pincode: string;
  latitude: number | null;
  longitude: number | null;
  isDefault: boolean;
};

type DeliveryCheck = {
  deliverable: boolean;
  reasonCode: string;
  message: string;
  zoneName: string | null;
  distanceMeters: number | null;
  coveringVendorCount: number;
};

type OrderEvent = {
  status: string;
  note: string;
  at: number;
};

type NativeOrder = {
  id: string;
  createdAt: number;
  quantity: number;
  eggQuantity: number;
  waterCanQuantity: number;
  milkQuantity: number;
  curdQuantity: number;
  milkUnitPricePaise: number;
  curdUnitPricePaise: number;
  bottleDepositPaise: number;
  emptyBottlesToReturn: boolean;
  totalPaise: number;
  payment: string;
  paymentStatus: string;
  status: string;
  partnerName: string;
  partnerPhone: string;
  deliveryOtp: string;
  addressLabel: string;
  deliveryInstructions: string;
  deliveryDistanceMeters: number | null;
  deliveryAddress: string;
  latitude: number | null;
  longitude: number | null;
  refundApplied: boolean;
  events: OrderEvent[];
};

type WalletTransaction = {
  id: string;
  orderId: string | null;
  type: string;
  amountPaise: number;
  balanceAfterPaise: number;
  description: string;
  createdAt: number;
};

type ComplaintItem = {
  id: string;
  message: string;
  status: string;
  createdAt: number;
};

type AddressDraft = {
  id: string | null;
  type: AddressType;
  label: string;
  door: string;
  street: string;
  area: string;
  landmark: string;
  deliveryInstructions: string;
  city: string;
  pincode: string;
  latitude: number | null;
  longitude: number | null;
};

const DEFAULT_CHENNAI_CENTER: MapCoords = { latitude: 13.0067, longitude: 80.2571 };
const BOTTLE_DEPOSIT_PAISE = 15000;
const MIN_EGGS = 10;

const ADDRESS_TYPES: { id: AddressType; label: string; icon: typeof House }[] = [
  { id: "Home", label: "Home", icon: House },
  { id: "Work", label: "Work", icon: Briefcase },
  { id: "Hostel / PG", label: "Hostel / PG", icon: Building2 },
  { id: "Other", label: "Other", icon: MapPin },
];

const STATUS_LABELS: Record<string, string> = {
  placed: "Order placed",
  accepted: "Partner assigned",
  preparing: "Packing order",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
  rejected: "Declined",
};

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: paise % 100 === 0 ? 0 : 2,
  }).format(paise / 100);

const formatDateTime = (ts: number) =>
  new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(ts));

const formatDistance = (meters: number | null) => {
  if (meters === null) return "";
  if (meters < 1000) return `${Math.round(meters)} m away`;
  return `${(meters / 1000).toFixed(1)} km away`;
};

function inferAddressType(label: string): AddressType {
  if (label === "Home" || label === "Work" || label === "Hostel / PG") return label;
  return "Other";
}

function emptyAddressDraft(existing?: SavedAddress | null): AddressDraft {
  if (existing) {
    return {
      id: existing.id,
      type: inferAddressType(existing.label),
      label: existing.label,
      door: existing.door,
      street: existing.street,
      area: existing.area,
      landmark: existing.landmark,
      deliveryInstructions: existing.deliveryInstructions,
      city: existing.city || "Chennai",
      pincode: existing.pincode,
      latitude: existing.latitude,
      longitude: existing.longitude,
    };
  }
  return {
    id: null,
    type: "Home",
    label: "Home",
    door: "",
    street: "",
    area: "",
    landmark: "",
    deliveryInstructions: "",
    city: "Chennai",
    pincode: "",
    latitude: null,
    longitude: null,
  };
}

async function fetchJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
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

export function SpencersCustomerApp() {
  const [tab, setTab] = useState<Tab>("home");
  const [booting, setBooting] = useState(true);
  const [customer, setCustomer] = useState<CustomerSession | null>(null);
  const [health, setHealth] = useState<HealthState>({
    persistentDatabaseReady: true,
    otpConfigured: true,
    onlinePaymentsEnabled: false,
  });
  const [catalog, setCatalog] = useState<NativeCatalog>({
    egg: { unitPricePaise: 700, packLabel: "per egg", enabled: true },
    water: { unitPricePaise: 3000, packLabel: "20-litre can", enabled: true },
    milk: { unitPricePaise: 0, packLabel: "", enabled: false },
    curd: { unitPricePaise: 0, packLabel: "", enabled: false },
  });

  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [guestLocation, setGuestLocation] = useState<{ coords: MapCoords; label: string } | null>(null);
  const [deliveryCheck, setDeliveryCheck] = useState<DeliveryCheck | null>(null);
  const [checkingDelivery, setCheckingDelivery] = useState(false);

  const [quantities, setQuantities] = useState<Record<ProductKey, number>>({
    egg: 0,
    water: 0,
    milk: 0,
    curd: 0,
  });
  const [emptyBottlesToReturn, setEmptyBottlesToReturn] = useState(true);
  const [orderInstructions, setOrderInstructions] = useState("");
  const [placingOrder, setPlacingOrder] = useState(false);

  const [orders, setOrders] = useState<NativeOrder[]>([]);
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("all");
  const [walletBalancePaise, setWalletBalancePaise] = useState(0);
  const [walletTransactions, setWalletTransactions] = useState<WalletTransaction[]>([]);
  const [complaints, setComplaints] = useState<ComplaintItem[]>([]);
  const [complaintText, setComplaintText] = useState("");
  const [submittingComplaint, setSubmittingComplaint] = useState(false);

  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState("");

  // Auth modal
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authName, setAuthName] = useState("");
  const [authPhone, setAuthPhone] = useState("");
  const [authOtpSent, setAuthOtpSent] = useState(false);
  const [authOtpCode, setAuthOtpCode] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [resendTimer, setResendTimer] = useState(0);

  // Address / Location editor modal
  const [addressModalOpen, setAddressModalOpen] = useState(false);
  const [addressDraft, setAddressDraft] = useState<AddressDraft>(() => emptyAddressDraft());
  const [addressModalCheck, setAddressModalCheck] = useState<DeliveryCheck | null>(null);
  const [addressModalBusy, setAddressModalBusy] = useState(false);
  const [addressModalError, setAddressModalError] = useState("");
  const reverseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeAddress = useMemo(
    () => addresses.find((a) => a.id === selectedAddressId) ?? addresses.find((a) => a.isDefault) ?? addresses[0] ?? null,
    [addresses, selectedAddressId],
  );

  const activeCoords = useMemo<MapCoords | null>(() => {
    if (activeAddress && activeAddress.latitude !== null && activeAddress.longitude !== null) {
      return { latitude: activeAddress.latitude, longitude: activeAddress.longitude };
    }
    return guestLocation?.coords ?? null;
  }, [activeAddress, guestLocation]);

  useEffect(() => {
    if (activeAddress?.deliveryInstructions) {
      setOrderInstructions(activeAddress.deliveryInstructions);
    } else if (!activeAddress) {
      setOrderInstructions("");
    }
  }, [activeAddress?.id]);

  useEffect(() => {
    if (resendTimer <= 0) return;
    const t = setTimeout(() => setResendTimer((v) => Math.max(0, v - 1)), 1000);
    return () => clearTimeout(t);
  }, [resendTimer]);

  const loadCustomerAccountData = useCallback(async () => {
    const [addrRes, orderRes, walletRes, compRes] = await Promise.all([
      fetchJson<{ ok: true; addresses: SavedAddress[] }>("/api/native/addresses"),
      fetchJson<{ ok: true; orders: NativeOrder[] }>("/api/native/orders"),
      fetchJson<{ ok: true; balancePaise: number; transactions: WalletTransaction[] }>("/api/native/wallet"),
      fetchJson<{ ok: true; complaints: ComplaintItem[] }>("/api/native/complaints"),
    ]);
    setAddresses(addrRes.addresses);
    setSelectedAddressId((prev) => {
      if (prev && addrRes.addresses.some((a) => a.id === prev)) return prev;
      return addrRes.addresses.find((a) => a.isDefault)?.id ?? addrRes.addresses[0]?.id ?? null;
    });
    setOrders(orderRes.orders);
    setWalletBalancePaise(walletRes.balancePaise);
    setWalletTransactions(walletRes.transactions);
    setComplaints(compRes.complaints);
  }, []);

  const refreshBootstrap = useCallback(async () => {
    setBooting(true);
    setError("");
    try {
      const [sessionRes, catalogRes, healthRes] = await Promise.all([
        fetchJson<{ ok: true; authenticated: boolean; customer?: CustomerSession }>("/api/customer-auth/session"),
        fetchJson<{ ok: true; catalog: NativeCatalog }>("/api/native/catalog").catch(() => null),
        fetchJson<{ ok: true } & HealthState>("/api/native/health").catch(() => null),
      ]);
      if (catalogRes?.catalog) setCatalog(catalogRes.catalog);
      if (healthRes) {
        setHealth({
          persistentDatabaseReady: Boolean(healthRes.persistentDatabaseReady),
          otpConfigured: Boolean(healthRes.otpConfigured),
          onlinePaymentsEnabled: Boolean(healthRes.onlinePaymentsEnabled),
        });
      }
      if (sessionRes.authenticated && sessionRes.customer) {
        setCustomer(sessionRes.customer);
        await loadCustomerAccountData();
      } else {
        setCustomer(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load Spencer's Enterprises.");
    } finally {
      setBooting(false);
    }
  }, [loadCustomerAccountData]);

  useEffect(() => {
    void refreshBootstrap();
  }, [refreshBootstrap]);

  // Verify live delivery eligibility whenever active coordinates or quantities change
  useEffect(() => {
    if (!activeCoords) {
      setDeliveryCheck(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setCheckingDelivery(true);
      try {
        const hasAnyQty =
          quantities.egg > 0 || quantities.water > 0 || quantities.milk > 0 || quantities.curd > 0;
        const result = await fetchJson<{ ok: true } & DeliveryCheck>("/api/native/delivery/check", {
          method: "POST",
          body: JSON.stringify({
            latitude: activeCoords.latitude,
            longitude: activeCoords.longitude,
            ...(hasAnyQty ? { quantities } : {}),
          }),
        });
        if (!cancelled) setDeliveryCheck(result);
      } catch {
        if (!cancelled) setDeliveryCheck(null);
      } finally {
        if (!cancelled) setCheckingDelivery(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeCoords?.latitude, activeCoords?.longitude, quantities]);

  const checkCoordinatesAvailability = useCallback(async (coords: MapCoords) => {
    try {
      const result = await fetchJson<{ ok: true } & DeliveryCheck>("/api/native/delivery/check", {
        method: "POST",
        body: JSON.stringify({ latitude: coords.latitude, longitude: coords.longitude }),
      });
      setAddressModalCheck(result);
    } catch {
      setAddressModalCheck(null);
    }
  }, []);

  const handleModalPinChange = useCallback(
    (coords: MapCoords) => {
      setAddressDraft((prev) => ({
        ...prev,
        latitude: coords.latitude,
        longitude: coords.longitude,
      }));
      void checkCoordinatesAvailability(coords);

      if (reverseTimerRef.current) clearTimeout(reverseTimerRef.current);
      reverseTimerRef.current = setTimeout(async () => {
        try {
          const res = await fetchJson<{ ok: true; place: MapPlaceSuggestion | null }>(
            `/api/native/geocode/reverse?lat=${coords.latitude}&lng=${coords.longitude}`,
          );
          const p = res.place;
          if (!p) return;
          setAddressDraft((prev) => ({
            ...prev,
            door: prev.door || p.door,
            street: p.street || prev.street,
            area: p.area || prev.area,
            landmark: prev.landmark || p.landmark,
            city: p.city || prev.city || "Chennai",
            pincode: p.pincode || prev.pincode,
          }));
        } catch {
          // Silent reverse geocode fallback: user can still type fields manually
        }
      }, 450);
    },
    [checkCoordinatesAvailability],
  );

  const handleModalPlaceSelect = useCallback(
    (place: MapPlaceSuggestion) => {
      setAddressDraft((prev) => ({
        ...prev,
        door: prev.door || place.door,
        street: place.street || prev.street,
        area: place.area || prev.area,
        landmark: place.landmark || prev.landmark,
        city: place.city || prev.city || "Chennai",
        pincode: place.pincode || prev.pincode,
        latitude: place.latitude,
        longitude: place.longitude,
      }));
      void checkCoordinatesAvailability({ latitude: place.latitude, longitude: place.longitude });
    },
    [checkCoordinatesAvailability],
  );

  const openAddressModal = (existing?: SavedAddress | null) => {
    const draft = emptyAddressDraft(existing ?? null);
    if (!draft.latitude && guestLocation) {
      draft.latitude = guestLocation.coords.latitude;
      draft.longitude = guestLocation.coords.longitude;
    }
    setAddressDraft(draft);
    setAddressModalError("");
    setAddressModalCheck(null);
    setAddressModalOpen(true);
    if (draft.latitude !== null && draft.longitude !== null) {
      void checkCoordinatesAvailability({ latitude: draft.latitude, longitude: draft.longitude });
    }
  };

  const handleSaveAddress = async (e: FormEvent) => {
    e.preventDefault();
    setAddressModalError("");
    if (addressDraft.latitude === null || addressDraft.longitude === null) {
      setAddressModalError("Tap on the map, search a street, or use GPS to pin your delivery doorstep.");
      return;
    }
    const label = addressDraft.type === "Other" ? addressDraft.label.trim() || "Other" : addressDraft.type;
    if (!addressDraft.door.trim() || !addressDraft.street.trim() || !addressDraft.area.trim() || !addressDraft.city.trim()) {
      setAddressModalError("Complete door/flat number, street, area, and city.");
      return;
    }
    if (!/^\d{6}$/.test(addressDraft.pincode.trim())) {
      setAddressModalError("Enter a valid 6-digit Indian pincode.");
      return;
    }

    // Logged-out visitor: save temporary map pin locally in session memory and close
    if (!customer) {
      setGuestLocation({
        coords: { latitude: addressDraft.latitude, longitude: addressDraft.longitude },
        label: [addressDraft.street.trim(), addressDraft.area.trim()].filter(Boolean).join(", "),
      });
      setOrderInstructions(addressDraft.deliveryInstructions.trim());
      setAddressModalOpen(false);
      setNotice("Delivery location pinned. Sign in with your mobile number when placing your order.");
      return;
    }

    setAddressModalBusy(true);
    try {
      const targetId = addressDraft.id ?? `ADDR-${Date.now()}`;
      const record: SavedAddress = {
        id: targetId,
        label,
        door: addressDraft.door.trim(),
        street: addressDraft.street.trim(),
        area: addressDraft.area.trim(),
        landmark: addressDraft.landmark.trim(),
        deliveryInstructions: addressDraft.deliveryInstructions.trim(),
        city: addressDraft.city.trim(),
        pincode: addressDraft.pincode.trim(),
        latitude: addressDraft.latitude,
        longitude: addressDraft.longitude,
        isDefault: true,
      };
      const updated = [
        record,
        ...addresses.filter((a) => a.id !== targetId).map((a) => ({ ...a, isDefault: false })),
      ].slice(0, 4);

      await fetchJson<{ ok: true }>("/api/native/addresses", {
        method: "POST",
        body: JSON.stringify({ addresses: updated }),
      });
      await loadCustomerAccountData();
      setSelectedAddressId(targetId);
      setAddressModalOpen(false);
      setNotice("Delivery address saved and pinned.");
    } catch (err) {
      setAddressModalError(err instanceof Error ? err.message : "Could not save delivery address.");
    } finally {
      setAddressModalBusy(false);
    }
  };

  const handleDeleteAddress = async (id: string) => {
    if (!customer) return;
    setError("");
    try {
      const remaining = addresses
        .filter((a) => a.id !== id)
        .map((a, idx) => ({ ...a, isDefault: idx === 0 }));
      await fetchJson("/api/native/addresses", {
        method: "POST",
        body: JSON.stringify({ addresses: remaining }),
      });
      await loadCustomerAccountData();
      setNotice("Address removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete address.");
    }
  };

  const handleSetDefaultAddress = async (id: string) => {
    setSelectedAddressId(id);
    if (!customer) return;
    try {
      const updated = addresses.map((a) => ({ ...a, isDefault: a.id === id }));
      await fetchJson("/api/native/addresses", {
        method: "POST",
        body: JSON.stringify({ addresses: updated }),
      });
      setAddresses(updated);
    } catch {
      // keep local selection even if persistence call fails transiently
    }
  };

  const handleRequestOtp = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError("");
    setAuthBusy(true);
    try {
      const res = await fetchJson<{ ok: true; resendAfterSeconds?: number }>("/api/customer-auth/request-otp", {
        method: "POST",
        body: JSON.stringify({ phone: authPhone }),
      });
      setAuthOtpSent(true);
      setResendTimer(res.resendAfterSeconds ?? 60);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Could not send OTP.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerifyOtp = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError("");
    setAuthBusy(true);
    try {
      const res = await fetchJson<{ ok: true; customer: CustomerSession }>("/api/customer-auth/verify-otp", {
        method: "POST",
        body: JSON.stringify({ phone: authPhone, code: authOtpCode, name: authName }),
      });
      setCustomer(res.customer);
      setAuthModalOpen(false);
      setAuthOtpSent(false);
      setAuthOtpCode("");
      await loadCustomerAccountData();
      setNotice(`Signed in as ${res.customer.name}.`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Invalid verification code.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetchJson("/api/customer-auth/logout", { method: "POST", body: JSON.stringify({}) });
    } catch {
      // clear local state anyway
    }
    setCustomer(null);
    setAddresses([]);
    setSelectedAddressId(null);
    setOrders([]);
    setWalletBalancePaise(0);
    setWalletTransactions([]);
    setComplaints([]);
    setTab("home");
    setNotice("Signed out.");
  };

  const adjustQuantity = (key: ProductKey, delta: number) => {
    setQuantities((prev) => {
      const current = prev[key];
      if (key === "egg") {
        if (current === 0 && delta > 0) return { ...prev, egg: MIN_EGGS };
        const next = current + delta;
        if (next > 0 && next < MIN_EGGS) return { ...prev, egg: delta < 0 ? 0 : MIN_EGGS };
        return { ...prev, egg: Math.max(0, Math.min(360, next)) };
      }
      const max = key === "water" ? 30 : 60;
      return { ...prev, [key]: Math.max(0, Math.min(max, current + delta)) };
    });
  };

  const bottleDepositPaise =
    quantities.water > 0 && !emptyBottlesToReturn ? quantities.water * BOTTLE_DEPOSIT_PAISE : 0;

  const orderTotalPaise =
    quantities.egg * catalog.egg.unitPricePaise +
    quantities.water * catalog.water.unitPricePaise +
    (catalog.milk.enabled ? quantities.milk * catalog.milk.unitPricePaise : 0) +
    (catalog.curd.enabled ? quantities.curd * catalog.curd.unitPricePaise : 0) +
    bottleDepositPaise;

  const canPlaceOrder =
    quantities.egg >= MIN_EGGS &&
    Boolean(activeAddress && activeAddress.latitude !== null && activeAddress.longitude !== null) &&
    Boolean(deliveryCheck?.deliverable) &&
    !placingOrder;

  const handlePlaceOrder = async () => {
    setError("");
    setNotice("");
    if (!customer) {
      setAuthModalOpen(true);
      return;
    }
    if (!activeAddress || activeAddress.latitude === null || activeAddress.longitude === null) {
      openAddressModal(activeAddress);
      return;
    }
    if (quantities.egg < MIN_EGGS) {
      setError(`Minimum order is ${MIN_EGGS} fresh eggs.`);
      return;
    }
    if (!deliveryCheck?.deliverable) {
      setError(deliveryCheck?.message || "We're not delivering here yet.");
      return;
    }

    setPlacingOrder(true);
    try {
      const res = await fetchJson<{ ok: true; order: { id: string; deliveryZoneName?: string } }>("/api/native/orders", {
        method: "POST",
        body: JSON.stringify({
          addressId: activeAddress.id,
          eggQuantity: quantities.egg,
          waterCanQuantity: quantities.water,
          milkQuantity: catalog.milk.enabled ? quantities.milk : 0,
          curdQuantity: catalog.curd.enabled ? quantities.curd : 0,
          emptyBottlesToReturn,
          deliveryInstructions: orderInstructions.trim(),
          paymentMethod: "cash_on_delivery",
        }),
      });
      setQuantities({ egg: 0, water: 0, milk: 0, curd: 0 });
      await loadCustomerAccountData();
      setTab("activity");
      setNotice(`Order ${res.order.id} placed${res.order.deliveryZoneName ? ` for ${res.order.deliveryZoneName}` : ""}. Pay cash on delivery.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not place order.");
    } finally {
      setPlacingOrder(false);
    }
  };

  const handleSubmitComplaint = async (e: FormEvent) => {
    e.preventDefault();
    if (!customer) {
      setAuthModalOpen(true);
      return;
    }
    if (complaintText.trim().length < 5) {
      setError("Describe your issue in at least 5 characters.");
      return;
    }
    setSubmittingComplaint(true);
    setError("");
    try {
      await fetchJson("/api/native/complaints", {
        method: "POST",
        body: JSON.stringify({ message: complaintText.trim() }),
      });
      setComplaintText("");
      await loadCustomerAccountData();
      setNotice("Support ticket submitted.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit support ticket.");
    } finally {
      setSubmittingComplaint(false);
    }
  };

  const filteredOrders = useMemo(() => {
    if (orderFilter === "active") {
      return orders.filter((o) => !["delivered", "cancelled", "rejected"].includes(o.status));
    }
    if (orderFilter === "completed") {
      return orders.filter((o) => ["delivered", "cancelled", "rejected"].includes(o.status));
    }
    return orders;
  }, [orders, orderFilter]);

  return (
    <div className="min-h-screen bg-customer text-customer-ink pb-24">
      <header className="sticky top-0 z-20 border-b border-customer-line bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-dark text-white">
              <Egg size={20} />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-brand">
                Spencer&apos;s Enterprises
              </p>
              <button
                type="button"
                onClick={() => openAddressModal(activeAddress)}
                className="flex max-w-full items-center gap-1.5 text-left text-sm font-bold text-customer-ink hover:text-brand"
              >
                <MapPin size={14} className="shrink-0 text-brand" />
                <span className="truncate">
                  {activeAddress
                    ? `${activeAddress.label} · ${activeAddress.street}, ${activeAddress.area}`
                    : guestLocation
                      ? `Pinned · ${guestLocation.label || `${guestLocation.coords.latitude.toFixed(4)}, ${guestLocation.coords.longitude.toFixed(4)}`}`
                      : "Set delivery pin on map"}
                </span>
                <ChevronRight size={14} className="shrink-0 text-customer-muted" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {customer ? (
              <button
                type="button"
                onClick={() => setTab("profile")}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-customer-line bg-customer px-3 text-xs font-bold text-customer-ink"
              >
                <UserRound size={14} className="text-brand" />
                <span className="hidden sm:inline">{customer.name}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAuthError("");
                  setAuthModalOpen(true);
                }}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-brand-dark px-3.5 text-xs font-bold text-white"
              >
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-4">
        {error ? (
          <div role="alert" className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800">
            <AlertCircle size={17} className="mt-0.5 shrink-0" />
            <span className="flex-1">{error}</span>
            <button type="button" onClick={() => setError("")} aria-label="Dismiss error">
              <X size={16} />
            </button>
          </div>
        ) : null}

        {notice ? (
          <div role="status" className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800">
            <Check size={16} className="shrink-0" />
            <span className="flex-1">{notice}</span>
            <button type="button" onClick={() => setNotice("")} aria-label="Dismiss notice">
              <X size={16} />
            </button>
          </div>
        ) : null}

        {tab === "home" ? (
          <>
            {/* Live Serviceability Card */}
            <section className="rounded-3xl border border-customer-line bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs font-bold uppercase tracking-wider text-brand">
                    Map-verified doorstep delivery
                  </p>
                  <h1 className="font-display text-2xl font-semibold text-customer-ink sm:text-3xl">
                    Fresh eggs, water cans &amp; dairy
                  </h1>
                </div>
                <button
                  type="button"
                  onClick={() => openAddressModal(activeAddress)}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-customer-line bg-customer px-3 text-xs font-bold text-brand-dark hover:bg-brand-pale/60"
                >
                  <MapPin size={14} className="text-brand" />
                  {activeAddress ? "Change location" : "Pin on map"}
                </button>
              </div>

              {customer && addresses.length > 0 ? (
                <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
                  {addresses.map((addr) => {
                    const selected = activeAddress?.id === addr.id;
                    return (
                      <button
                        key={addr.id}
                        type="button"
                        onClick={() => void handleSetDefaultAddress(addr.id)}
                        className={`shrink-0 rounded-xl border px-3 py-2 text-left text-xs transition ${
                          selected
                            ? "border-brand bg-brand-pale/70 text-brand-dark"
                            : "border-customer-line bg-white text-customer-ink hover:bg-slate-50"
                        }`}
                      >
                        <p className="font-bold">{addr.label}</p>
                        <p className="max-w-[160px] truncate text-[11px] text-customer-muted">
                          {addr.street}, {addr.area}
                        </p>
                      </button>
                    );
                  })}
                  {addresses.length < 4 ? (
                    <button
                      type="button"
                      onClick={() => openAddressModal(null)}
                      className="shrink-0 rounded-xl border border-dashed border-customer-line px-3 py-2 text-xs font-bold text-brand"
                    >
                      + Add address
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-3">
                {!activeCoords ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    <span>
                      Pin your doorstep on the map to verify live delivery coverage before placing an order.
                    </span>
                    <button
                      type="button"
                      onClick={() => openAddressModal(activeAddress)}
                      className="rounded-lg bg-amber-900 px-3 py-1.5 font-bold text-white"
                    >
                      Open map
                    </button>
                  </div>
                ) : checkingDelivery ? (
                  <div className="flex items-center gap-2 rounded-2xl border border-customer-line bg-customer p-3 text-xs font-medium text-customer-muted">
                    <RefreshCw size={14} className="animate-spin text-brand" />
                    Checking delivery coverage for your pinned coordinates...
                  </div>
                ) : deliveryCheck?.deliverable ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                    <div className="flex items-center gap-2">
                      <Check size={16} className="shrink-0 text-emerald-700" />
                      <span>
                        <strong>Delivery available</strong>
                        {deliveryCheck.zoneName ? ` · ${deliveryCheck.zoneName}` : ""}
                        {deliveryCheck.distanceMeters !== null ? ` (${formatDistance(deliveryCheck.distanceMeters)})` : ""}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
                    <div className="flex items-center gap-2">
                      <AlertCircle size={16} className="shrink-0 text-rose-700" />
                      <span>
                        <strong>{deliveryCheck?.message || "We're not delivering here yet."}</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => openAddressModal(activeAddress)}
                      className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 font-bold text-rose-800"
                    >
                      Check another pin
                    </button>
                  </div>
                )}
              </div>
            </section>

            {/* Product Catalog */}
            <section className="grid gap-3">
              {/* Fresh Eggs */}
              <article className="rounded-3xl border border-customer-line bg-white p-4 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-amber-50 text-amber-700">
                      <Egg size={24} />
                    </div>
                    <div>
                      <h2 className="text-lg font-extrabold text-customer-ink">Fresh Eggs</h2>
                      <p className="text-xs text-customer-muted">
                        Hand-checked farm-fresh eggs · Minimum {MIN_EGGS} eggs per order
                      </p>
                      <p className="mt-1 text-sm font-extrabold text-brand-dark">
                        {money(catalog.egg.unitPricePaise)} per egg
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Decrease eggs"
                      onClick={() => adjustQuantity("egg", -1)}
                      disabled={quantities.egg === 0}
                      className="grid h-10 w-10 place-items-center rounded-xl border border-customer-line bg-white text-customer-ink disabled:opacity-35"
                    >
                      <Minus size={16} />
                    </button>
                    <span className="min-w-8 text-center text-base font-extrabold tabular-nums">
                      {quantities.egg}
                    </span>
                    <button
                      type="button"
                      aria-label="Increase eggs"
                      onClick={() => adjustQuantity("egg", 1)}
                      className="grid h-10 w-10 place-items-center rounded-xl bg-brand-dark text-white"
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {[10, 12, 30, 60].map((pack) => (
                    <button
                      key={pack}
                      type="button"
                      onClick={() => setQuantities((p) => ({ ...p, egg: pack }))}
                      className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                        quantities.egg === pack
                          ? "border-brand-dark bg-brand-dark text-white"
                          : "border-customer-line bg-customer text-customer-ink hover:bg-brand-pale/60"
                      }`}
                    >
                      {pack} eggs · {money(pack * catalog.egg.unitPricePaise)}
                    </button>
                  ))}
                </div>
              </article>

              {/* Water Can */}
              <article className="rounded-3xl border border-customer-line bg-white p-4 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-sky-50 text-brand">
                      <RefreshCw size={22} />
                    </div>
                    <div>
                      <h2 className="text-lg font-extrabold text-customer-ink">Water Can (20L)</h2>
                      <p className="text-xs text-customer-muted">Sealed 20-litre drinking water can</p>
                      <p className="mt-1 text-sm font-extrabold text-brand-dark">
                        {money(catalog.water.unitPricePaise)} per can · ₹150 deposit if no empty can
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Decrease water cans"
                      onClick={() => adjustQuantity("water", -1)}
                      disabled={quantities.water === 0}
                      className="grid h-10 w-10 place-items-center rounded-xl border border-customer-line bg-white text-customer-ink disabled:opacity-35"
                    >
                      <Minus size={16} />
                    </button>
                    <span className="min-w-8 text-center text-base font-extrabold tabular-nums">
                      {quantities.water}
                    </span>
                    <button
                      type="button"
                      aria-label="Increase water cans"
                      onClick={() => adjustQuantity("water", 1)}
                      className="grid h-10 w-10 place-items-center rounded-xl bg-brand-dark text-white"
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                </div>
                {quantities.water > 0 ? (
                  <label className="mt-3 flex items-center gap-2 rounded-xl border border-customer-line bg-customer px-3 py-2 text-xs font-semibold text-customer-ink">
                    <input
                      type="checkbox"
                      checked={emptyBottlesToReturn}
                      onChange={(e) => setEmptyBottlesToReturn(e.target.checked)}
                    />
                    I have {quantities.water} empty 20L can(s) to exchange (avoids ₹150/can deposit)
                  </label>
                ) : null}
              </article>

              {/* Milk & Curd driven strictly by live catalog */}
              <div className="grid gap-3 sm:grid-cols-2">
                {([
                  { key: "milk" as const, title: "Milk", icon: Milk, color: "bg-indigo-50 text-indigo-700" },
                  { key: "curd" as const, title: "Curd", icon: Soup, color: "bg-emerald-50 text-emerald-700" },
                ]).map(({ key, title, icon: Icon, color }) => {
                  const item = catalog[key];
                  return (
                    <article key={key} className="rounded-3xl border border-customer-line bg-white p-4 shadow-sm">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-3">
                          <div className={`grid h-11 w-11 shrink-0 place-items-center rounded-2xl ${color}`}>
                            <Icon size={20} />
                          </div>
                          <div>
                            <h2 className="text-base font-extrabold text-customer-ink">{title}</h2>
                            {item.enabled ? (
                              <>
                                <p className="text-xs text-customer-muted">{item.packLabel}</p>
                                <p className="mt-1 text-sm font-extrabold text-brand-dark">
                                  {money(item.unitPricePaise)}
                                </p>
                              </>
                            ) : (
                              <p className="mt-0.5 text-xs font-medium text-customer-muted">
                                Coming soon in your area
                              </p>
                            )}
                          </div>
                        </div>
                        {item.enabled ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label={`Decrease ${title}`}
                              onClick={() => adjustQuantity(key, -1)}
                              disabled={quantities[key] === 0}
                              className="grid h-9 w-9 place-items-center rounded-xl border border-customer-line bg-white disabled:opacity-35"
                            >
                              <Minus size={14} />
                            </button>
                            <span className="min-w-6 text-center text-sm font-extrabold tabular-nums">
                              {quantities[key]}
                            </span>
                            <button
                              type="button"
                              aria-label={`Increase ${title}`}
                              onClick={() => adjustQuantity(key, 1)}
                              className="grid h-9 w-9 place-items-center rounded-xl bg-brand-dark text-white"
                            >
                              <Plus size={14} />
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>

            {/* Checkout Summary */}
            <section className="rounded-3xl border border-customer-line bg-white p-4 shadow-sm">
              <h2 className="text-base font-extrabold text-customer-ink">Order summary</h2>
              <div className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between text-customer-muted">
                  <span>Eggs ({quantities.egg})</span>
                  <span className="tabular-nums font-semibold text-customer-ink">
                    {money(quantities.egg * catalog.egg.unitPricePaise)}
                  </span>
                </div>
                {quantities.water > 0 ? (
                  <div className="flex justify-between text-customer-muted">
                    <span>Water cans ({quantities.water})</span>
                    <span className="tabular-nums font-semibold text-customer-ink">
                      {money(quantities.water * catalog.water.unitPricePaise)}
                    </span>
                  </div>
                ) : null}
                {bottleDepositPaise > 0 ? (
                  <div className="flex justify-between text-customer-muted">
                    <span>Refundable bottle deposit</span>
                    <span className="tabular-nums font-semibold text-customer-ink">
                      {money(bottleDepositPaise)}
                    </span>
                  </div>
                ) : null}
                {catalog.milk.enabled && quantities.milk > 0 ? (
                  <div className="flex justify-between text-customer-muted">
                    <span>Milk ({quantities.milk})</span>
                    <span className="tabular-nums font-semibold text-customer-ink">
                      {money(quantities.milk * catalog.milk.unitPricePaise)}
                    </span>
                  </div>
                ) : null}
                {catalog.curd.enabled && quantities.curd > 0 ? (
                  <div className="flex justify-between text-customer-muted">
                    <span>Curd ({quantities.curd})</span>
                    <span className="tabular-nums font-semibold text-customer-ink">
                      {money(quantities.curd * catalog.curd.unitPricePaise)}
                    </span>
                  </div>
                ) : null}
                <div className="flex justify-between border-t border-customer-line pt-2 text-base font-extrabold">
                  <span>Total (Cash on Delivery)</span>
                  <span className="tabular-nums text-brand-dark">{money(orderTotalPaise)}</span>
                </div>
              </div>

              <div className="mt-3">
                <label className="block text-xs font-bold text-customer-muted" htmlFor="order-instructions">
                  Delivery instructions (optional)
                </label>
                <input
                  id="order-instructions"
                  value={orderInstructions}
                  onChange={(e) => setOrderInstructions(e.target.value)}
                  maxLength={240}
                  placeholder="Gate code, call on arrival, leave with security..."
                  className="mt-1 min-h-11 w-full rounded-xl border border-customer-line bg-customer px-3 text-sm outline-none focus:border-brand"
                />
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-customer px-3 py-2 text-xs text-customer-muted">
                <span>Payment: <strong className="text-customer-ink">Cash on Delivery</strong></span>
                {!health.onlinePaymentsEnabled ? (
                  <span>UPI / Online checkout opening soon</span>
                ) : null}
              </div>

              <div className="mt-4">
                {!customer ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAuthError("");
                      setAuthModalOpen(true);
                    }}
                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand-dark px-4 text-sm font-extrabold text-white"
                  >
                    Sign in with mobile OTP to place order
                  </button>
                ) : !activeAddress || activeAddress.latitude === null || activeAddress.longitude === null ? (
                  <button
                    type="button"
                    onClick={() => openAddressModal(activeAddress)}
                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-4 text-sm font-extrabold text-white"
                  >
                    <MapPin size={16} /> Pin delivery address on map
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!canPlaceOrder}
                    onClick={() => void handlePlaceOrder()}
                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand-dark px-4 text-sm font-extrabold text-white disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {placingOrder
                      ? "Placing order..."
                      : quantities.egg < MIN_EGGS
                        ? `Add at least ${MIN_EGGS} eggs to checkout`
                        : !deliveryCheck?.deliverable
                          ? deliveryCheck?.message || "Outside active delivery coverage"
                          : `Place COD order · ${money(orderTotalPaise)}`}
                  </button>
                )}
              </div>
            </section>
          </>
        ) : null}

        {tab === "activity" ? (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h1 className="font-display text-2xl font-semibold">Your orders</h1>
              <div className="flex gap-1 rounded-xl border border-customer-line bg-white p-1">
                {(["all", "active", "completed"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setOrderFilter(f)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold capitalize ${
                      orderFilter === f ? "bg-brand-dark text-white" : "text-customer-muted"
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            {!customer ? (
              <div className="rounded-3xl border border-customer-line bg-white p-6 text-center">
                <p className="text-sm text-customer-muted">Sign in with your mobile number to view live orders and delivery OTPs.</p>
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-brand-dark px-5 text-xs font-bold text-white"
                >
                  Sign in
                </button>
              </div>
            ) : filteredOrders.length === 0 ? (
              <div className="rounded-3xl border border-customer-line bg-white p-8 text-center text-sm text-customer-muted">
                No orders in this filter yet.
              </div>
            ) : (
              filteredOrders.map((order) => (
                <article key={order.id} className="rounded-3xl border border-customer-line bg-white p-4 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-brand">{order.id}</p>
                      <p className="text-xs text-customer-muted">{formatDateTime(order.createdAt)}</p>
                    </div>
                    <div className="text-right">
                      <span className="inline-block rounded-full border border-customer-line bg-customer px-2.5 py-1 text-xs font-bold">
                        {STATUS_LABELS[order.status] ?? order.status}
                      </span>
                      <p className="mt-1 text-base font-extrabold tabular-nums">{money(order.totalPaise)}</p>
                    </div>
                  </div>

                  <p className="mt-3 text-sm font-semibold">
                    {[
                      order.eggQuantity > 0 ? `Fresh Eggs × ${order.eggQuantity}` : "",
                      order.waterCanQuantity > 0 ? `Water Can × ${order.waterCanQuantity}` : "",
                      order.milkQuantity > 0 ? `Milk × ${order.milkQuantity}` : "",
                      order.curdQuantity > 0 ? `Curd × ${order.curdQuantity}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>

                  <p className="mt-1 text-xs text-customer-muted">
                    {order.addressLabel} · {order.deliveryAddress}
                    {order.deliveryDistanceMeters !== null ? ` (${formatDistance(order.deliveryDistanceMeters)})` : ""}
                  </p>
                  {order.deliveryInstructions ? (
                    <p className="mt-1 text-xs text-brand-dark">Instructions: {order.deliveryInstructions}</p>
                  ) : null}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-customer p-3 text-xs">
                    <div>
                      <span className="text-customer-muted">Delivery partner: </span>
                      <strong>{order.partnerName || "Assigning soon"}</strong>
                      {order.partnerPhone ? ` · ${order.partnerPhone}` : ""}
                    </div>
                    {order.deliveryOtp && order.status !== "cancelled" && order.status !== "delivered" ? (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(order.deliveryOtp);
                          setCopiedId(order.id);
                          setTimeout(() => setCopiedId(""), 1500);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-customer-line bg-white px-2.5 py-1 font-mono font-bold text-brand-dark"
                      >
                        OTP: {order.deliveryOtp}
                        <Copy size={12} />
                        {copiedId === order.id ? <span className="font-sans text-[10px] text-emerald-700">Copied</span> : null}
                      </button>
                    ) : null}
                  </div>

                  {order.events?.length > 0 ? (
                    <ul className="mt-3 space-y-1 border-t border-customer-line pt-2 text-[11px] text-customer-muted">
                      {order.events.map((ev, i) => (
                        <li key={i} className="flex justify-between gap-2">
                          <span>{ev.note || STATUS_LABELS[ev.status] || ev.status}</span>
                          <span className="shrink-0">{formatDateTime(ev.at)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </article>
              ))
            )}
          </section>
        ) : null}

        {tab === "wallet" ? (
          <section className="space-y-3">
            <div className="rounded-3xl bg-brand-dark p-5 text-white shadow-sm">
              <p className="text-xs font-bold uppercase tracking-wider text-sky-300">Spencer&apos;s Wallet</p>
              <p className="mt-2 text-3xl font-extrabold tabular-nums">{money(walletBalancePaise)}</p>
              <p className="mt-1 text-xs text-white/75">Refunds and eligible adjustments are credited automatically.</p>
            </div>
            {!customer ? (
              <div className="rounded-3xl border border-customer-line bg-white p-6 text-center text-sm text-customer-muted">
                Sign in to inspect your wallet balance and transactions.
              </div>
            ) : walletTransactions.length === 0 ? (
              <div className="rounded-3xl border border-customer-line bg-white p-6 text-center text-sm text-customer-muted">
                No wallet transactions yet.
              </div>
            ) : (
              <div className="space-y-2">
                {walletTransactions.map((tx) => (
                  <div key={tx.id} className="flex items-center justify-between gap-3 rounded-2xl border border-customer-line bg-white p-3.5 text-sm">
                    <div>
                      <p className="font-bold text-customer-ink">{tx.description || tx.type}</p>
                      <p className="text-xs text-customer-muted">{formatDateTime(tx.createdAt)}</p>
                    </div>
                    <strong className="tabular-nums text-emerald-700">+{money(tx.amountPaise)}</strong>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : null}

        {tab === "profile" ? (
          <section className="space-y-4">
            <div className="rounded-3xl border border-customer-line bg-white p-4 shadow-sm">
              {customer ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-xl font-extrabold">{customer.name}</h1>
                    <p className="flex items-center gap-1.5 text-xs text-customer-muted">
                      <Phone size={13} /> {customer.phone}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-customer-line px-3 text-xs font-bold text-rose-700 hover:bg-rose-50"
                  >
                    <LogOut size={14} /> Sign out
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h1 className="text-lg font-extrabold">Account</h1>
                    <p className="text-xs text-customer-muted">Sign in via mobile OTP to save up to 4 addresses and track deliveries.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAuthModalOpen(true)}
                    className="min-h-10 rounded-xl bg-brand-dark px-4 text-xs font-bold text-white"
                  >
                    Sign in
                  </button>
                </div>
              )}
            </div>

            {customer ? (
              <>
                <div className="rounded-3xl border border-customer-line bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-extrabold">Saved addresses ({addresses.length}/4)</h2>
                    {addresses.length < 4 ? (
                      <button
                        type="button"
                        onClick={() => openAddressModal(null)}
                        className="rounded-xl bg-brand px-3 py-1.5 text-xs font-bold text-white"
                      >
                        + Add address
                      </button>
                    ) : null}
                  </div>
                  <div className="mt-3 space-y-2">
                    {addresses.length === 0 ? (
                      <p className="text-xs text-customer-muted">No saved addresses yet. Add a doorstep pin on the map.</p>
                    ) : (
                      addresses.map((addr) => (
                        <div key={addr.id} className="rounded-2xl border border-customer-line bg-customer p-3 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-extrabold text-customer-ink">
                                {addr.label} {addr.isDefault ? "· Default" : ""}
                              </p>
                              <p className="mt-0.5 text-customer-muted">
                                {addr.door}, {addr.street}, {addr.area}, {addr.city} - {addr.pincode}
                              </p>
                              {addr.latitude !== null && addr.longitude !== null ? (
                                <p className="mt-0.5 font-mono text-[11px] text-brand-dark">
                                  Pinned: {addr.latitude.toFixed(5)}, {addr.longitude.toFixed(5)}
                                </p>
                              ) : (
                                <p className="mt-0.5 font-semibold text-amber-800">Map pin needed before checkout</p>
                              )}
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openAddressModal(addr)}
                                aria-label="Edit address"
                                className="rounded-lg border border-customer-line bg-white p-2 text-customer-ink"
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteAddress(addr.id)}
                                aria-label="Delete address"
                                className="rounded-lg border border-customer-line bg-white p-2 text-rose-700"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-3xl border border-customer-line bg-white p-4 shadow-sm">
                  <h2 className="flex items-center gap-2 text-base font-extrabold">
                    <MessageCircle size={17} className="text-brand" /> Customer support
                  </h2>
                  <form onSubmit={handleSubmitComplaint} className="mt-3 space-y-2.5">
                    <textarea
                      value={complaintText}
                      onChange={(e) => setComplaintText(e.target.value)}
                      rows={3}
                      maxLength={2000}
                      placeholder="Report a missing item, delivery issue, or bottle deposit query..."
                      className="w-full rounded-xl border border-customer-line bg-customer p-3 text-sm outline-none focus:border-brand"
                    />
                    <button
                      type="submit"
                      disabled={submittingComplaint}
                      className="min-h-11 rounded-xl bg-brand-dark px-4 text-xs font-bold text-white disabled:opacity-50"
                    >
                      {submittingComplaint ? "Submitting..." : "Submit ticket"}
                    </button>
                  </form>

                  {complaints.length > 0 ? (
                    <div className="mt-4 space-y-2 border-t border-customer-line pt-3">
                      {complaints.map((c) => (
                        <div key={c.id} className="rounded-xl border border-customer-line bg-customer p-3 text-xs">
                          <div className="flex justify-between font-bold">
                            <span className="text-brand">{c.id}</span>
                            <span className="capitalize">{c.status.replaceAll("_", " ")}</span>
                          </div>
                          <p className="mt-1 text-customer-ink">{c.message}</p>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}

            <div className="flex flex-wrap gap-3 text-xs text-customer-muted">
              <a href="/vendor" className="underline hover:text-brand-dark">Vendor Portal</a>
              <a href="/superadmin" className="underline hover:text-brand-dark">Super Admin</a>
            </div>
          </section>
        ) : null}
      </main>

      {/* Bottom Navigation */}
      <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-customer-line bg-white/95 backdrop-blur">
        <div className="mx-auto grid max-w-3xl grid-cols-4 px-2 py-1.5">
          {([
            { id: "home" as const, label: "Order", icon: Egg },
            { id: "activity" as const, label: "Orders", icon: ClipboardList },
            { id: "wallet" as const, label: "Wallet", icon: Wallet },
            { id: "profile" as const, label: "Account", icon: UserRound },
          ]).map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-bold transition ${
                  active ? "text-brand-dark" : "text-customer-muted"
                }`}
              >
                <Icon size={18} className={active ? "text-brand" : ""} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* DiOTP Sign-In Modal */}
      {authModalOpen ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-3xl border border-customer-line bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-brand">Spencer&apos;s Enterprises</p>
                <h2 className="mt-1 text-xl font-extrabold text-customer-ink">Mobile OTP sign in</h2>
              </div>
              <button type="button" onClick={() => setAuthModalOpen(false)} aria-label="Close sign in">
                <X size={20} />
              </button>
            </div>

            {!authOtpSent ? (
              <form onSubmit={handleRequestOtp} className="mt-4 space-y-3">
                <div>
                  <label className="block text-xs font-bold text-customer-muted" htmlFor="cust-name">
                    Your name (for new accounts)
                  </label>
                  <input
                    id="cust-name"
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    placeholder="Full name"
                    className="mt-1 min-h-11 w-full rounded-xl border border-customer-line px-3 text-sm outline-none focus:border-brand"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-customer-muted" htmlFor="cust-phone">
                    10-digit Indian mobile number
                  </label>
                  <input
                    id="cust-phone"
                    type="tel"
                    inputMode="numeric"
                    required
                    value={authPhone}
                    onChange={(e) => setAuthPhone(e.target.value)}
                    placeholder="98401 23456"
                    className="mt-1 min-h-11 w-full rounded-xl border border-customer-line px-3 text-sm outline-none focus:border-brand"
                  />
                </div>
                {authError ? <p role="alert" className="text-xs font-semibold text-rose-700">{authError}</p> : null}
                <button
                  type="submit"
                  disabled={authBusy}
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-dark text-sm font-extrabold text-white disabled:opacity-50"
                >
                  <ShieldCheck size={16} />
                  {authBusy ? "Sending OTP..." : "Send verification OTP"}
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} className="mt-4 space-y-3">
                <p className="text-xs text-customer-muted">
                  Enter the 6-digit OTP sent via SMS to <strong>{authPhone}</strong>.
                </p>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={authOtpCode}
                  onChange={(e) => setAuthOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="6-digit OTP"
                  className="min-h-12 w-full rounded-xl border border-customer-line px-3 text-center text-lg font-extrabold tracking-[0.35em] outline-none focus:border-brand"
                />
                {authError ? <p role="alert" className="text-xs font-semibold text-rose-700">{authError}</p> : null}
                <button
                  type="submit"
                  disabled={authBusy || authOtpCode.length < 4}
                  className="flex min-h-12 w-full items-center justify-center rounded-xl bg-brand-dark text-sm font-extrabold text-white disabled:opacity-50"
                >
                  {authBusy ? "Verifying..." : "Verify & continue"}
                </button>
                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    onClick={() => setAuthOtpSent(false)}
                    className="font-semibold text-customer-muted underline"
                  >
                    Change number
                  </button>
                  <button
                    type="button"
                    disabled={resendTimer > 0 || authBusy}
                    onClick={(e) => void handleRequestOtp(e)}
                    className="font-bold text-brand disabled:opacity-50"
                  >
                    {resendTimer > 0 ? `Resend in ${resendTimer}s` : "Resend OTP"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      ) : null}

      {/* Map-First Delivery Address Modal */}
      {addressModalOpen ? (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 p-3 sm:p-5 backdrop-blur-sm">
          <div className="mx-auto my-2 w-full max-w-2xl rounded-3xl border border-customer-line bg-white p-4 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-brand">Pin your doorstep</p>
                <h2 className="text-xl font-extrabold text-customer-ink">Delivery location &amp; address</h2>
              </div>
              <button type="button" onClick={() => setAddressModalOpen(false)} aria-label="Close address editor">
                <X size={20} />
              </button>
            </div>

            <div className="mt-4">
              <DeliveryMap
                center={
                  addressDraft.latitude !== null && addressDraft.longitude !== null
                    ? { latitude: addressDraft.latitude, longitude: addressDraft.longitude }
                    : activeCoords ?? DEFAULT_CHENNAI_CENTER
                }
                pin={
                  addressDraft.latitude !== null && addressDraft.longitude !== null
                    ? { latitude: addressDraft.latitude, longitude: addressDraft.longitude }
                    : null
                }
                onPinChange={handleModalPinChange}
                onPlaceSelect={handleModalPlaceSelect}
                heightClass="h-56 sm:h-64"
              />
            </div>

            {addressModalCheck ? (
              <div
                className={`mt-3 rounded-xl border p-3 text-xs font-semibold ${
                  addressModalCheck.deliverable
                    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                    : "border-rose-200 bg-rose-50 text-rose-900"
                }`}
              >
                {addressModalCheck.deliverable
                  ? `Delivery available · ${addressModalCheck.zoneName ?? "Active zone"} (${formatDistance(addressModalCheck.distanceMeters)})`
                  : addressModalCheck.message}
              </div>
            ) : null}

            <form onSubmit={handleSaveAddress} className="mt-4 space-y-3">
              <div className="flex flex-wrap gap-2">
                {ADDRESS_TYPES.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setAddressDraft((prev) => ({ ...prev, type: id, label: id === "Other" ? prev.label : id }))}
                    className={`inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-bold ${
                      addressDraft.type === id
                        ? "border-brand-dark bg-brand-dark text-white"
                        : "border-customer-line bg-white text-customer-ink"
                    }`}
                  >
                    <Icon size={14} /> {label}
                  </button>
                ))}
              </div>

              {addressDraft.type === "Other" ? (
                <input
                  value={addressDraft.label}
                  onChange={(e) => setAddressDraft((p) => ({ ...p, label: e.target.value }))}
                  placeholder="Address label (e.g., Parents Home)"
                  maxLength={40}
                  className="min-h-11 w-full rounded-xl border border-customer-line px-3 text-sm"
                />
              ) : null}

              <div className="grid gap-2.5 sm:grid-cols-2">
                <input
                  required
                  value={addressDraft.door}
                  onChange={(e) => setAddressDraft((p) => ({ ...p, door: e.target.value }))}
                  placeholder="Flat / House No. / Block *"
                  maxLength={80}
                  className="min-h-11 rounded-xl border border-customer-line px-3 text-sm"
                />
                <input
                  required
                  value={addressDraft.street}
                  onChange={(e) => setAddressDraft((p) => ({ ...p, street: e.target.value }))}
                  placeholder="Street / Cross Road *"
                  maxLength={120}
                  className="min-h-11 rounded-xl border border-customer-line px-3 text-sm"
                />
                <input
                  required
                  value={addressDraft.area}
                  onChange={(e) => setAddressDraft((p) => ({ ...p, area: e.target.value }))}
                  placeholder="Area / Locality *"
                  maxLength={120}
                  className="min-h-11 rounded-xl border border-customer-line px-3 text-sm"
                />
                <input
                  value={addressDraft.landmark}
                  onChange={(e) => setAddressDraft((p) => ({ ...p, landmark: e.target.value }))}
                  placeholder="Nearby landmark (optional)"
                  maxLength={120}
                  className="min-h-11 rounded-xl border border-customer-line px-3 text-sm"
                />
                <input
                  required
                  value={addressDraft.city}
                  onChange={(e) => setAddressDraft((p) => ({ ...p, city: e.target.value }))}
                  placeholder="City *"
                  maxLength={60}
                  className="min-h-11 rounded-xl border border-customer-line px-3 text-sm"
                />
                <input
                  required
                  inputMode="numeric"
                  value={addressDraft.pincode}
                  onChange={(e) => setAddressDraft((p) => ({ ...p, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) }))}
                  placeholder="6-digit pincode *"
                  maxLength={6}
                  className="min-h-11 rounded-xl border border-customer-line px-3 text-sm"
                />
              </div>

              <input
                value={addressDraft.deliveryInstructions}
                onChange={(e) => setAddressDraft((p) => ({ ...p, deliveryInstructions: e.target.value }))}
                placeholder="Delivery instructions (gate code, call on arrival, leave at door)"
                maxLength={240}
                className="min-h-11 w-full rounded-xl border border-customer-line px-3 text-sm"
              />

              {addressModalError ? (
                <p role="alert" className="text-xs font-semibold text-rose-700">{addressModalError}</p>
              ) : null}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setAddressModalOpen(false)}
                  className="min-h-11 rounded-xl border border-customer-line px-4 text-xs font-bold text-customer-ink"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addressModalBusy}
                  className="min-h-11 rounded-xl bg-brand-dark px-5 text-xs font-extrabold text-white disabled:opacity-50"
                >
                  {addressModalBusy ? "Saving..." : customer ? "Save pinned address" : "Use this location"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {booting ? (
        <div className="sr-only" aria-live="polite">Loading Spencer&apos;s Enterprises</div>
      ) : null}
    </div>
  );
}
