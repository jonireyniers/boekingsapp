import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import {
  Ban,
  Bot,
  CalendarCheck,
  Check,
  Clock,
  LogIn,
  MapPin,
  Plus,
  RotateCcw,
  Send,
  Store,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import kapperImg from "./assets/kapper.webp";
import restaurantImg from "./assets/restaurant.webp";
import schoonheidImg from "./assets/schoonheid.webp";

const FIELDS = actionFields<typeof Actions>();

setFailureNoticeText((_error, message) => message);

type Catalog = ApiResponse<typeof api, "getCatalog">;
type Category = Catalog["categories"][number];
type Template = Category["templates"][number];
type BizOption = ApiResponse<typeof api, "listBusinesses">["businesses"][number];
type Service = BizOption["services"][number];
type Booking = ApiResponse<typeof api, "myBookings">["bookings"][number];
type Dashboard = ApiResponse<typeof api, "getBusinessDashboard">;
type BizProfile = Dashboard["business"];
type AiChatResponse = ApiResponse<typeof api, "aiChat">;
type AiState = AiChatResponse["state"];
type AiProposal = NonNullable<AiChatResponse["proposal"]>;
type ChatMsg = { role: "user" | "assistant"; content: string };

const CATEGORY_IMAGES: Record<string, string> = {
  kapper: kapperImg,
  restaurant: restaurantImg,
  schoonheid: schoonheidImg,
};

const TZ = "Europe/Brussels";
const ymdFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const timeFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const chipDayFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const fullDateFmt = new Intl.DateTimeFormat("nl-BE", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" });
const priceFmt = new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" });

function brusselsYmd(ms: number): { y: number; mo: number; d: number } {
  const parts = ymdFmt.formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return { y: get("year"), mo: get("month"), d: get("day") };
}

function ymdStr(y: number, mo: number, d: number): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${y}-${p(mo)}-${p(d)}`;
}

function todayStr(): string {
  const { y, mo, d } = brusselsYmd(Date.now());
  return ymdStr(y, mo, d);
}

function addDaysStr(dateStr: string, n: number): string {
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + n));
  return ymdStr(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function dateStrOfMs(ms: number): string {
  const { y, mo, d } = brusselsYmd(ms);
  return ymdStr(y, mo, d);
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function whenLabel(ms: number): string {
  const ds = dateStrOfMs(ms);
  const today = todayStr();
  const dayPart =
    ds === today ? "Vandaag" : ds === addDaysStr(today, 1) ? "Morgen" : capitalize(dayFmt.format(new Date(ms)));
  return `${dayPart} · ${timeFmt.format(new Date(ms))}`;
}

function dayChipLabel(dateStr: string, offset: number): string {
  if (offset === 0) return "Vandaag";
  if (offset === 1) return "Morgen";
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  return capitalize(chipDayFmt.format(new Date(Date.UTC(y, mo - 1, d, 12))));
}

function priceLabel(cents: number | null): string | null {
  return cents === null ? null : priceFmt.format(cents / 100);
}

function centsToEuroInput(cents: number | null): string {
  return cents === null ? "" : (cents / 100).toFixed(2).replace(".", ",");
}

function euroInputToCents(value: string): number | null {
  const v = value.trim().replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

const WEEKDAYS = ["Zondag", "Maandag", "Dinsdag", "Woensdag", "Donderdag", "Vrijdag", "Zaterdag"];

const inputCls =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
const labelCls = "block text-sm font-semibold text-[var(--text)] mb-1";
const primaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)] disabled:opacity-50 min-h-11";
const ghostBtn =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 font-semibold text-[var(--text)] disabled:opacity-50 min-h-11";

function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : "Er ging iets mis. Probeer opnieuw.";
  return (
    <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
      {msg}
    </p>
  );
}

// --- Klantenweergave ----------------------------------------------------------

function CustomerView({ onConfirmed }: { onConfirmed: (b: Booking) => void }) {
  const [categoryId, setCategoryId] = useState<string>("kapper");
  const [templateByCat, setTemplateByCat] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [heroError, setHeroError] = useState<string | null>(null);
  const [expandedBiz, setExpandedBiz] = useState<number | null>(null);

  const catalog = useQuery({ queryKey: ["catalog"], queryFn: () => api.getCatalog({}) });
  const categories = catalog.data?.categories ?? [];
  const category: Category | undefined = categories.find((c) => c.id === categoryId) ?? categories[0];
  const templateId = category ? (templateByCat[category.id] ?? category.templates[0]?.id ?? "") : "";
  const template: Template | undefined = category?.templates.find((t) => t.id === templateId);

  const earliest = useQuery({
    queryKey: ["earliest", category?.id, templateId],
    queryFn: () => api.findEarliest({ category: category!.id as Category["id"], templateId }),
    enabled: !!category && !!templateId && (category?.businessCount ?? 0) > 0,
  });
  const businesses = useQuery({
    queryKey: ["businesses", category?.id, templateId],
    queryFn: () =>
      api.listBusinesses({ category: category!.id as Category["id"], templateId: templateId || undefined }),
    enabled: !!category,
  });

  const bookEarliest = useMutation({
    mutationFn: async () => {
      if (!category || !template) throw new Error("Kies eerst wat je wil boeken.");
      return await api.bookEarliest({
        category: category.id as Category["id"],
        templateId: template.id,
        name: name.trim(),
        phone: phone.trim(),
      });
    },
    onSuccess: (r) => {
      setHeroError(null);
      onConfirmed(r.booking);
    },
    onError: (e) => setHeroError(e instanceof Error ? e.message : "Boeken is niet gelukt."),
  });

  const noBusinesses = category !== undefined && category.businessCount === 0;

  return (
    <div>
      {/* Eerste vrije plek */}
      <section aria-label="Eerste vrije plek boeken" className="rounded-3xl bg-[var(--accent)] p-5 text-[var(--on-accent)] sm:p-7">
        <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">De eerste vrije plek in Lokeren, zonder rondbellen.</h2>
        <p className="mt-1 text-sm opacity-90">Kies wat je nodig hebt — wij vinden de zaak die het eerst plaats heeft.</p>

        <div className="mt-5 grid grid-cols-3 gap-2" role="tablist" aria-label="Categorie">
          {categories.map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={category?.id === c.id}
              onClick={() => setCategoryId(c.id)}
              className={`overflow-hidden rounded-2xl text-left transition ${
                category?.id === c.id ? "ring-4 ring-white/70" : "opacity-80 hover:opacity-100"
              }`}
            >
              <img src={CATEGORY_IMAGES[c.id]} alt="" className="h-16 w-full object-cover sm:h-20" />
              <span className="block bg-black/45 px-2 py-1.5 text-sm font-bold text-white -mt-9 relative">{c.label}</span>
            </button>
          ))}
        </div>

        {category && (
          <div className="mt-4">
            <label htmlFor="hero-template" className="mb-1 block text-sm font-semibold">
              Wat wil je boeken?
            </label>
            <select
              id="hero-template"
              value={templateId}
              onChange={(e) => setTemplateByCat((prev) => ({ ...prev, [category.id]: e.target.value }))}
              className="w-full rounded-xl border-0 bg-white px-3 py-3 text-base font-medium text-[#17251d]"
            >
              {category.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                  {t.priceCents !== null ? ` · vanaf ${priceLabel(t.priceCents)}` : ""} · {t.durationMin} min
                </option>
              ))}
            </select>
          </div>
        )}

        {noBusinesses ? (
          <div className="mt-4 rounded-2xl bg-white/15 p-4">
            <p className="font-semibold">Er is nog geen {category?.label.toLowerCase()} aangesloten in Lokeren.</p>
            <p className="mt-1 text-sm opacity-90">
              Zaken kunnen zich hieronder gratis aanmelden voor de proefperiode. Zodra de eerste zaak live staat, kan je
              hier meteen boeken.
            </p>
          </div>
        ) : earliest.data?.match ? (
          <div className="mt-4 rounded-2xl bg-white p-4 text-[#17251d]">
            <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#17573a]">
              <Zap size={14} aria-hidden /> Eerste vrije plek
            </p>
            <p className="mt-1 text-xl font-extrabold">{whenLabel(earliest.data.match.startsAtMs)}</p>
            <p className="text-sm text-[#5c6f63]">
              {earliest.data.match.businessName} · {earliest.data.match.serviceLabel}
              {priceLabel(earliest.data.match.priceCents) ? ` · ${priceLabel(earliest.data.match.priceCents)}` : ""} ·{" "}
              {earliest.data.match.durationMin} min
            </p>
            <p className="flex items-center gap-1 text-sm text-[#5c6f63]">
              <MapPin size={14} aria-hidden /> {earliest.data.match.businessAddress}
            </p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <input
                {...FIELDS.bookEarliest.name}
                aria-label="Jouw naam"
                placeholder="Jouw naam"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="rounded-xl border border-[#d8e2d8] px-3 py-2.5 text-base"
              />
              <input
                {...FIELDS.bookEarliest.phone}
                aria-label="Jouw telefoonnummer"
                placeholder="Telefoonnummer (voor je boeking)"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="rounded-xl border border-[#d8e2d8] px-3 py-2.5 text-base"
              />
            </div>
            {heroError && (
              <p role="alert" className="mt-2 text-sm font-medium text-red-700">
                {heroError}
              </p>
            )}
            <button
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[#17573a] px-4 py-3 font-bold text-white disabled:opacity-50"
              disabled={bookEarliest.isPending || !name.trim() || phone.trim().length < 6}
              onClick={() => bookEarliest.mutate()}
            >
              <CalendarCheck size={18} aria-hidden />
              {bookEarliest.isPending ? "Bezig met boeken…" : "Boek deze plek"}
            </button>
            {!name.trim() || phone.trim().length < 6 ? (
              <p className="mt-1 text-xs text-[#5c6f63]">Vul je naam en telefoonnummer in om te boeken.</p>
            ) : null}
          </div>
        ) : earliest.isLoading ? (
          <p className="mt-4 text-sm opacity-90">We zoeken de eerste vrije plek…</p>
        ) : category ? (
          <p className="mt-4 rounded-2xl bg-white/15 p-4 text-sm">
            Er is de komende twee weken nergens een vrije plek voor {template?.label.toLowerCase()}. Probeer een andere
            behandeling of kijk later opnieuw.
          </p>
        ) : null}
      </section>

      {/* Zakenlijst */}
      <section aria-label="Zaken in Lokeren" className="mt-8">
        <h3 className="text-xl font-extrabold tracking-tight text-[var(--text)]">
          {category ? `${category.label}s in Lokeren` : "Zaken in Lokeren"}
        </h3>
        {category && <p className="text-sm text-[var(--dim)]">{category.tagline}</p>}
        <div className="mt-4 grid gap-4">
          {(businesses.data?.businesses ?? []).length === 0 && !businesses.isLoading && (
            <p className="rounded-2xl border border-dashed border-[var(--border)] p-5 text-center text-[var(--dim)]">
              Nog geen zaken in deze categorie. Ben jij een zaak in Lokeren? Meld je onderaan gratis aan.
            </p>
          )}
          {(businesses.data?.businesses ?? []).map((biz) => (
            <BusinessCard
              key={biz.id}
              biz={biz}
              expanded={expandedBiz === biz.id}
              onToggle={() => setExpandedBiz(expandedBiz === biz.id ? null : biz.id)}
              defaultServiceId={
                biz.services.find((s) => s.templateId === templateId)?.id ?? biz.services[0]?.id ?? 0
              }
              customerName={name}
              customerPhone={phone}
              onConfirmed={onConfirmed}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

function BusinessCard({
  biz,
  expanded,
  onToggle,
  defaultServiceId,
  customerName,
  customerPhone,
  onConfirmed,
}: {
  biz: BizOption;
  expanded: boolean;
  onToggle: () => void;
  defaultServiceId: number;
  customerName: string;
  customerPhone: string;
  onConfirmed: (b: Booking) => void;
}) {
  const [serviceId, setServiceId] = useState(defaultServiceId);
  useEffect(() => {
    setServiceId(defaultServiceId);
  }, [defaultServiceId]);
  const service: Service | undefined = biz.services.find((s) => s.id === serviceId) ?? biz.services[0];
  const [dayOffset, setDayOffset] = useState(0);
  const dateStr = addDaysStr(todayStr(), dayOffset);
  const [name, setName] = useState(customerName);
  const [phone, setPhone] = useState(customerPhone);
  const [slotError, setSlotError] = useState<string | null>(null);

  const slots = useQuery({
    queryKey: ["slots", biz.id, service?.id, dateStr],
    queryFn: () => api.getSlots({ businessId: biz.id, serviceId: service!.id, date: dateStr }),
    enabled: expanded && !!service,
  });

  const bookSlot = useMutation({
    mutationFn: async (startsAtMs: number) => {
      if (!service) throw new Error("Kies eerst een dienst.");
      return await api.bookSlot({
        businessId: biz.id,
        serviceId: service.id,
        startsAtMs,
        name: name.trim(),
        phone: phone.trim(),
      });
    },
    onSuccess: (r) => {
      setSlotError(null);
      onConfirmed(r.booking);
    },
    onError: (e) => setSlotError(e instanceof Error ? e.message : "Boeken is niet gelukt."),
  });

  return (
    <article className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-lg font-bold text-[var(--text)]">{biz.name}</h4>
          <p className="flex items-center gap-1 text-sm text-[var(--dim)]">
            <MapPin size={14} aria-hidden /> {biz.address}
          </p>
          {biz.blurb && <p className="mt-1 text-sm text-[var(--dim)]">{biz.blurb}</p>}
        </div>
        <div className="shrink-0 text-right">
          {biz.nextSlotMs ? (
            <>
              <p className="text-xs font-bold uppercase tracking-wide text-[var(--accent)]">Eerst vrij</p>
              <p className="text-sm font-bold text-[var(--text)]">{whenLabel(biz.nextSlotMs)}</p>
            </>
          ) : (
            <p className="text-sm font-semibold text-[var(--dim)]">Volzet</p>
          )}
        </div>
      </div>
      <button className={`${ghostBtn} mt-3 w-full`} onClick={onToggle} aria-expanded={expanded}>
        {expanded ? "Verberg tijden" : "Bekijk vrije tijden en boek"}
      </button>

      {expanded && (
        <div className="mt-4 border-t border-[var(--border)] pt-4">
          <label htmlFor={`svc-${biz.id}`} className={labelCls}>
            Dienst
          </label>
          <select
            id={`svc-${biz.id}`}
            value={service?.id ?? ""}
            onChange={(e) => setServiceId(Number(e.target.value))}
            className={inputCls}
          >
            {biz.services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
                {priceLabel(s.priceCents) ? ` · ${priceLabel(s.priceCents)}` : ""} · {s.durationMin} min
              </option>
            ))}
          </select>

          <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Kies een dag">
            {Array.from({ length: 7 }, (_, i) => {
              const ds = addDaysStr(todayStr(), i);
              return (
                <button
                  key={ds}
                  onClick={() => setDayOffset(i)}
                  aria-pressed={dayOffset === i}
                  className={`rounded-full px-3 py-2 text-sm font-semibold min-h-9 ${
                    dayOffset === i
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "border border-[var(--border)] text-[var(--text)]"
                  }`}
                >
                  {dayChipLabel(ds, i)}
                </button>
              );
            })}
          </div>

          <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
            {slots.isLoading && <p className="col-span-full text-sm text-[var(--dim)]">Tijden laden…</p>}
            {!slots.isLoading && (slots.data?.slots ?? []).length === 0 && (
              <p className="col-span-full text-sm text-[var(--dim)]">Gesloten op deze dag.</p>
            )}
            {(slots.data?.slots ?? []).map((slot) => (
              <button
                key={slot.startsAtMs}
                disabled={slot.freeSeats <= 0 || bookSlot.isPending || !name.trim() || phone.trim().length < 6}
                onClick={() => bookSlot.mutate(slot.startsAtMs)}
                className="rounded-xl border border-[var(--border)] px-2 py-2.5 text-center disabled:opacity-40"
                aria-label={`Boek om ${timeFmt.format(new Date(slot.startsAtMs))}${slot.freeSeats <= 0 ? " (volzet)" : ""}`}
              >
                <span className="block font-bold text-[var(--text)]">{timeFmt.format(new Date(slot.startsAtMs))}</span>
                <span className="block text-xs text-[var(--dim)]">
                  {slot.freeSeats <= 0 ? "Volzet" : slot.freeSeats < slot.totalSeats ? `Nog ${slot.freeSeats} vrij` : "Vrij"}
                </span>
              </button>
            ))}
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <input
              {...FIELDS.bookSlot.name}
              aria-label="Jouw naam"
              placeholder="Jouw naam"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputCls}
            />
            <input
              {...FIELDS.bookSlot.phone}
              aria-label="Jouw telefoonnummer"
              placeholder="Telefoonnummer"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className={inputCls}
            />
          </div>
          {(!name.trim() || phone.trim().length < 6) && (
            <p className="mt-1 text-xs text-[var(--dim)]">Vul je naam en telefoonnummer in, tik daarna op een vrij tijdstip om te boeken.</p>
          )}
          {slotError && (
            <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
              {slotError}
            </p>
          )}
        </div>
      )}
    </article>
  );
}

// --- AI-boekingsassistent -------------------------------------------------------

function AiChat({ onConfirmed }: { onConfirmed: (b: Booking) => void }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [state, setState] = useState<AiState>({ category: null, templateId: null, timing: null, name: null });
  const [quickReplies, setQuickReplies] = useState<string[]>([]);
  const [proposal, setProposal] = useState<AiProposal | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [bookError, setBookError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, proposal, open]);

  const chat = useMutation({
    mutationFn: async (msgs: ChatMsg[]) => await api.aiChat({ messages: msgs, state }),
    onSuccess: (r) => {
      setMessages((prev) => [...prev, { role: "assistant", content: r.assistantMessage }]);
      setState(r.state);
      setQuickReplies(r.quickReplies);
      setProposal(r.proposal);
      if (r.state.name && !name) setName(r.state.name);
    },
    onError: () => {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Er ging iets mis. Probeer het nog eens, of boek via de zoeker bovenaan." },
      ]);
    },
  });

  const send = (text: string) => {
    const t = text.trim();
    if (!t || chat.isPending) return;
    const next: ChatMsg[] = [...messages, { role: "user", content: t }];
    setMessages(next);
    setInput("");
    setProposal(null);
    chat.mutate(next);
  };

  const book = useMutation({
    mutationFn: async () => {
      if (!proposal) throw new Error("Er is nog geen voorstel.");
      return await api.bookSlot({
        businessId: proposal.businessId,
        serviceId: proposal.serviceId,
        startsAtMs: proposal.startsAtMs,
        name: name.trim(),
        phone: phone.trim(),
      });
    },
    onSuccess: (r) => {
      setBookError(null);
      setProposal(null);
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Je boeking staat genoteerd. Tot dan!" },
      ]);
      setState({ category: null, templateId: null, timing: null, name: null });
      onConfirmed(r.booking);
    },
    onError: (e) => setBookError(e instanceof Error ? e.message : "Boeken is niet gelukt."),
  });

  const restart = () => {
    setMessages([]);
    setState({ category: null, templateId: null, timing: null, name: null });
    setQuickReplies([]);
    setProposal(null);
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-safe-offset-4 right-4 z-40 flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-3 font-bold text-[var(--on-accent)] shadow-lg"
        aria-label="Open de boekingsassistent"
      >
        <Bot size={20} aria-hidden /> Boek met hulp
      </button>
    );
  }

  return (
    <section
      aria-label="Boekingsassistent"
      className="fixed inset-x-0 bottom-0 z-40 mx-auto flex max-h-[85dvh] w-full max-w-xl flex-col rounded-t-3xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl sm:inset-x-4 sm:bottom-4 sm:rounded-3xl"
    >
      <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
        <p className="flex items-center gap-2 font-bold text-[var(--text)]">
          <Bot size={20} aria-hidden className="text-[var(--accent)]" /> Boekingsassistent
        </p>
        <div className="flex gap-1">
          <button onClick={restart} className="rounded-full p-2 text-[var(--dim)]" aria-label="Gesprek opnieuw starten">
            <RotateCcw size={18} aria-hidden />
          </button>
          <button onClick={() => setOpen(false)} className="rounded-full p-2 text-[var(--dim)]" aria-label="Assistent sluiten">
            <X size={18} aria-hidden />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3">
        {messages.length === 0 && (
          <div className="rounded-2xl bg-[var(--bg)] p-3 text-sm text-[var(--text)]">
            Vertel me gewoon wat je wil boeken — bijvoorbeeld “ik wil morgen mijn haar laten knippen” — dan zoek ik de
            eerste vrije plek bij een aangesloten zaak in Lokeren.
          </div>
        )}
        <div className="grid gap-2">
          {messages.map((m, i) => (
            <div
              key={i}
              className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${
                m.role === "user"
                  ? "justify-self-end bg-[var(--accent)] text-[var(--on-accent)]"
                  : "justify-self-start bg-[var(--bg)] text-[var(--text)]"
              }`}
            >
              {m.content}
            </div>
          ))}
          {chat.isPending && <p className="text-sm text-[var(--dim)]">Even zoeken…</p>}
        </div>

        {proposal && (
          <div className="mt-3 rounded-2xl border-2 border-[var(--accent)] p-3">
            <p className="text-xs font-bold uppercase tracking-wide text-[var(--accent)]">Eerste vrije plek</p>
            <p className="mt-0.5 font-extrabold text-[var(--text)]">{whenLabel(proposal.startsAtMs)}</p>
            <p className="text-sm text-[var(--dim)]">
              {proposal.businessName} · {proposal.serviceLabel}
              {priceLabel(proposal.priceCents) ? ` · ${priceLabel(proposal.priceCents)}` : ""} · {proposal.durationMin} min
            </p>
            <p className="flex items-center gap-1 text-sm text-[var(--dim)]">
              <MapPin size={14} aria-hidden /> {proposal.businessAddress}
            </p>
            <div className="mt-2 grid gap-2">
              <input
                {...FIELDS.bookSlot.name}
                aria-label="Jouw naam"
                placeholder="Jouw naam"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputCls}
              />
              <input
                {...FIELDS.bookSlot.phone}
                aria-label="Jouw telefoonnummer"
                placeholder="Telefoonnummer"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className={inputCls}
              />
            </div>
            {bookError && (
              <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
                {bookError}
              </p>
            )}
            <button
              className={`${primaryBtn} mt-2 w-full`}
              disabled={book.isPending || !name.trim() || phone.trim().length < 6}
              onClick={() => book.mutate()}
            >
              <Check size={18} aria-hidden /> {book.isPending ? "Bezig…" : "Bevestig boeking"}
            </button>
          </div>
        )}

        {quickReplies.length > 0 && !proposal && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {quickReplies.map((q) => (
              <button
                key={q}
                onClick={() => send(q)}
                className="rounded-full border border-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--accent)] min-h-9"
              >
                {q}
              </button>
            ))}
          </div>
        )}
      </div>

      <form
        className="flex gap-2 border-t border-[var(--border)] p-3 pb-safe"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <input
          aria-label="Je bericht aan de assistent"
          placeholder="Typ wat je wil boeken…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className={inputCls}
        />
        <button type="submit" className={primaryBtn} disabled={chat.isPending || !input.trim()} aria-label="Verstuur bericht">
          <Send size={18} aria-hidden />
        </button>
      </form>
    </section>
  );
}

// --- Mijn boekingen -------------------------------------------------------------

function MyBookings() {
  const [phone, setPhone] = useState("");
  const [searchedPhone, setSearchedPhone] = useState("");
  const queryClient = useQueryClient();
  const bookings = useQuery({
    queryKey: ["myBookings", searchedPhone],
    queryFn: () => api.myBookings({ phone: searchedPhone }),
    enabled: searchedPhone.length >= 6,
  });
  const cancel = useMutation({
    mutationFn: async (id: number) => await api.cancelMyBooking({ id, phone: searchedPhone }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["myBookings"] });
    },
  });
  const now = Date.now();
  const upcoming = (bookings.data?.bookings ?? []).filter((b) => b.status === "confirmed" && b.startsAtMs >= now);
  const past = (bookings.data?.bookings ?? []).filter((b) => !(b.status === "confirmed" && b.startsAtMs >= now));

  return (
    <section aria-label="Mijn boekingen" className="mt-10">
      <h3 className="text-xl font-extrabold tracking-tight text-[var(--text)]">Mijn boekingen</h3>
      <p className="text-sm text-[var(--dim)]">Zoek je boekingen op met het telefoonnummer waarmee je boekte.</p>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSearchedPhone(phone.trim());
        }}
      >
        <input
          {...FIELDS.myBookings.phone}
          aria-label="Telefoonnummer voor mijn boekingen"
          placeholder="Bijv. 0470 12 34 56"
          inputMode="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className={inputCls}
        />
        <button type="submit" className={primaryBtn} disabled={phone.trim().length < 6}>
          Zoek
        </button>
      </form>
      <ErrorText error={bookings.error} />
      {searchedPhone && !bookings.isLoading && (bookings.data?.bookings ?? []).length === 0 && (
        <p className="mt-3 rounded-2xl border border-dashed border-[var(--border)] p-4 text-center text-sm text-[var(--dim)]">
          Geen boekingen gevonden voor dit nummer.
        </p>
      )}
      <div className="mt-3 grid gap-3">
        {upcoming.map((b) => (
          <div key={b.id} className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div>
              <p className="font-bold text-[var(--text)]">{whenLabel(b.startsAtMs)}</p>
              <p className="text-sm text-[var(--dim)]">
                {b.serviceLabel} bij {b.businessName}
                {priceLabel(b.priceCents) ? ` · ${priceLabel(b.priceCents)}` : ""}
              </p>
              <p className="flex items-center gap-1 text-sm text-[var(--dim)]">
                <MapPin size={14} aria-hidden /> {b.businessAddress}
              </p>
            </div>
            <button
              className="shrink-0 rounded-xl border border-red-300 px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50 dark:border-red-800 dark:text-red-400 min-h-9"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate(b.id)}
            >
              Annuleer
            </button>
          </div>
        ))}
        {past.map((b) => (
          <div key={b.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 opacity-70">
            <p className="font-semibold text-[var(--text)]">
              {whenLabel(b.startsAtMs)} — {b.serviceLabel} bij {b.businessName}
            </p>
            <p className="text-sm text-[var(--dim)]">
              {b.status === "cancelled"
                ? b.cancelledBy === "business"
                  ? "Geannuleerd door de zaak"
                  : "Geannuleerd door jou"
                : "Afgelopen"}
            </p>
          </div>
        ))}
      </div>
      <ErrorText error={cancel.error} />
    </section>
  );
}

// --- Voor zaken ------------------------------------------------------------------

interface HourRow {
  weekday: number;
  open: string;
  close: string;
}

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

function HoursEditor({ value, onChange }: { value: HourRow[]; onChange: (rows: HourRow[]) => void }) {
  return (
    <div className="grid gap-3">
      {DAY_ORDER.map((wd) => {
        const rows = value.filter((h) => h.weekday === wd);
        return (
          <div key={wd} className="rounded-2xl border border-[var(--border)] p-3">
            <div className="flex items-center justify-between">
              <p className="font-semibold text-[var(--text)]">{WEEKDAYS[wd]}</p>
              <button
                type="button"
                className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1.5 text-sm font-semibold text-[var(--accent)] min-h-9"
                onClick={() => onChange([...value, { weekday: wd, open: "09:00", close: "18:00" }])}
              >
                <Plus size={14} aria-hidden /> Uren toevoegen
              </button>
            </div>
            {rows.length === 0 && <p className="mt-1 text-sm text-[var(--dim)]">Gesloten</p>}
            {rows.map((row, i) => {
              const idx = value.indexOf(row);
              return (
                <div key={i} className="mt-2 flex items-center gap-2">
                  <input
                    type="time"
                    aria-label={`Openingsuur ${WEEKDAYS[wd]}`}
                    value={row.open}
                    onChange={(e) =>
                      onChange(value.map((h, j) => (j === idx ? { ...h, open: e.target.value } : h)))
                    }
                    className={inputCls}
                  />
                  <span className="text-[var(--dim)]">tot</span>
                  <input
                    type="time"
                    aria-label={`Sluitingsuur ${WEEKDAYS[wd]}`}
                    value={row.close}
                    onChange={(e) =>
                      onChange(value.map((h, j) => (j === idx ? { ...h, close: e.target.value } : h)))
                    }
                    className={inputCls}
                  />
                  <button
                    type="button"
                    aria-label={`Verwijder uren op ${WEEKDAYS[wd]}`}
                    className="rounded-lg p-2 text-red-600 min-h-9"
                    onClick={() => onChange(value.filter((_, j) => j !== idx))}
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

interface DraftService {
  templateId: string | null;
  label: string;
  durationMin: number;
  priceStr: string;
  included: boolean;
}

function BusinessRegister({ onRegistered }: { onRegistered: (b: BizProfile, code: string) => void }) {
  const catalog = useQuery({ queryKey: ["catalog"], queryFn: () => api.getCatalog({}) });
  const categories = catalog.data?.categories ?? [];
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState<string>("kapper");
  const [address, setAddress] = useState("");
  const [blurb, setBlurb] = useState("");
  const [contactName, setContactName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [seats, setSeats] = useState(2);
  const [accessCode, setAccessCode] = useState("");
  const [accessCode2, setAccessCode2] = useState("");
  const [drafts, setDrafts] = useState<DraftService[]>([]);
  const [hours, setHours] = useState<HourRow[]>([
    { weekday: 1, open: "09:00", close: "18:00" },
    { weekday: 2, open: "09:00", close: "18:00" },
    { weekday: 3, open: "09:00", close: "18:00" },
    { weekday: 4, open: "09:00", close: "18:00" },
    { weekday: 5, open: "09:00", close: "18:00" },
    { weekday: 6, open: "09:00", close: "17:00" },
  ]);
  const [formError, setFormError] = useState<string | null>(null);

  const category = categories.find((c) => c.id === categoryId);

  useEffect(() => {
    if (!category) return;
    setDrafts(
      category.templates.map((t) => ({
        templateId: t.id,
        label: t.label,
        durationMin: t.durationMin,
        priceStr: centsToEuroInput(t.priceCents),
        included: true,
      })),
    );
    // Alleen opnieuw opbouwen als de categorie wijzigt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryId, catalog.data]);

  const register = useMutation({
    mutationFn: async () => {
      const services = drafts
        .filter((d) => d.included && d.label.trim())
        .map((d) => ({
          templateId: d.templateId,
          label: d.label.trim(),
          durationMin: d.durationMin,
          priceCents: euroInputToCents(d.priceStr),
        }));
      return await api.registerBusiness({
        name: name.trim(),
        category: categoryId as Category["id"],
        address: address.trim(),
        blurb: blurb.trim() || undefined,
        contactName: contactName.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
        seats,
        accessCode,
        services,
        hours,
      });
    },
    onSuccess: (r) => onRegistered(r.business, accessCode),
    onError: (e) => setFormError(e instanceof Error ? e.message : "Aanmelden is niet gelukt."),
  });

  const submit = () => {
    setFormError(null);
    if (name.trim().length < 2) return setFormError("Vul de naam van je zaak in.");
    if (address.trim().length < 4) return setFormError("Vul het adres van je zaak in (straat + nummer, Lokeren).");
    if (contactName.trim().length < 2) return setFormError("Vul je eigen naam in als contactpersoon.");
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setFormError("Vul een geldig e-mailadres in.");
    if (accessCode.length < 4) return setFormError("Kies een toegangscode van minstens 4 tekens.");
    if (accessCode !== accessCode2) return setFormError("De twee toegangscodes komen niet overeen.");
    if (drafts.filter((d) => d.included && d.label.trim()).length === 0)
      return setFormError("Vink minstens één dienst aan die klanten kunnen boeken.");
    if (hours.length === 0) return setFormError("Vul je openingsuren in voor minstens één dag.");
    register.mutate();
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="grid gap-5"
    >
      <div className="rounded-2xl border border-[var(--warn)] bg-[var(--surface)] p-4">
        <p className="font-bold text-[var(--text)]">Proefperiode: 30 dagen gratis en vrijblijvend</p>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Daarna €30 per maand (excl. btw), geen commissie op boekingen en maandelijks opzegbaar. Je zaak verschijnt
          meteen in de app zodra je je aanmeldt.
        </p>
      </div>

      <fieldset className="grid gap-3">
        <legend className="text-lg font-extrabold text-[var(--text)]">Je zaak</legend>
        <div>
          <label htmlFor="reg-name" className={labelCls}>Naam van de zaak</label>
          <input id="reg-name" {...FIELDS.registerBusiness.name} value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Bijv. Kapsalon Voorbeeld" />
        </div>
        <div>
          <label htmlFor="reg-cat" className={labelCls}>Soort zaak</label>
          <select id="reg-cat" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={inputCls}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="reg-address" className={labelCls}>Adres</label>
          <input id="reg-address" {...FIELDS.registerBusiness.address} value={address} onChange={(e) => setAddress(e.target.value)} className={inputCls} placeholder="Straat + nummer, 9160 Lokeren" />
        </div>
        <div>
          <label htmlFor="reg-blurb" className={labelCls}>Korte omschrijving (optioneel)</label>
          <input id="reg-blurb" {...FIELDS.registerBusiness.blurb} value={blurb} onChange={(e) => setBlurb(e.target.value)} className={inputCls} placeholder="Eén zin over je zaak" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="reg-seats" className={labelCls}>Plaatsen per tijdslot (stoelen / tafels / ruimtes)</label>
            <input id="reg-seats" type="number" {...FIELDS.registerBusiness.seats} value={seats} onChange={(e) => setSeats(Number(e.target.value))} className={inputCls} />
          </div>
          <div>
            <label htmlFor="reg-phone" className={labelCls}>Telefoon van de zaak (optioneel)</label>
            <input id="reg-phone" {...FIELDS.registerBusiness.phone} value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} inputMode="tel" />
          </div>
        </div>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="text-lg font-extrabold text-[var(--text)]">Contact en toegang</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="reg-contact" className={labelCls}>Jouw naam</label>
            <input id="reg-contact" {...FIELDS.registerBusiness.contactName} value={contactName} onChange={(e) => setContactName(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor="reg-email" className={labelCls}>E-mailadres (om in te loggen)</label>
            <input id="reg-email" type="email" {...FIELDS.registerBusiness.email} value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="reg-code" className={labelCls}>Toegangscode (min. 4 tekens)</label>
            <input id="reg-code" type="password" {...FIELDS.registerBusiness.accessCode} value={accessCode} onChange={(e) => setAccessCode(e.target.value)} className={inputCls} autoComplete="new-password" />
          </div>
          <div>
            <label htmlFor="reg-code2" className={labelCls}>Herhaal toegangscode</label>
            <input id="reg-code2" type="password" value={accessCode2} onChange={(e) => setAccessCode2(e.target.value)} className={inputCls} autoComplete="new-password" />
          </div>
        </div>
        <p className="text-sm text-[var(--dim)]">Met je e-mailadres en deze code log je in om je agenda, diensten en uren te beheren. Bewaar de code goed.</p>
      </fieldset>

      <fieldset>
        <legend className="text-lg font-extrabold text-[var(--text)]">Diensten en prijzen</legend>
        <p className="mb-2 text-sm text-[var(--dim)]">Vink aan wat klanten bij jou kunnen boeken en pas duur en prijs aan. Standaarddiensten doen mee aan de “eerste vrije plek”-zoekfunctie.</p>
        <div className="grid gap-2">
          {drafts.map((d, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <label className="flex min-h-9 items-center gap-2 font-semibold text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={d.included}
                  onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, included: e.target.checked } : x)))}
                  className="h-5 w-5"
                />
                <span className="sr-only">Bied deze dienst aan</span>
              </label>
              <input
                aria-label="Naam van de dienst"
                {...FIELDS.registerBusiness.services.label}
                value={d.label}
                onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                className="min-w-36 flex-1 rounded-lg border border-[var(--border)] px-2 py-2"
              />
              <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
                <input
                  type="number"
                  aria-label="Duur in minuten"
                  {...FIELDS.registerBusiness.services.durationMin}
                  step={5}
                  value={d.durationMin}
                  onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, durationMin: Number(e.target.value) } : x)))}
                  className="w-20 rounded-lg border border-[var(--border)] px-2 py-2"
                />
                min
              </label>
              <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
                €
                <input
                  aria-label="Prijs in euro (leeg = geen prijs)"
                  value={d.priceStr}
                  inputMode="decimal"
                  placeholder="—"
                  onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, priceStr: e.target.value } : x)))}
                  className="w-20 rounded-lg border border-[var(--border)] px-2 py-2"
                />
              </label>
            </div>
          ))}
        </div>
        <button
          type="button"
          className={`${ghostBtn} mt-2`}
          onClick={() =>
            setDrafts([...drafts, { templateId: null, label: "", durationMin: 30, priceStr: "", included: true }])
          }
        >
          <Plus size={16} aria-hidden /> Eigen dienst toevoegen
        </button>
        <p className="mt-1 text-xs text-[var(--dim)]">Een eigen dienst is alleen boekbaar via je eigen pagina in de zakenlijst, niet via de eerste-vrije-plek-zoeker.</p>
      </fieldset>

      <fieldset>
        <legend className="text-lg font-extrabold text-[var(--text)]">Openingsuren</legend>
        <HoursEditor value={hours} onChange={setHours} />
      </fieldset>

      {formError && (
        <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-400">
          {formError}
        </p>
      )}
      <ErrorText error={register.error && !formError ? register.error : null} />
      <button type="submit" className={`${primaryBtn} w-full`} disabled={register.isPending}>
        <Store size={18} aria-hidden /> {register.isPending ? "Bezig met aanmelden…" : "Meld mijn zaak aan — start gratis proefperiode"}
      </button>
    </form>
  );
}

function BusinessLogin({ onLoggedIn }: { onLoggedIn: (b: BizProfile, code: string) => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const login = useMutation({
    mutationFn: async () => await api.loginBusiness({ email: email.trim(), accessCode: code }),
    onSuccess: (r) => onLoggedIn(r.business, code),
  });
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (email.trim() && code) login.mutate();
      }}
    >
      <div>
        <label htmlFor="login-email" className={labelCls}>E-mailadres van de zaak</label>
        <input id="login-email" type="email" {...FIELDS.loginBusiness.email} value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} autoComplete="username" />
      </div>
      <div>
        <label htmlFor="login-code" className={labelCls}>Toegangscode</label>
        <input id="login-code" type="password" {...FIELDS.loginBusiness.accessCode} value={code} onChange={(e) => setCode(e.target.value)} className={inputCls} autoComplete="current-password" />
      </div>
      <ErrorText error={login.error} />
      <button type="submit" className={primaryBtn} disabled={login.isPending || !email.trim() || !code}>
        <LogIn size={18} aria-hidden /> {login.isPending ? "Bezig…" : "Log in op mijn zaak"}
      </button>
    </form>
  );
}

// --- Dashboard voor zaken ---------------------------------------------------------

const offsetFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

function tzOffsetMs(atMs: number): number {
  const parts = offsetFmt.formatToParts(new Date(atMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(atMs / 1000) * 1000;
}

function brusselsToMs(dateStr: string, minutes: number): number {
  const [y = 1970, mo = 1, d = 1] = dateStr.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, Math.floor(minutes / 60), minutes % 60);
  let utc = guess - tzOffsetMs(guess);
  const second = guess - tzOffsetMs(utc);
  if (second !== utc) utc = second;
  return utc;
}

function parseHmClient(hm: string): number {
  const [h = 0, m = 0] = hm.split(":").map(Number);
  return h * 60 + m;
}

type Session = { businessId: number; accessCode: string };

function DashboardServiceRow({
  service,
  auth,
}: {
  service: Dashboard["services"][number];
  auth: Session;
}) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState(service.label);
  const [durationMin, setDurationMin] = useState(service.durationMin);
  const [priceStr, setPriceStr] = useState(centsToEuroInput(service.priceCents));
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  const update = useMutation({
    mutationFn: async () =>
      await api.updateService({
        ...auth,
        serviceId: service.id,
        label: label.trim(),
        durationMin,
        priceCents: euroInputToCents(priceStr),
      }),
    onSuccess: invalidate,
  });
  const toggle = useMutation({
    mutationFn: async () => await api.updateService({ ...auth, serviceId: service.id, active: !service.active }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: async () => await api.deleteService({ ...auth, serviceId: service.id }),
    onSuccess: invalidate,
  });
  return (
    <div className={`rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 ${service.active ? "" : "opacity-60"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Naam van de dienst" {...FIELDS.updateService.label} value={label} onChange={(e) => setLabel(e.target.value)} className="min-w-36 flex-1 rounded-lg border border-[var(--border)] px-2 py-2" />
        <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
          <input type="number" aria-label="Duur in minuten" {...FIELDS.updateService.durationMin} step={5} value={durationMin} onChange={(e) => setDurationMin(Number(e.target.value))} className="w-20 rounded-lg border border-[var(--border)] px-2 py-2" />
          min
        </label>
        <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
          €
          <input aria-label="Prijs in euro (leeg = geen prijs)" value={priceStr} inputMode="decimal" placeholder="—" onChange={(e) => setPriceStr(e.target.value)} className="w-20 rounded-lg border border-[var(--border)] px-2 py-2" />
        </label>
        <button className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50 min-h-9" disabled={update.isPending || !label.trim()} onClick={() => update.mutate()}>
          Bewaar
        </button>
        <button className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)] min-h-9" onClick={() => toggle.mutate()} disabled={toggle.isPending}>
          {service.active ? "Zet uit" : "Zet aan"}
        </button>
        <button className="rounded-lg p-2 text-red-600 min-h-9" aria-label={`Verwijder dienst ${service.label}`} onClick={() => remove.mutate()} disabled={remove.isPending}>
          <Trash2 size={16} aria-hidden />
        </button>
      </div>
      <ErrorText error={update.error ?? toggle.error ?? remove.error} />
    </div>
  );
}

function BusinessDashboard({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const queryClient = useQueryClient();
  const auth: Session = session;
  const dash = useQuery({
    queryKey: ["dashboard", session.businessId],
    queryFn: () => api.getBusinessDashboard({ ...auth }),
  });
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] });

  const [profile, setProfile] = useState<{ name: string; address: string; blurb: string; phone: string; seats: number } | null>(null);
  const [hours, setHours] = useState<HourRow[] | null>(null);
  const [newService, setNewService] = useState({ label: "", durationMin: 30, priceStr: "" });
  const [block, setBlock] = useState({ date: todayStr(), start: "00:00", end: "23:59", reason: "" });

  useEffect(() => {
    if (dash.data && profile === null) {
      const b = dash.data.business;
      setProfile({ name: b.name, address: b.address, blurb: b.blurb, phone: b.phone ?? "", seats: b.seats });
      setHours(dash.data.hours.map((h) => ({ weekday: h.weekday, open: h.open, close: h.close })));
    }
  }, [dash.data, profile]);

  const saveProfile = useMutation({
    mutationFn: async () => {
      if (!profile) throw new Error("Profiel is nog niet geladen.");
      return await api.updateBusinessProfile({
        ...auth,
        name: profile.name.trim(),
        address: profile.address.trim(),
        blurb: profile.blurb.trim(),
        phone: profile.phone.trim() ? profile.phone.trim() : null,
        seats: profile.seats,
      });
    },
    onSuccess: invalidate,
  });
  const toggleStatus = useMutation({
    mutationFn: async (status: "actief" | "gepauzeerd") => await api.updateBusinessProfile({ ...auth, status }),
    onSuccess: invalidate,
  });
  const saveHours = useMutation({
    mutationFn: async () => await api.updateOpeningHours({ ...auth, hours: hours ?? [] }),
    onSuccess: invalidate,
  });
  const addService = useMutation({
    mutationFn: async () =>
      await api.addService({
        ...auth,
        service: { label: newService.label.trim(), durationMin: newService.durationMin, priceCents: euroInputToCents(newService.priceStr) },
      }),
    onSuccess: () => {
      setNewService({ label: "", durationMin: 30, priceStr: "" });
      invalidate();
    },
  });
  const addBlock = useMutation({
    mutationFn: async () =>
      await api.addBlockedPeriod({
        ...auth,
        startsAtMs: brusselsToMs(block.date, parseHmClient(block.start)),
        endsAtMs: brusselsToMs(block.date, parseHmClient(block.end)),
        reason: block.reason.trim() || undefined,
      }),
    onSuccess: invalidate,
  });
  const removeBlock = useMutation({
    mutationFn: async (blockedId: number) => await api.removeBlockedPeriod({ ...auth, blockedId }),
    onSuccess: invalidate,
  });
  const cancelBooking = useMutation({
    mutationFn: async (bookingId: number) => await api.cancelBusinessBooking({ ...auth, bookingId }),
    onSuccess: invalidate,
  });

  if (dash.isLoading) return <p className="text-[var(--dim)]">Je zaak laden…</p>;
  if (dash.error || !dash.data) {
    return (
      <div>
        <ErrorText error={dash.error ?? new Error("Kon je zaak niet laden. Log opnieuw in.")} />
        <button className={`${ghostBtn} mt-3`} onClick={onLogout}>
          Uitloggen
        </button>
      </div>
    );
  }
  const data = dash.data;
  const biz = data.business;
  const now = Date.now();
  const upcoming = data.bookings.filter((b) => b.status === "confirmed" && b.startsAtMs >= now);
  const other = data.bookings.filter((b) => !(b.status === "confirmed" && b.startsAtMs >= now)).slice(-10).reverse();
  const inTrial = biz.trialEndsAtMs > now;

  return (
    <div className="grid gap-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">{biz.name}</h3>
          <p className="flex items-center gap-1 text-sm text-[var(--dim)]">
            <MapPin size={14} aria-hidden /> {biz.address} · {biz.email}
          </p>
          <p className={`mt-2 inline-block rounded-full px-3 py-1 text-sm font-semibold ${inTrial ? "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200" : "bg-[var(--bg)] text-[var(--text)]"}`}>
            {inTrial
              ? `Proefperiode tot ${fullDateFmt.format(new Date(biz.trialEndsAtMs))} — daarna €30/maand excl. btw`
              : `Proefperiode afgelopen op ${fullDateFmt.format(new Date(biz.trialEndsAtMs))} — abonnement €30/maand excl. btw, geen commissie, maandelijks opzegbaar`}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            className={ghostBtn}
            onClick={() => toggleStatus.mutate(biz.status === "actief" ? "gepauzeerd" : "actief")}
            disabled={toggleStatus.isPending}
          >
            {biz.status === "actief" ? "Pauzeer boekingen" : "Heractiveer boekingen"}
          </button>
          <button className={ghostBtn} onClick={onLogout}>
            Uitloggen
          </button>
        </div>
      </div>
      {biz.status === "gepauzeerd" && (
        <p className="-mt-4 rounded-2xl border border-[var(--warn)] p-3 text-sm text-[var(--text)]">
          Je zaak staat gepauzeerd: klanten zien je niet en kunnen niet boeken tot je opnieuw activeert.
        </p>
      )}

      <section aria-label="Agenda">
        <h4 className="flex items-center gap-2 text-lg font-extrabold text-[var(--text)]">
          <CalendarCheck size={20} aria-hidden className="text-[var(--accent)]" /> Agenda — komende boekingen
        </h4>
        {upcoming.length === 0 && (
          <p className="mt-2 rounded-2xl border border-dashed border-[var(--border)] p-4 text-center text-sm text-[var(--dim)]">
            Nog geen boekingen. Zodra een klant boekt, verschijnt die hier meteen.
          </p>
        )}
        <div className="mt-3 grid gap-2">
          {upcoming.map((b) => (
            <div key={b.id} className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div>
                <p className="font-bold text-[var(--text)]">{whenLabel(b.startsAtMs)}</p>
                <p className="text-sm text-[var(--dim)]">
                  {b.serviceLabel} · {b.durationMin} min{b.priceCents !== null ? ` · ${priceLabel(b.priceCents)}` : ""}
                </p>
                <p className="text-sm text-[var(--text)]">
                  {b.customerName} · {b.customerPhone}
                </p>
              </div>
              <button
                className="shrink-0 rounded-xl border border-red-300 px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50 dark:border-red-800 dark:text-red-400 min-h-9"
                disabled={cancelBooking.isPending}
                onClick={() => cancelBooking.mutate(b.id)}
              >
                Annuleer
              </button>
            </div>
          ))}
        </div>
        <ErrorText error={cancelBooking.error} />
        {other.length > 0 && (
          <details className="mt-3">
            <summary className="cursor-pointer py-2 font-semibold text-[var(--text)]">Afgelopen en geannuleerd ({other.length})</summary>
            <div className="mt-2 grid gap-2">
              {other.map((b) => (
                <p key={b.id} className="rounded-xl border border-[var(--border)] p-3 text-sm text-[var(--dim)]">
                  {whenLabel(b.startsAtMs)} — {b.serviceLabel} — {b.customerName} —{" "}
                  {b.status === "cancelled" ? `geannuleerd${b.cancelledBy === "business" ? " door jou" : " door de klant"}` : "afgelopen"}
                </p>
              ))}
            </div>
          </details>
        )}
      </section>

      <section aria-label="Geblokkeerde periodes">
        <h4 className="flex items-center gap-2 text-lg font-extrabold text-[var(--text)]">
          <Ban size={20} aria-hidden className="text-[var(--accent)]" /> Blokkeer je agenda
        </h4>
        <p className="mt-1 text-sm text-[var(--dim)]">Voor verlof, een privédag of momenten die telefonisch volzet zijn. In een geblokkeerde periode kan niemand boeken.</p>
        <div className="mt-3 grid gap-2">
          {data.blocked
            .filter((b) => b.endsAtMs >= now)
            .map((b) => (
              <div key={b.id} className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <p className="text-sm text-[var(--text)]">
                  <strong>{whenLabel(b.startsAtMs)}</strong> tot <strong>{whenLabel(b.endsAtMs)}</strong>
                  {b.reason ? ` — ${b.reason}` : ""}
                </p>
                <button className="rounded-lg p-2 text-red-600 min-h-9" aria-label="Verwijder geblokkeerde periode" onClick={() => removeBlock.mutate(b.id)} disabled={removeBlock.isPending}>
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            ))}
        </div>
        <div className="mt-3 grid gap-2 rounded-2xl border border-[var(--border)] p-3 sm:grid-cols-4">
          <input type="date" aria-label="Datum van de blokkade" value={block.date} min={todayStr()} onChange={(e) => setBlock({ ...block, date: e.target.value })} className={inputCls} />
          <input type="time" aria-label="Start van de blokkade" value={block.start} onChange={(e) => setBlock({ ...block, start: e.target.value })} className={inputCls} />
          <input type="time" aria-label="Einde van de blokkade" value={block.end} onChange={(e) => setBlock({ ...block, end: e.target.value })} className={inputCls} />
          <input aria-label="Reden (optioneel)" placeholder="Reden (optioneel)" {...FIELDS.addBlockedPeriod.reason} value={block.reason} onChange={(e) => setBlock({ ...block, reason: e.target.value })} className={inputCls} />
        </div>
        <ErrorText error={addBlock.error ?? removeBlock.error} />
        <button className={`${ghostBtn} mt-2`} onClick={() => addBlock.mutate()} disabled={addBlock.isPending || !block.date}>
          <Ban size={16} aria-hidden /> Blokkeer deze periode
        </button>
      </section>

      <section aria-label="Diensten beheren">
        <h4 className="flex items-center gap-2 text-lg font-extrabold text-[var(--text)]">
          <Clock size={20} aria-hidden className="text-[var(--accent)]" /> Diensten
        </h4>
        <div className="mt-3 grid gap-2">
          {data.services.map((s) => (
            <DashboardServiceRow key={s.id} service={s} auth={auth} />
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl border border-dashed border-[var(--border)] p-3">
          <input aria-label="Naam van de nieuwe dienst" placeholder="Nieuwe dienst" {...FIELDS.addService.service.label} value={newService.label} onChange={(e) => setNewService({ ...newService, label: e.target.value })} className="min-w-36 flex-1 rounded-lg border border-[var(--border)] px-2 py-2" />
          <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
            <input type="number" aria-label="Duur in minuten" {...FIELDS.addService.service.durationMin} step={5} value={newService.durationMin} onChange={(e) => setNewService({ ...newService, durationMin: Number(e.target.value) })} className="w-20 rounded-lg border border-[var(--border)] px-2 py-2" />
            min
          </label>
          <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
            €
            <input aria-label="Prijs in euro (leeg = geen prijs)" value={newService.priceStr} inputMode="decimal" placeholder="—" onChange={(e) => setNewService({ ...newService, priceStr: e.target.value })} className="w-20 rounded-lg border border-[var(--border)] px-2 py-2" />
          </label>
          <button className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50 min-h-9" disabled={addService.isPending || !newService.label.trim()} onClick={() => addService.mutate()}>
            <Plus size={14} aria-hidden /> Voeg toe
          </button>
        </div>
        <ErrorText error={addService.error} />
      </section>

      <section aria-label="Openingsuren beheren">
        <h4 className="text-lg font-extrabold text-[var(--text)]">Openingsuren</h4>
        {hours !== null ? (
          <>
            <div className="mt-3">
              <HoursEditor value={hours} onChange={setHours} />
            </div>
            <ErrorText error={saveHours.error} />
            <button className={`${primaryBtn} mt-3`} onClick={() => saveHours.mutate()} disabled={saveHours.isPending}>
              {saveHours.isPending ? "Bewaren…" : "Bewaar openingsuren"}
            </button>
          </>
        ) : (
          <p className="mt-2 text-sm text-[var(--dim)]">Uren laden…</p>
        )}
      </section>

      <section aria-label="Profiel beheren">
        <h4 className="text-lg font-extrabold text-[var(--text)]">Profiel van je zaak</h4>
        {profile && (
          <div className="mt-3 grid gap-3">
            <div>
              <label htmlFor="prof-name" className={labelCls}>Naam</label>
              <input id="prof-name" {...FIELDS.updateBusinessProfile.name} value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label htmlFor="prof-address" className={labelCls}>Adres</label>
              <input id="prof-address" {...FIELDS.updateBusinessProfile.address} value={profile.address} onChange={(e) => setProfile({ ...profile, address: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label htmlFor="prof-blurb" className={labelCls}>Korte omschrijving</label>
              <input id="prof-blurb" {...FIELDS.updateBusinessProfile.blurb} value={profile.blurb} onChange={(e) => setProfile({ ...profile, blurb: e.target.value })} className={inputCls} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="prof-phone" className={labelCls}>Telefoon</label>
                <input id="prof-phone" {...FIELDS.updateBusinessProfile.phone} value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} className={inputCls} inputMode="tel" />
              </div>
              <div>
                <label htmlFor="prof-seats" className={labelCls}>Plaatsen per tijdslot</label>
                <input id="prof-seats" type="number" {...FIELDS.updateBusinessProfile.seats} value={profile.seats} onChange={(e) => setProfile({ ...profile, seats: Number(e.target.value) })} className={inputCls} />
              </div>
            </div>
            <ErrorText error={saveProfile.error} />
            <div>
              <button className={primaryBtn} onClick={() => saveProfile.mutate()} disabled={saveProfile.isPending || profile.name.trim().length < 2}>
                {saveProfile.isPending ? "Bewaren…" : "Bewaar profiel"}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

// --- App ---------------------------------------------------------------------------

const SESSION_KEY = "boekingsapp-lokeren-session";

export function App() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<"klant" | "zaak">("klant");
  const [zaakTab, setZaakTab] = useState<"login" | "register">("login");
  const [confirmed, setConfirmed] = useState<Booking | null>(null);
  const [session, setSession] = useState<Session | null>(() => {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Session;
      return typeof parsed.businessId === "number" && typeof parsed.accessCode === "string" ? parsed : null;
    } catch {
      return null;
    }
  });

  const handleAuth = (b: BizProfile, code: string) => {
    const s = { businessId: b.id, accessCode: code };
    setSession(s);
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    } catch {
      /* opslag niet beschikbaar */
    }
    setView("zaak");
  };

  const logout = () => {
    setSession(null);
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch {
      /* opslag niet beschikbaar */
    }
    void queryClient.removeQueries({ queryKey: ["dashboard"] });
  };

  const handleConfirmed = (b: Booking) => {
    setConfirmed(b);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="min-h-dvh bg-[var(--bg)]">
      <SafeAreaTopScrim />
      <main className="mx-auto w-full max-w-3xl px-4 pb-28 pt-4 sm:pt-6">
        <p className="text-sm font-semibold text-[var(--accent)]">Lokeren · kappers, restaurants en schoonheidssalons</p>
        <h1 className="mt-1 text-3xl font-extrabold tracking-tight text-[var(--text)] sm:text-4xl">
          Boek de eerste vrije plek.
        </h1>

        <div className="mt-4 grid grid-cols-2 gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1.5" role="tablist" aria-label="Hoofdweergave">
          <button
            role="tab"
            aria-selected={view === "klant"}
            onClick={() => setView("klant")}
            className={`flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 font-bold min-h-11 ${
              view === "klant" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--text)]"
            }`}
          >
            <CalendarCheck size={18} aria-hidden /> Ik wil boeken
          </button>
          <button
            role="tab"
            aria-selected={view === "zaak"}
            onClick={() => setView("zaak")}
            className={`flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 font-bold min-h-11 ${
              view === "zaak" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--text)]"
            }`}
          >
            <Store size={18} aria-hidden /> Voor zaken
          </button>
        </div>

        {view === "klant" && (
          <>
            {confirmed && (
              <div className="mt-5 rounded-3xl border-2 border-[var(--accent)] bg-[var(--surface)] p-5" role="status">
                <p className="flex items-center gap-2 text-lg font-extrabold text-[var(--text)]">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]">
                    <Check size={18} aria-hidden />
                  </span>
                  Je boeking staat genoteerd, {confirmed.customerName}!
                </p>
                <p className="mt-2 text-[var(--text)]">
                  {confirmed.serviceLabel} bij <strong>{confirmed.businessName}</strong>
                </p>
                <p className="text-[var(--text)]">{whenLabel(confirmed.startsAtMs)}</p>
                <p className="flex items-center gap-1 text-sm text-[var(--dim)]">
                  <MapPin size={14} aria-hidden /> {confirmed.businessAddress}
                </p>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  Terugvinden of annuleren kan onderaan bij “Mijn boekingen” met je telefoonnummer.
                </p>
                <button className={`${ghostBtn} mt-3`} onClick={() => setConfirmed(null)}>
                  <RotateCcw size={16} aria-hidden /> Boek nog iets
                </button>
              </div>
            )}
            <div className="mt-5">
              <CustomerView onConfirmed={handleConfirmed} />
            </div>
            <MyBookings />
          </>
        )}

        {view === "zaak" && (
          <div className="mt-6">
            {session ? (
              <BusinessDashboard session={session} onLogout={logout} />
            ) : (
              <>
                <div className="mb-5 grid grid-cols-2 gap-2" role="tablist" aria-label="Aanmelden of inloggen">
                  <button
                    role="tab"
                    aria-selected={zaakTab === "register"}
                    onClick={() => setZaakTab("register")}
                    className={`rounded-xl px-3 py-2.5 font-bold min-h-11 ${zaakTab === "register" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"}`}
                  >
                    Zaak aanmelden
                  </button>
                  <button
                    role="tab"
                    aria-selected={zaakTab === "login"}
                    onClick={() => setZaakTab("login")}
                    className={`rounded-xl px-3 py-2.5 font-bold min-h-11 ${zaakTab === "login" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"}`}
                  >
                    Inloggen
                  </button>
                </div>
                {zaakTab === "register" ? (
                  <BusinessRegister onRegistered={handleAuth} />
                ) : (
                  <BusinessLogin onLoggedIn={handleAuth} />
                )}
              </>
            )}
          </div>
        )}
      </main>
      {view === "klant" && <AiChat onConfirmed={handleConfirmed} />}
    </div>
  );
}
