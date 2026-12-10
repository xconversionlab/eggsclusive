import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowRight,
  Briefcase,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Copy,
  Egg,
  House,
  LogOut,
  MapPin,
  Milk,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Soup,
  Trash2,
  UserRound,
  Wallet,
  X,
  MessageCircle,
} from "lucide-react";

type Tab = "home" | "activity" | "wallet" | "profile";
type ProductKey = "egg" | "water" | "milk" | "curd";
type AddressType = "Home" | "Work" | "Hostel / PG" | "Other";
type OrderStatus =
  | "placed"
  | "accepted"
  | "preparing"
  | "out_for_delivery"
  | "delivered"
  | "rejected"
  | "cancelled";
type OrderFilter = "all" | "active" | "completed";

type Address = {
  id: string;
  type?: AddressType;
  label: string;
  recipient: string;
  line1: string;
  line2: string;
  area: string;
  city: string;
  pincode: string;
  landmark: string;
};

type OrderLine = { product: ProductKey; name: string; quantity: number };

type CustomerOrder = {
  id: string;
  createdAt: string;
  status: OrderStatus;
  lines: OrderLine[];
  totalPaise: number;
  deliveryOtp: string;
  address: Address;
  awaitingQuote: boolean;
  partnerName?: string;
  partnerPhone?: string;
  refundPaise?: number;
  paymentStatus: string;
};

type Complaint = { id: string; message: string; createdAt: string };

type AppData = {
  profile: { name: string; phone: string; verified: boolean };
  addresses: Address[];
  activeAddressId: string | null;
  quantities: Record<ProductKey, number>;
  noEmptyBottles: boolean;
  orders: CustomerOrder[];
  walletPaise: number;
  walletNotes: string[];
  complaints: Complaint[];
};

const MIN_EGG_QUANTITY = 10;

const PRICE = { egg: 700, water: 3000, bottle: 15000 };

const PRODUCT_NAMES: Record<ProductKey, string> = {
  egg: "Fresh Egg",
  water: "Water Can",
  milk: "Milk",
  curd: "Curd",
};

const PRODUCT_META: Record<
  ProductKey,
  { unit: string; unitSingular: string; subtitle: string; rateLabel: string }
> = {
  egg: {
    unit: "eggs",
    unitSingular: "egg",
    subtitle: "Farm-fresh white & country eggs, hand-checked before dispatch",
    rateLabel: "₹7 per egg",
  },
  water: {
    unit: "cans",
    unitSingular: "can",
    subtitle: "20-litre sealed drinking water can",
    rateLabel: "₹30 per can · ₹150 refundable bottle deposit",
  },
  milk: {
    unit: "units",
    unitSingular: "unit",
    subtitle: "Morning dairy pouch — price and pack size confirmed on request",
    rateLabel: "Price confirmed before payment",
  },
  curd: {
    unit: "units",
    unitSingular: "unit",
    subtitle: "Fresh thick set curd — price and pack size confirmed on request",
    rateLabel: "Price confirmed before payment",
  },
};

const STATUS: Record<OrderStatus, string> = {
  placed: "Order placed",
  accepted: "Order accepted",
  preparing: "Preparing your order",
  out_for_delivery: "Out for delivery",
  delivered: "Order delivered",
  rejected: "Order declined",
  cancelled: "Order cancelled",
};

const STATUS_STEPS: OrderStatus[] = [
  "placed",
  "accepted",
  "preparing",
  "out_for_delivery",
  "delivered",
];

const ADDRESS_TYPES: { id: AddressType; label: string; icon: typeof House }[] = [
  { id: "Home", label: "Home", icon: House },
  { id: "Work", label: "Work", icon: Briefcase },
  { id: "Hostel / PG", label: "Hostel / PG", icon: Building2 },
  { id: "Other", label: "Other", icon: MapPin },
];

const EMPTY: AppData = {
  profile: { name: "", phone: "", verified: false },
  addresses: [],
  activeAddressId: null,
  quantities: { egg: 0, water: 0, milk: 0, curd: 0 },
  noEmptyBottles: false,
  orders: [],
  walletPaise: 0,
  walletNotes: [],
  complaints: [],
};

type ApiErrorBody = { ok?: boolean; error?: string };

async function customerApi<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: body === undefined ? { Accept: "application/json" } : {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({})) as T & ApiErrorBody;
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || "The request could not be completed. Please try again.");
  }
  return payload;
}

type RazorpayCheckoutResponse = {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
};
type RazorpayCheckoutOptions = {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill: { name: string; contact: string };
  theme: { color: string };
  handler: (response: RazorpayCheckoutResponse) => void;
  modal: { ondismiss: () => void };
};
type RazorpayCheckoutInstance = {
  open: () => void;
  on: (event: string, callback: (response: { error?: { description?: string } }) => void) => void;
};
type RazorpayCheckoutConstructor = new (options: RazorpayCheckoutOptions) => RazorpayCheckoutInstance;

async function openRazorpayCheckout(options: RazorpayCheckoutOptions): Promise<RazorpayCheckoutResponse> {
  const scriptUrl = "https://checkout.razorpay.com/v1/checkout.js";
  const win = window as Window & { Razorpay?: RazorpayCheckoutConstructor };
  if (!win.Razorpay) {
    await new Promise<void>((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>(`script[src="${scriptUrl}"]`);
      if (existing) {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error("Razorpay Checkout could not be loaded.")), { once: true });
        if (win.Razorpay) resolve();
        return;
      }
      const script = document.createElement("script");
      script.src = scriptUrl;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Razorpay Checkout could not be loaded. Check your connection and retry."));
      document.body.appendChild(script);
    });
  }
  if (!win.Razorpay) throw new Error("Razorpay Checkout is unavailable. Please retry.");
  return new Promise<RazorpayCheckoutResponse>((resolve, reject) => {
    const checkout = new win.Razorpay!({
      ...options,
      handler: resolve,
      modal: { ondismiss: () => reject(new Error("Payment window closed before payment was confirmed.")) },
    });
    checkout.on("payment.failed", (response) => {
      reject(new Error(response.error?.description || "Razorpay could not complete the payment."));
    });
    checkout.open();
  });
}

function mapServerAddress(row: Record<string, unknown>, recipient: string): Address {
  const label = String(row.label ?? "Home");
  return {
    id: String(row.id ?? ""),
    label,
    type: inferAddressType(label),
    recipient,
    line1: String(row.door ?? ""),
    line2: String(row.street ?? ""),
    area: String(row.area ?? ""),
    city: String(row.city ?? ""),
    pincode: String(row.pincode ?? ""),
    landmark: String(row.landmark ?? ""),
  };
}

function mapServerOrder(row: Record<string, unknown>, recipient: string): CustomerOrder {
  const quantity = Number(row.eggQuantity ?? row.quantity ?? 0);
  const water = Number(row.waterCanQuantity ?? 0);
  const milk = Number(row.milkQuantity ?? 0);
  const curd = Number(row.curdQuantity ?? 0);
  const addressText = String(row.deliveryAddress ?? "");
  const addressParts = addressText.split(",").map((part) => part.trim()).filter(Boolean);
  const pincode = /^\d{6}$/.test(addressParts.at(-1) ?? "") ? addressParts.pop()! : "";
  const city = addressParts.length ? addressParts.pop()! : "";
  const createdAtValue = row.createdAt;
  const createdAt = typeof createdAtValue === "number"
    ? new Date(createdAtValue).toISOString()
    : new Date(String(createdAtValue ?? Date.now())).toISOString();
  const lines: OrderLine[] = [];
  if (quantity > 0) lines.push({ product: "egg", name: PRODUCT_NAMES.egg, quantity });
  if (water > 0) lines.push({ product: "water", name: PRODUCT_NAMES.water, quantity: water });
  if (milk > 0) lines.push({ product: "milk", name: PRODUCT_NAMES.milk, quantity: milk });
  if (curd > 0) lines.push({ product: "curd", name: PRODUCT_NAMES.curd, quantity: curd });
  const rawStatus = String(row.status ?? "placed");
  const status = (["placed", "accepted", "preparing", "out_for_delivery", "delivered", "rejected", "cancelled"].includes(rawStatus)
    ? rawStatus
    : "placed") as OrderStatus;
  return {
    id: String(row.id ?? ""),
    createdAt,
    status,
    lines,
    totalPaise: Number(row.totalPaise ?? 0),
    deliveryOtp: String(row.deliveryOtp ?? ""),
    address: {
      id: "order-address-" + String(row.id ?? ""),
      label: String(row.addressLabel ?? "Delivery"),
      recipient,
      line1: addressParts.join(", "),
      line2: "",
      area: "",
      city,
      pincode,
      landmark: "",
    },
    awaitingQuote: (milk > 0 && Number(row.milkUnitPricePaise ?? 0) === 0) ||
      (curd > 0 && Number(row.curdUnitPricePaise ?? 0) === 0),
    partnerName: String(row.partnerName ?? ""),
    partnerPhone: String(row.partnerPhone ?? ""),
    refundPaise: row.refundApplied ? Number(row.totalPaise ?? 0) : 0,
    paymentStatus: String(row.paymentStatus ?? "pending"),
  };
}

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: paise % 100 === 0 ? 0 : 2,
  }).format(paise / 100);

const newId = (prefix: string) =>
  prefix + "-" + Date.now().toString().slice(-7);

const dateLabel = (value: string) =>
  new Date(value).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function inferAddressType(label: string, explicit?: AddressType): AddressType {
  if (explicit) return explicit;
  const trimmed = label.trim().toLowerCase();
  if (trimmed === "home") return "Home";
  if (trimmed === "work" || trimmed === "office") return "Work";
  if (trimmed === "hostel / pg" || trimmed === "hostel" || trimmed === "pg")
    return "Hostel / PG";
  return "Other";
}

function BrandMark({ small = false }: { small?: boolean }) {
  const [failed, setFailed] = useState(false);
  const frameClass = small
    ? "grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-brand-dark text-white"
    : "grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-2xl bg-brand-dark text-white";
  return (
    <div className={frameClass}>
      {failed ? (
        <span className="font-display text-lg font-semibold">S</span>
      ) : (
        <img
          src="/spencers-mark.jpg"
          alt="Spencer's Enterprises"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className={small ? "h-10 w-10 object-cover" : "h-14 w-14 object-cover"}
        />
      )}
    </div>
  );
}

function QuantityControl({
  value,
  onChange,
  unit,
  unitSingular,
  productName,
  minimum = 0,
}: {
  value: number;
  onChange: (n: number) => void;
  unit: string;
  unitSingular: string;
  productName: string;
  minimum?: number;
}) {
  return (
    <div className="inline-flex items-center rounded-xl border border-customer-line bg-customer/70 p-1">
      <button
        type="button"
        aria-label={`Decrease ${productName} quantity`}
        onClick={() => onChange(minimum > 0 && value <= minimum ? 0 : Math.max(0, value - 1))}
        disabled={value === 0}
        className="press grid h-10 w-10 place-items-center rounded-lg bg-white text-brand-dark transition hover:bg-brand-pale disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Minus size={15} />
      </button>
      <div className="min-w-16 px-2 text-center">
        <div className="text-base font-semibold tabular-nums leading-tight text-customer-ink">
          {value}
        </div>
        <div className="text-[11px] leading-tight text-customer-muted">
          {value === 1 ? unitSingular : unit}
        </div>
      </div>
      <button
        type="button"
        aria-label={`Increase ${productName} quantity`}
        onClick={() => onChange(minimum > 0 && value === 0 ? minimum : value + 1)}
        className="press grid h-10 w-10 place-items-center rounded-lg bg-brand-dark text-white transition hover:bg-brand"
      >
        <Plus size={15} />
      </button>
    </div>
  );
}

function ProductIcon({ product }: { product: ProductKey }) {
  const [waterImgError, setWaterImgError] = useState(false);
  const shared = "h-7 w-7";
  if (product === "egg") {
    return <Egg className={shared + " text-amber-700"} strokeWidth={1.6} />;
  }
  if (product === "water") {
    if (waterImgError) {
      return (
        <RefreshCw className={shared + " text-brand"} strokeWidth={1.6} />
      );
    }
    return (
      <img
        src="/water-can.jpg"
        alt="20-litre water can"
        referrerPolicy="no-referrer"
        onError={() => setWaterImgError(true)}
        className="h-12 w-12 rounded-xl object-contain"
      />
    );
  }
  if (product === "milk") {
    return <Milk className={shared + " text-sky-700"} strokeWidth={1.6} />;
  }
  return <Soup className={shared + " text-rose-700"} strokeWidth={1.6} />;
}

function ProductCard({
  product,
  quantity,
  setQuantity,
  noEmptyBottles,
  setNoEmptyBottles,
}: {
  product: ProductKey;
  quantity: number;
  setQuantity: (n: number) => void;
  noEmptyBottles: boolean;
  setNoEmptyBottles: (v: boolean) => void;
}) {
  const meta = PRODUCT_META[product];
  const isUnpriced = product === "milk" || product === "curd";
  const total =
    product === "egg"
      ? PRICE.egg * quantity
      : product === "water"
        ? PRICE.water * quantity + (noEmptyBottles ? PRICE.bottle * quantity : 0)
        : 0;

  return (
    <article
      className={
        "rounded-2xl border bg-white p-5 transition-colors " +
        (quantity > 0
          ? "border-brand/45 shadow-card"
          : "border-customer-line hover:border-brand/25")
      }
    >
      <div className="flex items-start gap-4">
        <div className="grid h-16 w-16 shrink-0 place-items-center rounded-2xl border border-customer-line/70 bg-brand-pale/70">
          <ProductIcon product={product} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-customer-ink">
                {PRODUCT_NAMES[product]}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-customer-muted">
                {meta.subtitle}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-base font-semibold tabular-nums text-brand-dark">
                {isUnpriced
                  ? quantity > 0
                    ? "Quote"
                    : "—"
                  : quantity > 0
                    ? money(total)
                    : "—"}
              </p>
              <p className="mt-0.5 text-[11px] text-customer-muted">
                Line total
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs font-semibold text-brand">{meta.rateLabel}</p>
            <QuantityControl
              value={quantity}
              onChange={setQuantity}
              unit={meta.unit}
              unitSingular={meta.unitSingular}
              productName={PRODUCT_NAMES[product]}
              minimum={product === "egg" ? MIN_EGG_QUANTITY : 0}
            />
          </div>
        </div>
      </div>

      {product === "egg" ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-customer-line pt-4">
          <span className="mr-1 text-xs font-medium text-customer-muted">
            Minimum order: 10 eggs
          </span>
          {[10, 12, 30, 60, 120].map((n) => (
            <button
              type="button"
              key={n}
              onClick={() => setQuantity(n)}
              className={
                "press min-h-9 rounded-lg border px-3 py-1.5 text-xs font-semibold tabular-nums transition-colors " +
                (quantity === n
                  ? "border-brand bg-brand text-white"
                  : "border-customer-line bg-white text-customer-ink hover:border-brand/40 hover:bg-brand-pale/50")
              }
            >
              {n}
            </button>
          ))}
          {quantity > 0 ? (
            <button
              type="button"
              onClick={() => setQuantity(0)}
              className="ml-auto min-h-9 px-2 text-xs font-medium text-customer-muted hover:text-customer-ink"
            >
              Clear
            </button>
          ) : null}
        </div>
      ) : null}

      {product === "water" ? (
        <div className="mt-4 border-t border-customer-line pt-4">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-customer-line/80 bg-customer/60 px-3.5 py-2.5 text-sm text-brand-dark transition hover:bg-brand-pale/60">
            <input
              type="checkbox"
              checked={noEmptyBottles}
              onChange={(e) => setNoEmptyBottles(e.target.checked)}
              className="h-4 w-4 shrink-0 accent-sky-700"
            />
            <RefreshCw size={16} className="shrink-0 text-brand" />
            <span className="flex-1 text-xs font-medium sm:text-sm">
              I don't have empty bottles to return (+₹150 refundable deposit /
              can)
            </span>
          </label>
          {quantity > 0 ? (
            <div className="mt-3 space-y-2 pt-1 text-sm">
              <PriceRow
                label="Water refill"
                detail={`${money(PRICE.water)} × ${quantity} ${quantity === 1 ? "can" : "cans"}`}
                value={PRICE.water * quantity}
              />
              <PriceRow
                label="Bottle deposit"
                detail={`${money(PRICE.bottle)} × ${noEmptyBottles ? quantity : 0} ${noEmptyBottles && quantity === 1 ? "bottle" : "bottles"}`}
                value={PRICE.bottle * (noEmptyBottles ? quantity : 0)}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function PriceRow({
  label,
  detail,
  value,
}: {
  label: string;
  detail: string;
  value: number;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="font-medium text-customer-ink">{label}</p>
        <p className="text-xs text-customer-muted">{detail}</p>
      </div>
      <strong className="shrink-0 tabular-nums text-brand-dark">
        {money(value)}
      </strong>
    </div>
  );
}

function BottomNav({
  active,
  onChange,
  activeOrderCount,
}: {
  active: Tab;
  onChange: (tab: Tab) => void;
  activeOrderCount: number;
}) {
  const items: { id: Tab; label: string; icon: typeof House }[] = [
    { id: "home", label: "Order", icon: House },
    { id: "activity", label: "Status", icon: ClipboardList },
    { id: "wallet", label: "Wallet", icon: Wallet },
    { id: "profile", label: "Profile", icon: UserRound },
  ];
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-30 border-t border-customer-line bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
      aria-label="Customer navigation"
    >
      <div className="mx-auto grid h-16 max-w-xl grid-cols-4 px-2">
        {items.map(({ id, label, icon: Icon }) => {
          const isActive = active === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onChange(id)}
              className={
                "relative flex min-h-12 flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-medium transition-colors " +
                (isActive
                  ? "text-brand"
                  : "text-customer-muted hover:text-customer-ink")
              }
            >
              <span className="relative">
                <Icon size={21} strokeWidth={isActive ? 2.2 : 1.75} />
                {id === "activity" && activeOrderCount > 0 ? (
                  <span className="absolute -right-2.5 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] font-bold tabular-nums text-white">
                    {activeOrderCount}
                  </span>
                ) : null}
              </span>
              <span className={isActive ? "font-semibold" : ""}>{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  maxLength,
  error,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  maxLength?: number;
  error?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-semibold text-customer-ink">
        {label}
      </span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        type={type}
        maxLength={maxLength}
        placeholder={placeholder}
        className={
          "min-h-11 w-full rounded-xl border bg-white px-3.5 text-sm text-customer-ink outline-none transition placeholder:text-customer-muted/70 " +
          (error
            ? "border-red-400 focus:border-red-600 focus:ring-2 focus:ring-red-200"
            : "border-customer-line focus:border-brand focus:ring-2 focus:ring-brand/15")
        }
      />
      {error ? (
        <span className="mt-1 block text-xs text-red-700">{error}</span>
      ) : null}
    </label>
  );
}

export function SpencersCustomerApp() {
  const [data, setData] = useState<AppData>(EMPTY);
  const [hydrated, setHydrated] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [orderBusy, setOrderBusy] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"cash_on_delivery" | "razorpay">("cash_on_delivery");
  const [resendIn, setResendIn] = useState(0);
  const [tab, setTab] = useState<Tab>("home");
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("all");
  const [phoneInput, setPhoneInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [otpInput, setOtpInput] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [notice, setNotice] = useState("");
  const [copiedOtpOrderId, setCopiedOtpOrderId] = useState<string | null>(null);
  const [addressPickerOpen, setAddressPickerOpen] = useState(false);

  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [addressForm, setAddressForm] = useState<Omit<Address, "id">>({
    type: "Home",
    label: "Home",
    recipient: "",
    line1: "",
    line2: "",
    area: "",
    city: "Chennai",
    pincode: "",
    landmark: "",
  });
  const [addressEditorOpen, setAddressEditorOpen] = useState(false);
  const [complaintText, setComplaintText] = useState("");

  const refreshCustomerData = useCallback(async (customer: { name: string; phone: string }) => {
    const [orderResult, addressResult, walletResult] = await Promise.all([
      customerApi<{ orders: Record<string, unknown>[] }>("/api/native/orders"),
      customerApi<{ addresses: Record<string, unknown>[] }>("/api/native/addresses"),
      customerApi<{ balancePaise: number; transactions: Record<string, unknown>[] }>("/api/native/wallet"),
    ]);
    const phoneDigits = customer.phone.replace(/\D/g, "").slice(-10);
    const addresses = addressResult.addresses.map((item) => mapServerAddress(item, customer.name));
    const defaultAddress = addressResult.addresses.find((item) => item.is_default === true);
    const activeAddressId = defaultAddress
      ? String(defaultAddress.id ?? "")
      : addresses[0]?.id ?? null;
    const orders = orderResult.orders.map((item) => mapServerOrder(item, customer.name));
    const walletNotes = walletResult.transactions.map((item) => {
      const date = new Date(Number(item.createdAt ?? Date.now())).toLocaleDateString("en-IN");
      return `${String(item.description ?? "Wallet transaction")} · ${money(Number(item.amountPaise ?? 0))} · ${date}`;
    });
    setData((current) => ({
      ...current,
      profile: { name: customer.name, phone: phoneDigits, verified: true },
      addresses,
      activeAddressId,
      orders,
      walletPaise: Number(walletResult.balancePaise ?? 0),
      walletNotes,
    }));
    setNameInput(customer.name);
    setPhoneInput(phoneDigits);
  }, []);

  const persistAddresses = async (addresses: Address[], defaultId: string | null) => {
    await customerApi<{ saved: number }>("/api/native/addresses", {
      addresses: addresses.map((address) => ({
        id: address.id,
        label: address.label,
        door: address.line1,
        street: address.line2,
        area: address.area,
        landmark: address.landmark,
        city: address.city,
        pincode: address.pincode,
        isDefault: address.id === defaultId,
      })),
    });
  };

  const selectActiveAddress = async (addressId: string) => {
    try {
      await persistAddresses(data.addresses, addressId);
      setData((current) => ({ ...current, activeAddressId: addressId }));
      setAddressPickerOpen(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not update your delivery address.");
    }
  };

  const removeAddress = async (addressId: string) => {
    const remaining = data.addresses.filter((address) => address.id !== addressId);
    const nextDefaultId = data.activeAddressId === addressId ? (remaining[0]?.id ?? null) : data.activeAddressId;
    try {
      await persistAddresses(remaining, nextDefaultId);
      setData((current) => ({ ...current, addresses: remaining, activeAddressId: nextDefaultId }));
      setNotice("Delivery address removed.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not remove this address.");
    }
  };

  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      try {
        const session = await customerApi<{
          authenticated: boolean;
          customer?: { name: string; phone: string };
        }>("/api/customer-auth/session");
        if (active && session.authenticated && session.customer) {
          await refreshCustomerData(session.customer);
        }
      } catch {
        if (active) setData(EMPTY);
      } finally {
        if (active) setHydrated(true);
      }
    };
    void bootstrap();
    return () => { active = false; };
  }, [refreshCustomerData]);

  useEffect(() => {
    if (!hydrated || data.quantities.egg === 0 || data.quantities.egg >= MIN_EGG_QUANTITY) return;
    setData((current) => ({
      ...current,
      quantities: { ...current.quantities, egg: MIN_EGG_QUANTITY },
    }));
  }, [data.quantities.egg, hydrated]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(
      () => setResendIn((value) => Math.max(0, value - 1)),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  const activeAddress =
    data.addresses.find((a) => a.id === data.activeAddressId) ??
    data.addresses[0] ??
    null;

  const waterDeposit = data.noEmptyBottles
    ? data.quantities.water * PRICE.bottle
    : 0;
  const knownTotal =
    data.quantities.egg * PRICE.egg +
    data.quantities.water * PRICE.water +
    waterDeposit;
  const selectedCount = Object.values(data.quantities).reduce(
    (sum, n) => sum + n,
    0,
  );
  const activeOrders = useMemo(
    () =>
      data.orders.filter(
        (o) => !["delivered", "cancelled", "rejected"].includes(o.status),
      ),
    [data.orders],
  );
  const latestOrder = activeOrders[0] ?? data.orders[0] ?? null;
  const refundTotal = useMemo(() => data.walletPaise, [data.walletPaise]);

  const filteredOrders = useMemo(() => {
    if (orderFilter === "active") {
      return data.orders.filter(
        (o) => !["delivered", "cancelled", "rejected"].includes(o.status),
      );
    }
    if (orderFilter === "completed") {
      return data.orders.filter((o) =>
        ["delivered", "cancelled", "rejected"].includes(o.status),
      );
    }
    return data.orders;
  }, [data.orders, orderFilter]);

  const setQuantity = (product: ProductKey, quantity: number) => {
    setData((current) => ({
      ...current,
      quantities: {
        ...current.quantities,
        [product]: product === "egg"
          ? (Math.max(0, Math.min(999, Math.floor(quantity))) === 0 ? 0 : Math.max(MIN_EGG_QUANTITY, Math.min(999, Math.floor(quantity))))
          : Math.max(0, Math.min(999, Math.floor(quantity))),
      },
    }));
  };

  const sendOtp = async () => {
    const digits = phoneInput.replace(/\D/g, "").slice(-10);
    if (!/^[6-9]\d{9}$/.test(digits)) {
      setLoginError("Enter a valid 10-digit Indian mobile number.");
      return;
    }
    if (nameInput.trim().length < 2) {
      setLoginError("Enter your name to continue.");
      return;
    }
    setPhoneInput(digits);
    setLoginError("");
    setAuthBusy(true);
    try {
      const result = await customerApi<{ resendAfterSeconds?: number }>("/api/customer-auth/request-otp", {
        action: "request-otp",
        phone: digits,
      });
      setOtpInput("");
      setOtpSent(true);
      setResendIn(Number(result.resendAfterSeconds ?? 60));
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Could not send the OTP. Please try again.");
    } finally {
      setAuthBusy(false);
    }
  };

  const verifyOtp = async () => {
    const code = otpInput.trim();
    if (!/^\d{6}$/.test(code)) {
      setLoginError("Enter the 6-digit OTP sent to your mobile.");
      return;
    }
    if (nameInput.trim().length < 2) {
      setLoginError("Enter your name to continue.");
      return;
    }
    setLoginError("");
    setAuthBusy(true);
    try {
      const result = await customerApi<{ customer: { id: string; name: string; phone: string } }>("/api/customer-auth/verify-otp", {
        action: "verify-otp",
        phone: phoneInput,
        code,
        name: nameInput.trim(),
      });
      await refreshCustomerData(result.customer);
      setOtpSent(false);
      setOtpInput("");
      setTab("home");
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Verification failed. Please try again.");
    } finally {
      setAuthBusy(false);
    }
  };

  const logout = async () => {
    try {
      await customerApi<{ ok: boolean }>("/api/customer-auth/logout", {});
    } catch {
      // Clear the local view even when the server session has already expired.
    }
    setData(EMPTY);
    setOtpSent(false);
    setOtpInput("");
    setResendIn(0);
    setLoginError("");
    setTab("home");
  };

  const openNewAddressForm = () => {
    setEditingAddressId(null);
    setAddressForm({
      type: "Home",
      label: "Home",
      recipient: data.profile.name,
      line1: "",
      line2: "",
      area: "",
      city: "Chennai",
      pincode: "",
      landmark: "",
    });
    setAddressEditorOpen(true);
  };

  const openEditAddressForm = (address: Address) => {
    const addrType = inferAddressType(address.label, address.type);
    setEditingAddressId(address.id);
    setAddressForm({
      type: addrType,
      label: address.label,
      recipient: address.recipient,
      line1: address.line1,
      line2: address.line2,
      area: address.area,
      city: address.city,
      pincode: address.pincode,
      landmark: address.landmark,
    });
    setAddressEditorOpen(true);
  };

  const saveAddress = async () => {
    if (!editingAddressId && data.addresses.length >= 4) {
      setNotice("You can save up to 4 addresses.");
      return;
    }
    if (
      !addressForm.label.trim() ||
      !addressForm.recipient.trim() ||
      !addressForm.line1.trim() ||
      !addressForm.line2.trim() ||
      !addressForm.area.trim() ||
      !addressForm.city.trim() ||
      !/^[0-9]{6}$/.test(addressForm.pincode)
    ) {
      setNotice("Enter the address label, recipient, door/building, street, area, city and a valid 6-digit pincode.");
      return;
    }
    const cleanAddress: Address = {
      ...addressForm,
      type: addressForm.type ?? inferAddressType(addressForm.label),
      label: addressForm.label.trim(),
      recipient: addressForm.recipient.trim(),
      line1: addressForm.line1.trim(),
      line2: addressForm.line2.trim(),
      area: addressForm.area.trim(),
      city: addressForm.city.trim(),
      landmark: addressForm.landmark.trim(),
      id: editingAddressId ?? newId("ADDR"),
    };
    const exists = data.addresses.some((address) => address.id === cleanAddress.id);
    const nextAddresses = exists
      ? data.addresses.map((address) => address.id === cleanAddress.id ? cleanAddress : address)
      : [...data.addresses, cleanAddress];
    try {
      await customerApi<{ saved: number }>("/api/native/addresses", {
        addresses: nextAddresses.map((address) => ({
          id: address.id,
          label: address.label,
          door: address.line1,
          street: address.line2,
          area: address.area,
          landmark: address.landmark,
          city: address.city,
          pincode: address.pincode,
          isDefault: address.id === cleanAddress.id,
        })),
      });
      setData((current) => ({
        ...current,
        addresses: nextAddresses,
        activeAddressId: cleanAddress.id,
      }));
      setEditingAddressId(null);
      setAddressEditorOpen(false);
      setAddressPickerOpen(false);
      setNotice(editingAddressId ? "Delivery address updated." : "Delivery address saved.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not save this address. Please try again.");
    }
  };

  const placeOrder = async () => {
    if (data.quantities.egg > 0 && data.quantities.egg < MIN_EGG_QUANTITY) {
      setNotice("A minimum of 10 eggs is required when ordering eggs.");
      return;
    }
    if (!activeAddress) {
      setTab("profile");
      openNewAddressForm();
      setNotice("Add a delivery address before placing an order.");
      return;
    }
    if (selectedCount === 0) {
      setNotice("Choose a quantity for at least one product.");
      return;
    }
    if (data.quantities.milk > 0 || data.quantities.curd > 0) {
      setNotice("Milk and curd are not available for ordering yet.");
      return;
    }
    setOrderBusy(true);
    try {
      const result = await customerApi<{
        order: Record<string, unknown>;
        razorpay?: { keyId: string; orderId: string; amount: number; currency: string };
      }>("/api/native/orders", {
        eggQuantity: data.quantities.egg,
        waterCanQuantity: data.quantities.water,
        milkQuantity: data.quantities.milk,
        curdQuantity: data.quantities.curd,
        emptyBottlesToReturn: !data.noEmptyBottles,
        floorCount: 0,
        paymentMethod,
        address: {
          label: activeAddress.label,
          door: activeAddress.line1,
          street: activeAddress.line2,
          area: activeAddress.area,
          landmark: activeAddress.landmark,
          city: activeAddress.city,
          pincode: activeAddress.pincode,
        },
      });

      if (paymentMethod === "razorpay") {
        if (!result.razorpay?.keyId || !result.razorpay.orderId || !result.razorpay.amount) {
          throw new Error("Razorpay order details were not returned. Please contact support before retrying.");
        }
        const callback = await openRazorpayCheckout({
          key: result.razorpay.keyId,
          amount: result.razorpay.amount,
          currency: result.razorpay.currency,
          name: "Spencer's Enterprises",
          description: "Customer order payment",
          order_id: result.razorpay.orderId,
          prefill: { name: data.profile.name, contact: data.profile.phone },
          theme: { color: "#082B49" },
          handler: () => undefined,
          modal: { ondismiss: () => undefined },
        });
        const verification = await customerApi<{ paymentStatus: string }>("/api/native/payments/verify", {
          orderId: String(result.order.id ?? ""),
          razorpay_payment_id: callback.razorpay_payment_id,
          razorpay_order_id: callback.razorpay_order_id,
          razorpay_signature: callback.razorpay_signature,
        });
        if (verification.paymentStatus !== "paid") {
          throw new Error("Payment is awaiting provider confirmation. Do not pay again; refresh your order status shortly.");
        }
        setNotice("Payment received successfully. Your order is confirmed.");
      } else {
        setNotice("Cash-on-delivery order placed successfully.");
      }

      const placed = mapServerOrder({
        ...result.order,
        paymentStatus: paymentMethod === "razorpay" ? "paid" : "pending",
      }, data.profile.name);
      setData((current) => ({
        ...current,
        orders: [placed, ...current.orders.filter((order) => order.id !== placed.id)],
        quantities: { egg: 0, water: 0, milk: 0, curd: 0 },
        noEmptyBottles: false,
      }));
      setPaymentMethod("cash_on_delivery");
      setOrderFilter("all");
      setTab("activity");
      try { await refreshCustomerData({ name: data.profile.name, phone: data.profile.phone }); } catch { /* order was accepted; refresh on next visit */ }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not complete checkout. Please try again.";
      setNotice(message);
      try { await refreshCustomerData({ name: data.profile.name, phone: data.profile.phone }); } catch { /* keep current customer state */ }
    } finally {
      setOrderBusy(false);
    }
  };

  const submitComplaint = async () => {
    const note = complaintText.trim();
    if (note.length < 8) {
      setNotice("Please describe the issue in a little more detail.");
      return;
    }
    try {
      const result = await customerApi<{ ticketId: string }>("/api/native/complaints", { message: note });
      const item: Complaint = { id: result.ticketId, message: note, createdAt: new Date().toISOString() };
      setData((current) => ({ ...current, complaints: [item, ...current.complaints] }));
      setComplaintText("");
      setNotice("Your support request has been sent. Reference: " + result.ticketId);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not submit your support request.");
    }
  };

  const copyDeliveryOtp = (orderId: string, otp: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(otp).catch(() => undefined);
    }
    setCopiedOtpOrderId(orderId);
    window.setTimeout(() => {
      setCopiedOtpOrderId((current) => (current === orderId ? null : current));
    }, 1800);
  };

  if (!hydrated) {
    return (
      <div className="grid min-h-screen place-items-center bg-customer">
        <div className="text-sm font-medium text-brand-dark">
          Spencer's Enterprises
        </div>
      </div>
    );
  }

  if (!data.profile.verified) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-customer px-4 py-10">
        <section className="w-full max-w-md rounded-3xl border border-customer-line bg-white p-6 shadow-card sm:p-8">
          <div className="mb-6 flex items-center gap-3.5">
            <BrandMark />
            <div>
              <p className="text-xs font-bold tracking-[0.14em] text-brand">
                SPENCERS
              </p>
              <h1 className="font-display text-xl font-semibold text-customer-ink">
                Enterprises
              </h1>
              <p className="text-xs text-customer-muted">
                Deliver your Home Needs
              </p>
            </div>
          </div>

          <div className="mb-6 rounded-2xl bg-brand-dark p-5 text-white">
            <p className="text-xs font-medium text-sky-200">
              Secure Customer Sign-In
            </p>
            <h2 className="mt-2 font-display text-2xl font-semibold">
              Welcome home.
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-sky-100">
              Sign in with your mobile number. We will send a one-time verification code by SMS.
            </p>
          </div>

          {!otpSent ? (
            <div className="space-y-4">
              <Field label="Your name" value={nameInput} onChange={setNameInput} placeholder="Enter your name" />
              <Field
                label="Mobile number"
                value={phoneInput}
                onChange={(value) => setPhoneInput(value.replace(/\D/g, "").slice(0, 10))}
                type="tel"
                maxLength={10}
                placeholder="10-digit mobile number"
              />
              <button
                type="button"
                disabled={authBusy || phoneInput.replace(/\D/g, "").length !== 10 || nameInput.trim().length < 2}
                onClick={sendOtp}
                className="press flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold text-white transition hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-45"
              >
                {authBusy ? "Sending verification code..." : "Send verification code"}
                <ArrowRight size={16} />
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm leading-relaxed text-customer-muted">
                Enter the 6-digit code sent to <strong className="text-customer-ink">+91 {phoneInput}</strong>.
              </p>
              <Field
                label="One-time password"
                value={otpInput}
                onChange={(value) => setOtpInput(value.replace(/\D/g, "").slice(0, 6))}
                type="text"
                maxLength={6}
                placeholder="6-digit code"
              />
              <button
                type="button"
                disabled={authBusy || otpInput.length !== 6}
                onClick={verifyOtp}
                className="press flex min-h-12 w-full items-center justify-center rounded-xl bg-brand px-4 text-sm font-semibold text-white transition hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-45"
              >
                {authBusy ? "Verifying..." : "Verify & continue"}
              </button>
              <div className="flex items-center justify-between gap-3 text-sm">
                <button
                  type="button"
                  onClick={() => { setOtpSent(false); setOtpInput(""); setResendIn(0); }}
                  className="min-h-11 py-2 font-medium text-brand hover:underline"
                >
                  Change mobile number
                </button>
                <button
                  type="button"
                  disabled={authBusy || resendIn > 0}
                  onClick={sendOtp}
                  className="min-h-11 py-2 font-medium text-brand hover:underline disabled:text-customer-muted disabled:no-underline"
                >
                  {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
                </button>
              </div>
            </div>
          )}

          {loginError ? (
            <p
              role="alert"
              className="mt-4 rounded-xl bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700"
            >
              {loginError}
            </p>
          ) : null}

          <div className="mt-6 flex items-center justify-center gap-2 border-t border-customer-line pt-4 text-xs text-customer-muted">
            <ShieldCheck size={14} className="shrink-0 text-brand" />
            <span>Your mobile number is protected by secure verification.</span>
          </div>
        </section>
      </main>
    );
  }

  if (data.addresses.length === 0) {
    return (
      <main className="min-h-screen bg-customer px-4 py-8">
        <div className="mx-auto max-w-lg">
          <div className="flex items-center gap-3">
            <BrandMark />
            <div>
              <h1 className="font-display text-2xl font-semibold text-customer-ink">
                Add your delivery address
              </h1>
              <p className="mt-1 text-sm text-customer-muted">
                Save your first address to start ordering.
              </p>
            </div>
          </div>
          <AddressForm
            form={addressForm}
            setForm={setAddressForm}
            onSave={saveAddress}
            isEditing={false}
          />
          {notice ? (
            <p className="mt-3 text-sm font-medium text-brand-dark">{notice}</p>
          ) : null}
        </div>
      </main>
    );
  }

  if (!activeAddress) return null;

  const navItems: { id: Tab; label: string }[] = [
    { id: "home", label: "Order" },
    { id: "activity", label: activeOrders.length > 0 ? `Status (${activeOrders.length})` : "Status" },
    { id: "wallet", label: "Wallet" },
    { id: "profile", label: "Profile" },
  ];

  return (
    <div className="min-h-screen bg-customer pb-24 text-customer-ink md:pb-12">
      {/* Slim Prototype Disclosure Bar */}
      <div className="border-b border-customer-line bg-brand-pale/70 px-4 py-1.5 text-center text-xs text-brand-dark">
        Live customer account · Secure SMS verification
      </div>

      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 border-b border-customer-line bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-8 px-4 sm:px-6">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => setTab("home")}
            className="flex shrink-0 items-center gap-2.5 text-left whitespace-nowrap"
          >
            <BrandMark small />
            <span className="font-display text-lg font-semibold tracking-tight text-customer-ink">
              Spencer's
            </span>
          </button>

          {/* Zone 2: Clean Desktop Text Nav Links */}
          <nav
            className="hidden items-center gap-7 md:flex"
            aria-label="Primary navigation"
          >
            {navItems.map(({ id, label }) => {
              const isActive = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={
                    "relative min-h-11 whitespace-nowrap shrink-0 px-1 text-sm font-medium transition-colors " +
                    (isActive
                      ? "font-semibold text-brand-dark"
                      : "text-customer-muted hover:text-customer-ink")
                  }
                >
                  {label}
                  {isActive ? (
                    <span className="absolute inset-x-0 -bottom-[11px] h-0.5 bg-brand" />
                  ) : null}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Primary Contextual Action */}
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setTab("home");
                setAddressPickerOpen((v) => !v);
              }}
              className="flex min-h-10 max-w-[180px] items-center gap-2 rounded-xl border border-customer-line bg-customer/60 px-3 text-xs font-medium text-customer-ink transition hover:border-brand/40 sm:max-w-[220px]"
            >
              <MapPin size={14} className="shrink-0 text-brand" />
              <span className="truncate whitespace-nowrap">
                {activeAddress ? `${activeAddress?.label ?? "Add delivery address"} · ${activeAddress.pincode}` : "Add delivery address"}
              </span>
              <ChevronDown size={14} className="shrink-0 text-customer-muted" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pt-6 sm:px-6">
        {notice ? (
          <div
            role="status"
            className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-brand/25 bg-brand-pale px-4 py-3 text-sm text-brand-dark"
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice("")}
              aria-label="Dismiss message"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg hover:bg-white/60"
            >
              <X size={16} />
            </button>
          </div>
        ) : null}

        {tab === "home" ? (
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
            {/* Left / Main Storefront Column */}
            <div className="space-y-6">
              {/* Hero Card */}
              <section className="overflow-hidden rounded-3xl bg-brand-dark p-6 text-white shadow-card sm:p-7">
                <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
                  <div className="max-w-md">
                    <p className="text-xs font-medium text-sky-200">
                      Spencer's Enterprises · Chennai Local Delivery
                    </p>
                    <h1 className="mt-2 font-display text-3xl font-semibold leading-tight text-white">
                      Deliver your Home Needs
                    </h1>
                    <p className="mt-2 text-sm leading-relaxed text-sky-100">
                      Fresh eggs and 20L drinking water cans, delivered to your doorstep.
                    </p>
                  </div>
                  <div className="hidden sm:block">
                    <BrandMark />
                  </div>
                </div>
              </section>

              {/* Active Delivery Address Selector */}
              <section className="rounded-2xl border border-customer-line bg-white p-4">
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setAddressPickerOpen((v) => !v)}
                    className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-pale text-brand">
                      <MapPin size={18} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-customer-muted">
                        Delivering to ·{" "}
                        <span className="font-semibold text-brand-dark">
                          {activeAddress?.label ?? "Add delivery address"}
                        </span>
                      </p>
                      <p className="truncate text-sm font-medium text-customer-ink">
                        {activeAddress?.line1 ?? "No address saved yet"}
                        {activeAddress?.line2 ? `, ${activeAddress.line2}` : ""},{" "}
                        {activeAddress ? `${activeAddress.area}, ${activeAddress.city} – ${activeAddress.pincode}` : "Add an address to continue"}
                      </p>
                    </div>
                    <ChevronDown
                      size={18}
                      className={
                        "shrink-0 text-customer-muted transition-transform " +
                        (addressPickerOpen ? "rotate-180" : "")
                      }
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTab("profile");
                      openNewAddressForm();
                    }}
                    className="min-h-10 shrink-0 rounded-xl border border-customer-line px-3 text-xs font-semibold text-brand-dark hover:bg-brand-pale/60"
                  >
                    Manage
                  </button>
                </div>

                {addressPickerOpen ? (
                  <div className="mt-3 space-y-2 border-t border-customer-line pt-3">
                    {data.addresses.map((addr) => {
                      const selected = addr.id === activeAddress?.id;
                      const addrType = inferAddressType(addr.label, addr.type);
                      const TypeIcon =
                        ADDRESS_TYPES.find((t) => t.id === addrType)?.icon ??
                        MapPin;
                      return (
                        <button
                          key={addr.id}
                          type="button"
                          onClick={() => { void selectActiveAddress(addr.id); }}
                          className={
                            "flex min-h-12 w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors " +
                            (selected
                              ? "border-brand bg-brand-pale/60"
                              : "border-customer-line bg-white hover:bg-customer")
                          }
                        >
                          <TypeIcon
                            size={16}
                            className={
                              selected ? "text-brand" : "text-customer-muted"
                            }
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-customer-ink">
                              {addr.label}
                              {addrType !== addr.label ? ` · ${addrType}` : ""}
                            </p>
                            <p className="truncate text-xs text-customer-muted">
                              {addr.recipient} · {addr.line1}, {addr.city} –{" "}
                              {addr.pincode}
                            </p>
                          </div>
                          {selected ? (
                            <Check size={16} className="shrink-0 text-brand" />
                          ) : null}
                        </button>
                      );
                    })}
                    {data.addresses.length < 4 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setAddressPickerOpen(false);
                          setTab("profile");
                          openNewAddressForm();
                        }}
                        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-brand/40 text-xs font-semibold text-brand hover:bg-brand-pale/40"
                      >
                        <Plus size={15} />
                        Add a new address
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </section>

              {/* Latest Active Order Shortcut */}
              {latestOrder &&
              !["delivered", "cancelled", "rejected"].includes(
                latestOrder.status,
              ) ? (
                <button
                  type="button"
                  onClick={() => setTab("activity")}
                  className="flex w-full items-center justify-between gap-4 rounded-2xl border border-brand/25 bg-brand-pale/70 p-4 text-left transition hover:bg-brand-pale"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-brand-dark">
                      Active order · {latestOrder.id}
                    </p>
                    <p className="mt-1 text-sm font-semibold text-customer-ink">
                      {STATUS[latestOrder.status]}
                      {latestOrder.status === "out_for_delivery"
                        ? ` · Delivery OTP ${latestOrder.deliveryOtp}`
                        : ""}
                    </p>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-brand-dark">
                    Track <ChevronRight size={16} />
                  </span>
                </button>
              ) : null}

              {/* Product Listings */}
              <section>
                <div className="mb-4 flex items-baseline justify-between gap-3">
                  <div>
                    <h2 className="font-display text-2xl font-semibold text-customer-ink">
                      Products Available
                    </h2>
                    <p className="mt-1 text-sm text-customer-muted">
                      Adjust quantities or pick a quick egg pack below
                    </p>
                  </div>
                  {selectedCount > 0 ? (
                    <span className="text-xs font-semibold tabular-nums text-brand-dark">
                      {selectedCount} {selectedCount === 1 ? "item" : "items"}{" "}
                      selected
                    </span>
                  ) : null}
                </div>

                <div className="space-y-3.5">
                  <ProductCard
                    product="egg"
                    quantity={data.quantities.egg}
                    setQuantity={(n) => setQuantity("egg", n)}
                    noEmptyBottles={data.noEmptyBottles}
                    setNoEmptyBottles={(v) =>
                      setData((s) => ({ ...s, noEmptyBottles: v }))
                    }
                  />
                  <ProductCard
                    product="water"
                    quantity={data.quantities.water}
                    setQuantity={(n) => setQuantity("water", n)}
                    noEmptyBottles={data.noEmptyBottles}
                    setNoEmptyBottles={(v) =>
                      setData((s) => ({ ...s, noEmptyBottles: v }))
                    }
                  />


                </div>
              </section>


            </div>

            {/* Right / Sticky Order Summary Column */}
            <aside className="lg:sticky lg:top-24">
              <section className="rounded-3xl border border-customer-line bg-white p-5 shadow-card sm:p-6">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="font-display text-xl font-semibold text-customer-ink">
                    Order summary
                  </h2>
                  {selectedCount > 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        setData((s) => ({
                          ...s,
                          quantities: { egg: 0, water: 0, milk: 0, curd: 0 },
                          noEmptyBottles: false,
                        }))
                      }
                      className="text-xs font-medium text-customer-muted hover:text-customer-ink"
                    >
                      Clear all
                    </button>
                  ) : null}
                </div>

                <div className="mt-4 space-y-3 text-sm">
                  {data.quantities.egg > 0 ? (
                    <PriceRow
                      label="Fresh Egg"
                      detail={`₹7 × ${data.quantities.egg} ${data.quantities.egg === 1 ? "egg" : "eggs"}`}
                      value={data.quantities.egg * PRICE.egg}
                    />
                  ) : null}
                  {data.quantities.water > 0 ? (
                    <PriceRow
                      label="Water Can"
                      detail={`₹30 × ${data.quantities.water} ${data.quantities.water === 1 ? "can" : "cans"}`}
                      value={data.quantities.water * PRICE.water}
                    />
                  ) : null}
                  {waterDeposit > 0 ? (
                    <PriceRow
                      label="Bottle deposit"
                      detail={`₹150 × ${data.quantities.water} ${data.quantities.water === 1 ? "bottle" : "bottles"}`}
                      value={waterDeposit}
                    />
                  ) : null}
                  {selectedCount === 0 ? (
                    <p className="rounded-xl bg-customer/70 px-3.5 py-4 text-center text-xs leading-relaxed text-customer-muted">
                      Choose eggs or water cans to see your itemized total here.
                    </p>
                  ) : null}
                  <div className="border-t border-customer-line pt-3.5">
                    <PriceRow
                      label="Total"
                      detail="Order total"
                      value={knownTotal}
                    />
                  </div>
                </div>

                <div className="mt-5 space-y-2.5" aria-label="Payment method">
                  <p className="text-sm font-semibold text-customer-ink">Payment method</p>
                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-customer-line bg-white p-3.5">
                    <input
                      type="radio"
                      name="payment-method"
                      value="cash_on_delivery"
                      checked={paymentMethod === "cash_on_delivery"}
                      onChange={() => setPaymentMethod("cash_on_delivery")}
                      className="mt-1 accent-[#082B49]"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-customer-ink">Cash on delivery</span>
                      <span className="block text-xs text-customer-muted">Pay the delivery partner when your order arrives.</span>
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-customer-line bg-white p-3.5">
                    <input
                      type="radio"
                      name="payment-method"
                      value="razorpay"
                      checked={paymentMethod === "razorpay"}
                      onChange={() => setPaymentMethod("razorpay")}
                      className="mt-1 accent-[#082B49]"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-customer-ink">Pay online with Razorpay</span>
                      <span className="block text-xs text-customer-muted">UPI, cards and other enabled payment methods.</span>
                    </span>
                  </label>
                </div>

                <button
                  type="button"
                  onClick={placeOrder}
                  disabled={selectedCount === 0 || orderBusy || (data.quantities.egg > 0 && data.quantities.egg < MIN_EGG_QUANTITY) || !activeAddress}
                  className="press mt-5 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold text-white transition hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {orderBusy ? "Processing…" : paymentMethod === "razorpay" ? "Pay securely" : "Place COD order"}
                  <ArrowRight size={17} />
                </button>



                <p className="mt-4 border-t border-customer-line pt-3 text-center text-xs leading-relaxed text-customer-muted">
                  Direct street delivery to{" "}
                  <strong className="font-medium text-customer-ink">
                    {activeAddress?.label ?? "Add delivery address"}
                  </strong>{" "}
                  — {paymentMethod === "razorpay" ? "secure online payment" : "cash on delivery"}.
                </p>
              </section>
            </aside>
          </div>
        ) : null}

        {tab === "activity" ? (
          <section className="mx-auto max-w-3xl space-y-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="font-display text-2xl font-semibold text-customer-ink">
                  Order Status
                </h2>
                <p className="mt-1 text-sm text-customer-muted">
                  Track your orders, delivery partner and delivery OTP.
                </p>
              </div>
              <div className="inline-flex rounded-xl border border-customer-line bg-white p-1">
                {(
                  [
                    { id: "all", label: `All (${data.orders.length})` },
                    { id: "active", label: `Active (${activeOrders.length})` },
                    {
                      id: "completed",
                      label: `Past (${data.orders.length - activeOrders.length})`,
                    },
                  ] as { id: OrderFilter; label: string }[]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setOrderFilter(item.id)}
                    className={
                      "min-h-9 rounded-lg px-3 text-xs font-semibold whitespace-nowrap transition-colors " +
                      (orderFilter === item.id
                        ? "bg-brand text-white"
                        : "text-customer-muted hover:text-customer-ink")
                    }
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredOrders.length === 0 ? (
              <EmptyState
                icon={<ClipboardList size={24} />}
                title="No orders in this view"
                detail="Placed orders and live delivery steps will appear here."
              />
            ) : null}

            {filteredOrders.map((order) => {
              const isTerminalBad =
                order.status === "cancelled" || order.status === "rejected";
              const stateText =
                order.status === "delivered"
                  ? "Completed"
                  : order.status === "cancelled"
                    ? "Cancelled"
                    : order.status === "rejected"
                      ? "Declined"
                      : "In progress";
              return (
                <article
                  key={order.id}
                  className="rounded-2xl border border-customer-line bg-white p-5 shadow-card"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-customer-line pb-4">
                    <div>
                      <p className="text-xs text-customer-muted tabular-nums">
                        {order.id} · {dateLabel(order.createdAt)} · {stateText}
                      </p>
                      <h3 className="mt-1 text-lg font-semibold text-customer-ink">
                        {STATUS[order.status]}
                      </h3>
                    </div>
                    <div className="text-right">
                      <p className="text-base font-bold tabular-nums text-brand-dark">
                        {money(order.totalPaise)}
                      </p>
                      <p className="text-xs text-customer-muted">
                        {order.awaitingQuote ? "Quote pending" : "Order total"}
                      </p>
                    </div>
                  </div>

                  <p className="mt-2 text-xs font-semibold text-customer-muted">
                    Payment: {order.paymentStatus === "paid"
                      ? "Paid"
                      : order.paymentStatus === "refund_pending"
                        ? "Refund processing"
                        : order.paymentStatus === "refunded"
                          ? "Refunded"
                          : order.paymentStatus === "failed"
                            ? "Payment failed"
                            : order.paymentStatus === "created"
                              ? "Awaiting payment"
                              : "Cash on delivery"}
                  </p>
                  <p className="mt-3 text-sm font-medium text-customer-ink">
                    {order.lines
                      .map((line) => `${line.name} × ${line.quantity}`)
                      .join(" · ")}
                  </p>

                  <div className="mt-4 rounded-2xl bg-customer/75 p-4">
                    {isTerminalBad ? (
                      <p className="flex items-center gap-2 text-sm font-semibold text-red-700">
                        <X size={17} />
                        {STATUS[order.status]}
                      </p>
                    ) : (
                      <ol className="space-y-3">
                        {STATUS_STEPS.map((step, index) => {
                          const current = STATUS_STEPS.indexOf(order.status);
                          const complete = index <= current;
                          return (
                            <li
                              key={step}
                              className="flex items-center gap-3 text-sm"
                            >
                              <span
                                className={
                                  "grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums " +
                                  (complete
                                    ? "bg-brand text-white"
                                    : "border border-customer-line bg-white text-customer-muted")
                                }
                              >
                                {complete ? <Check size={13} /> : index + 1}
                              </span>
                              <span
                                className={
                                  complete
                                    ? "font-semibold text-brand-dark"
                                    : "text-customer-muted"
                                }
                              >
                                {STATUS[step]}
                              </span>
                            </li>
                          );
                        })}
                      </ol>
                    )}

                    <div className="mt-4 grid gap-3 border-t border-customer-line pt-3.5 text-sm sm:grid-cols-2">
                      <div>
                        <p className="text-xs font-medium text-customer-muted">
                          Delivery partner
                        </p>
                        <p className="mt-0.5 font-medium text-customer-ink">
                          {order.partnerName
                            ? `${order.partnerName}${order.partnerPhone ? " · " + order.partnerPhone : ""}`
                            : "Awaiting allocation by Spencer's team"}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-medium text-customer-muted">
                          Delivery OTP
                        </p>
                        {order.status === "out_for_delivery" ||
                        order.status === "delivered" ? (
                          <div className="mt-0.5 flex items-center gap-2">
                            <span className="font-mono text-base font-bold tracking-wider tabular-nums text-brand-dark">
                              {order.deliveryOtp}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                copyDeliveryOtp(order.id, order.deliveryOtp)
                              }
                              className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-customer-line bg-white px-2 text-xs font-medium text-brand-dark hover:bg-brand-pale/60"
                            >
                              {copiedOtpOrderId === order.id ? (
                                <>
                                  <Check size={12} /> Copied
                                </>
                              ) : (
                                <>
                                  <Copy size={12} /> Copy
                                </>
                              )}
                            </button>
                          </div>
                        ) : (
                          <p className="mt-0.5 text-xs text-customer-muted">
                            Shown once out for delivery
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  {order.status === "cancelled" ? (
                    <p className="mt-3 rounded-xl bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
                      Cancelled by Spencer's team.{" "}
                      {money(order.refundPaise ?? order.totalPaise)} credited to
                      your wallet.
                    </p>
                  ) : order.status === "rejected" ? (
                    <p className="mt-3 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900">
                      This order was declined by Spencer's team. Contact support
                      about the refund.
                    </p>
                  ) : null}

                  <p className="mt-3 text-xs text-customer-muted">
                    Deliver to: {order.address.label} · {order.address.line1}, {order.address.line2}, {order.address.area}, {order.address.city} – {order.address.pincode}
                  </p>
                </article>
              );
            })}
          </section>
        ) : null}

        {tab === "wallet" ? (
          <section className="mx-auto max-w-2xl space-y-5">
            <div>
              <h2 className="font-display text-2xl font-semibold text-customer-ink">
                Wallet
              </h2>
              <p className="mt-1 text-sm text-customer-muted">
                Refunds from eligible cancelled orders appear here.
              </p>
            </div>

            <div className="rounded-3xl bg-brand-dark p-6 text-white shadow-card">
              <div className="flex items-center gap-2 text-sm text-sky-100">
                <Wallet size={18} />
                Available balance
              </div>
              <p className="mt-3 font-display text-4xl font-semibold tabular-nums">
                {money(refundTotal)}
              </p>
              <p className="mt-2 text-xs text-sky-100">
                Cancellation refunds and bottle deposit credits are tracked
                here.
              </p>
            </div>

            <div className="rounded-2xl border border-customer-line bg-white p-5">
              <h3 className="text-base font-semibold text-customer-ink">
                Activity
              </h3>
              {data.walletNotes.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    icon={<Wallet size={24} />}
                    title="No wallet transactions"
                    detail="Refund credits and wallet activity will be listed here."
                  />
                </div>
              ) : (
                <ul className="mt-3 divide-y divide-customer-line">
                  {data.walletNotes.map((note, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-3 py-3 text-sm text-customer-ink first:pt-1 last:pb-1"
                    >
                      <Wallet
                        size={16}
                        className="mt-0.5 shrink-0 text-brand"
                      />
                      <span>{note}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        ) : null}

        {tab === "profile" ? (
          <section className="mx-auto max-w-3xl space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-2xl font-semibold text-customer-ink">
                  Profile &amp; Addresses
                </h2>
                <p className="mt-1 text-sm text-customer-muted">
                  Manage your account, saved delivery locations, and support
                </p>
              </div>
              <div className="flex items-center gap-2">

                <button
                  type="button"
                  onClick={logout}
                  disabled={authBusy}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-customer-line bg-white px-3 text-xs font-semibold text-customer-muted hover:text-customer-ink disabled:opacity-50"
                >
                  <LogOut size={14} />
                  Log out
                </button>
              </div>
            </div>

            {/* Account Summary Card */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-customer-line bg-white p-5">
              <div>
                <p className="text-base font-semibold text-customer-ink">
                  {data.profile.name}
                </p>
                <p className="mt-1 text-sm tabular-nums text-customer-muted">
                  +91 {data.profile.phone}
                </p>
              </div>
              <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                <Check size={15} />
                Mobile number verified
              </p>
            </div>

            {/* Saved Addresses Card */}
            <div className="rounded-2xl border border-customer-line bg-white p-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-customer-ink">
                    Saved addresses
                  </h3>
                  <p className="mt-0.5 text-xs text-customer-muted">
                    Select your active delivery address or save up to 4 places
                  </p>
                </div>
                <span className="text-xs font-semibold tabular-nums text-customer-muted">
                  {data.addresses.length} / 4
                </span>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {data.addresses.map((address) => {
                  const isActive = activeAddress?.id === address.id;
                  const addrType = inferAddressType(
                    address.label,
                    address.type,
                  );
                  const TypeIcon =
                    ADDRESS_TYPES.find((t) => t.id === addrType)?.icon ??
                    MapPin;
                  return (
                    <div
                      key={address.id}
                      className={
                        "flex flex-col justify-between rounded-2xl border p-4 transition-colors " +
                        (isActive
                          ? "border-brand bg-brand-pale/55"
                          : "border-customer-line bg-white")
                      }
                    >
                      <button
                        type="button"
                        onClick={() => { void selectActiveAddress(address.id); }}
                        className="flex w-full items-start gap-3 text-left"
                      >
                        <div
                          className={
                            "grid h-9 w-9 shrink-0 place-items-center rounded-xl " +
                            (isActive
                              ? "bg-brand text-white"
                              : "bg-customer text-brand")
                          }
                        >
                          <TypeIcon size={17} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <strong className="text-sm font-semibold text-customer-ink">
                              {address.label}
                            </strong>
                            {isActive ? (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-brand-dark">
                                <Check size={13} /> Active
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 text-xs font-medium text-customer-ink">
                            {address.recipient}
                          </p>
                          <p className="mt-0.5 text-xs leading-relaxed text-customer-muted">
                            {address.line1}, {address.line2}, {address.area}, {address.city} – {address.pincode}
                          </p>
                          {address.landmark ? (
                            <p className="mt-0.5 text-[11px] text-customer-muted">
                              Landmark: {address.landmark}
                            </p>
                          ) : null}
                        </div>
                      </button>

                      <div className="mt-3 flex items-center gap-4 border-t border-customer-line/80 pt-2.5 pl-12">
                        <button
                          type="button"
                          onClick={() => openEditAddressForm(address)}
                          className="inline-flex min-h-8 items-center gap-1 text-xs font-semibold text-brand-dark hover:underline"
                        >
                          <Pencil size={12} />
                          Edit
                        </button>
                        {data.addresses.length > 1 ? (
                          <button
                            type="button"
                            onClick={() => { void removeAddress(address.id); }}
                            className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-red-700 hover:underline"
                          >
                            <Trash2 size={12} />
                            Remove
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>

              {data.addresses.length < 4 && !addressEditorOpen ? (
                <button
                  type="button"
                  onClick={openNewAddressForm}
                  className="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-brand text-sm font-semibold text-brand transition hover:bg-brand-pale/50"
                >
                  <Plus size={16} />
                  Add another address
                </button>
              ) : null}
            </div>

            {addressEditorOpen ? (
              <AddressForm
                form={addressForm}
                setForm={setAddressForm}
                onSave={saveAddress}
                onCancel={() => {
                  setAddressEditorOpen(false);
                  setEditingAddressId(null);
                }}
                isEditing={Boolean(editingAddressId)}
              />
            ) : null}

            {/* Support / Complaint Form */}
            <div className="rounded-2xl border border-customer-line bg-white p-5">
              <h3 className="text-base font-semibold text-customer-ink">
                Complaint &amp; Support
              </h3>
              <p className="mt-1 text-xs text-customer-muted">
                Describe an issue with an order or delivery. Your request is sent securely to the support team.
              </p>
              <textarea
                value={complaintText}
                onChange={(e) => setComplaintText(e.target.value)}
                rows={3}
                placeholder="Write your complaint or delivery note here..."
                className="mt-3 w-full rounded-xl border border-customer-line bg-white p-3.5 text-sm text-customer-ink outline-none transition placeholder:text-customer-muted/70 focus:border-brand focus:ring-2 focus:ring-brand/15"
              />
              <button
                type="button"
                onClick={submitComplaint}
                className="press mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold text-white transition hover:bg-brand-dark sm:w-auto sm:px-6"
              >
                <MessageCircle size={16} />
                Submit support request
              </button>
              {data.complaints.map((item) => (
                <div
                  key={item.id}
                  className="mt-3 rounded-xl border border-customer-line bg-customer/60 p-3.5"
                >
                  <p className="text-xs font-semibold tabular-nums text-brand-dark">
                    {item.id} · {dateLabel(item.createdAt)}
                  </p>
                  <p className="mt-1 text-sm text-customer-ink">
                    {item.message}
                  </p>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </main>

      <BottomNav
        active={tab}
        onChange={setTab}
        activeOrderCount={activeOrders.length}
      />

    </div>
  );
}

function EmptyState({
  icon,
  title,
  detail,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-customer-line bg-white px-5 py-8 text-center">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-brand-pale text-brand">
        {icon}
      </div>
      <h3 className="mt-3 text-base font-semibold text-customer-ink">
        {title}
      </h3>
      <p className="mt-1 text-sm text-customer-muted">{detail}</p>
    </div>
  );
}

function AddressForm({
  form,
  setForm,
  onSave,
  onCancel,
  isEditing,
}: {
  form: Omit<Address, "id">;
  setForm: (v: Omit<Address, "id">) => void;
  onSave: () => void;
  onCancel?: () => void;
  isEditing: boolean;
}) {
  const [submitted, setSubmitted] = useState(false);
  const selectedType = form.type ?? inferAddressType(form.label);

  const selectType = (type: AddressType) => {
    const presetLabels: AddressType[] = ["Home", "Work", "Hostel / PG"];
    const nextLabel =
      type === "Other"
        ? presetLabels.includes(form.label as AddressType)
          ? ""
          : form.label
        : type;
    setForm({ ...form, type, label: nextLabel });
  };

  const update = (key: keyof typeof form, value: string) =>
    setForm({ ...form, [key]: value });

  const handleSave = () => {
    setSubmitted(true);
    onSave();
  };

  const pincodeInvalid =
    submitted && !/^\d{6}$/.test(form.pincode.trim())
      ? "Enter a valid 6-digit pincode"
      : undefined;

  return (
    <section className="mt-4 rounded-2xl border border-customer-line bg-white p-5 shadow-card">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-xl font-semibold text-customer-ink">
            {isEditing ? "Edit delivery address" : "Delivery details"}
          </h3>
          <p className="mt-1 text-xs text-customer-muted">
            Choose an address type and confirm where orders should be delivered.
          </p>
        </div>
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close address form"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-customer text-customer-muted hover:text-customer-ink"
          >
            <X size={17} />
          </button>
        ) : null}
      </div>

      {/* Selectable Address Types */}
      <div className="mt-4">
        <span className="mb-2 block text-xs font-semibold text-customer-ink">
          Address type
        </span>
        <div
          className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          role="radiogroup"
          aria-label="Address type"
        >
          {ADDRESS_TYPES.map(({ id, label, icon: Icon }) => {
            const active = selectedType === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => selectType(id)}
                className={
                  "press flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold whitespace-nowrap transition-colors " +
                  (active
                    ? "border-brand bg-brand text-white"
                    : "border-customer-line bg-white text-customer-ink hover:border-brand/40 hover:bg-brand-pale/40")
                }
              >
                <Icon size={15} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-4 space-y-3.5">
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field
            label={
              selectedType === "Other"
                ? "Custom address label"
                : "Address label"
            }
            value={form.label}
            onChange={(v) => update("label", v)}
            placeholder={
              selectedType === "Other"
                ? "e.g., Parents' House, Shop"
                : selectedType
            }
            error={
              submitted && !form.label.trim()
                ? "Enter a name for this address"
                : undefined
            }
          />
          <Field
            label="Recipient name"
            value={form.recipient}
            onChange={(v) => update("recipient", v)}
            placeholder="Who will receive the order?"
            error={
              submitted && !form.recipient.trim()
                ? "Enter recipient name"
                : undefined
            }
          />
        </div>

        <Field
          label="Door / flat / building"
          value={form.line1}
          onChange={(v) => update("line1", v)}
          placeholder="Door number, flat or building"
          error={submitted && !form.line1.trim() ? "Enter door / building details" : undefined}
        />

        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field
            label="Street / road"
            value={form.line2}
            onChange={(v) => update("line2", v)}
            placeholder="Street or road name"
            error={submitted && !form.line2.trim() ? "Enter street / road" : undefined}
          />
          <Field
            label="Area / locality"
            value={form.area}
            onChange={(v) => update("area", v)}
            placeholder="Area or locality"
            error={submitted && !form.area.trim() ? "Enter area / locality" : undefined}
          />
          <Field
            label="Landmark (optional)"
            value={form.landmark}
            onChange={(v) => update("landmark", v)}
            placeholder="Nearby landmark"
          />
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field
            label="City"
            value={form.city}
            onChange={(v) => update("city", v)}
            placeholder="Chennai"
            error={
              submitted && !form.city.trim() ? "Enter city" : undefined
            }
          />
          <Field
            label="Pincode"
            value={form.pincode}
            onChange={(v) =>
              update("pincode", v.replace(/\D/g, "").slice(0, 6))
            }
            placeholder="6-digit pincode"
            maxLength={6}
            error={pincodeInvalid}
          />
        </div>

        <div className="flex flex-col gap-2 pt-2 sm:flex-row-reverse">
          <button
            type="button"
            onClick={handleSave}
            className="press min-h-12 flex-1 rounded-xl bg-brand px-5 text-sm font-semibold text-white transition hover:bg-brand-dark"
          >
            {isEditing ? "Update address" : "Save address"}
          </button>
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="min-h-12 rounded-xl border border-customer-line px-5 text-sm font-medium text-customer-muted hover:bg-customer hover:text-customer-ink"
            >
              Cancel
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
