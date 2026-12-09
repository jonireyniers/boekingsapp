import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { api, type ApiResponse } from "./api";
import { kapperImg, restaurantImg, schoonheidImg } from "./assets/images";

type Catalog = ApiResponse<typeof api, "getCatalog">;
type Category = Catalog["categories"][number];
type Template = Category["templates"][number];
type BizOption = ApiResponse<typeof api, "listBusinesses">["businesses"][number];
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

import {
  addDaysStr,
  brusselsToMs,
  centsToEuroInput,
  dateStrOfMs,
  dayChipLabel,
  downloadIcs,
  euroInputToCents,
  fullDateFmt,
  ghostBtn,
  inputCls,
  labelCls,
  parseHmClient,
  priceLabel,
  primaryBtn,
  timeFmt,
  todayStr,
  WEEKDAYS,
  whenLabel,
} from "./lib";
import { BusinessPage } from "./components/BusinessPage";
import { BookingConfirmation } from "./components/Confirmation";
import { ReviewForm } from "./components/ReviewForm";
import { CustomersSection, ReviewsSection, StaffSection, StatsSection, WaitlistSection } from "./components/DashboardExtras";
import { Stars } from "./components/Stars";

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
  const [selectedBiz, setSelectedBiz] = useState<number | null>(null);
  // Finderfilters
  const [city, setCity] = useState("");
  const [maxPriceStr, setMaxPriceStr] = useState("");
  const [minRating, setMinRating] = useState(0);
  const [onlyFirstFree, setOnlyFirstFree] = useState(false);
  const [sort, setSort] = useState<"earliest" | "rated">("earliest");

  const catalog = useQuery({ queryKey: ["catalog"], queryFn: () => api.getCatalog({}) });
  const categories = catalog.data?.categories ?? [];
  const cities = catalog.data?.cities ?? [];
  const category: Category | undefined = categories.find((c) => c.id === categoryId) ?? categories[0];
  const templateId = category ? (templateByCat[category.id] ?? category.templates[0]?.id ?? "") : "";
  const template: Template | undefined = category?.templates.find((t) => t.id === templateId);

  const earliest = useQuery({
    queryKey: ["earliest", category?.id, templateId],
    queryFn: () => api.findEarliest({ category: category!.id as Category["id"], templateId }),
    enabled: !!category && !!templateId && (category?.businessCount ?? 0) > 0,
  });
  const maxPriceCents = euroInputToCents(maxPriceStr);
  const businesses = useQuery({
    queryKey: ["businesses", category?.id, templateId, city, maxPriceCents, minRating, onlyFirstFree],
    queryFn: () =>
      api.listBusinesses({
        category: category!.id as Category["id"],
        templateId: templateId || undefined,
        city: city || undefined,
        maxPriceCents: maxPriceCents ?? undefined,
        minRating: minRating > 0 ? minRating : undefined,
        onlyFirstFree: onlyFirstFree || undefined,
      }),
    enabled: !!category,
  });
  const listed = [...(businesses.data?.businesses ?? [])];
  if (sort === "rated") {
    listed.sort(
      (a, b) =>
        (b.ratingAvg ?? -1) - (a.ratingAvg ?? -1) ||
        (a.nextSlotMs ?? Number.MAX_SAFE_INTEGER) - (b.nextSlotMs ?? Number.MAX_SAFE_INTEGER),
    );
  }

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
        <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">De eerste vrije plek bij jou in de buurt, zonder rondbellen.</h2>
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
            <p className="font-semibold">Er is nog geen {category?.label.toLowerCase()} aangesloten in jouw buurt.</p>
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
                name="name" required minLength={1} maxLength={80}
                aria-label="Jouw naam"
                placeholder="Jouw naam"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="rounded-xl border border-[#d8e2d8] px-3 py-2.5 text-base"
              />
              <input
                name="phone" required minLength={6} maxLength={24}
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

      {/* Zakenlijst met filters */}
      {selectedBiz !== null ? (
        <div className="mt-8">
          <BusinessPage
            businessId={selectedBiz}
            initialServiceId={
              (businesses.data?.businesses ?? [])
                .find((b) => b.id === selectedBiz)
                ?.services.find((s) => s.templateId === templateId)?.id
            }
            customerName={name}
            customerPhone={phone}
            onConfirmed={onConfirmed}
            onBack={() => setSelectedBiz(null)}
          />
        </div>
      ) : (
        <section aria-label="Zaken in de buurt" className="mt-8">
          <h3 className="text-xl font-extrabold tracking-tight text-[var(--text)]">
            {category ? `${category.label}s in de buurt` : "Zaken in de buurt"}
          </h3>
          {category && <p className="text-sm text-[var(--dim)]">{category.tagline}</p>}

          <div className="mt-3 grid gap-2 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label htmlFor="filter-city" className={labelCls}>
                Gemeente
              </label>
              <select id="filter-city" value={city} onChange={(e) => setCity(e.target.value)} className={inputCls}>
                <option value="">Alle gemeenten</option>
                {cities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="filter-price" className={labelCls}>
                Maximumprijs (€)
              </label>
              <input
                id="filter-price"
                inputMode="decimal"
                placeholder="Bijv. 30"
                value={maxPriceStr}
                onChange={(e) => setMaxPriceStr(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="filter-rating" className={labelCls}>
                Minimumscore
              </label>
              <select
                id="filter-rating"
                value={minRating}
                onChange={(e) => setMinRating(Number(e.target.value))}
                className={inputCls}
              >
                <option value={0}>Alle scores</option>
                <option value={3}>3 sterren of meer</option>
                <option value={4}>4 sterren of meer</option>
                <option value={4.5}>4,5 sterren of meer</option>
              </select>
            </div>
            <div>
              <label htmlFor="filter-sort" className={labelCls}>
                Sortering
              </label>
              <select
                id="filter-sort"
                value={sort}
                onChange={(e) => setSort(e.target.value as "earliest" | "rated")}
                className={inputCls}
              >
                <option value="earliest">Eerst vrij</option>
                <option value="rated">Best beoordeeld</option>
              </select>
            </div>
            <label className="flex min-h-11 items-center gap-2 self-end pb-1 text-sm font-semibold text-[var(--text)]">
              <input
                type="checkbox"
                checked={onlyFirstFree}
                onChange={(e) => setOnlyFirstFree(e.target.checked)}
                className="h-5 w-5"
              />
              Alleen eerst vrij
            </label>
            {(city || maxPriceStr || minRating > 0 || onlyFirstFree) && (
              <button
                className={ghostBtn}
                onClick={() => {
                  setCity("");
                  setMaxPriceStr("");
                  setMinRating(0);
                  setOnlyFirstFree(false);
                }}
              >
                Wis filters
              </button>
            )}
          </div>

          <div className="mt-4 grid gap-4">
            {listed.length === 0 && !businesses.isLoading && (
              <p className="rounded-2xl border border-dashed border-[var(--border)] p-5 text-center text-[var(--dim)]">
                Geen zaken gevonden met deze filters. Ben jij een zaak in de buurt? Meld je gratis aan via het
                tabblad “Voor zaken”.
              </p>
            )}
            {businesses.isLoading && <p className="text-sm text-[var(--dim)]">Zaken laden…</p>}
            {listed.map((biz) => (
              <BusinessCard key={biz.id} biz={biz} onOpen={() => setSelectedBiz(biz.id)} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function BusinessCard({ biz, onOpen }: { biz: BizOption; onOpen: () => void }) {
  const minPrice = biz.services.reduce<number | null>((acc, s) => {
    if (s.priceCents === null) return acc;
    return acc === null ? s.priceCents : Math.min(acc, s.priceCents);
  }, null);
  return (
    <article className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-lg font-bold text-[var(--text)]">{biz.name}</h4>
          <p className="flex items-center gap-1 text-sm text-[var(--dim)]">
            <MapPin size={14} aria-hidden /> {biz.address}
            {biz.postcode ? `, ${biz.postcode}` : ""} {biz.city}
          </p>
          {biz.blurb && <p className="mt-1 text-sm text-[var(--dim)]">{biz.blurb}</p>}
          <p className="mt-2 flex flex-wrap items-center gap-2">
            <Stars rating={biz.ratingAvg} />
            <span className="text-sm text-[var(--dim)]">
              {biz.reviewCount > 0
                ? `${biz.reviewCount} ${biz.reviewCount === 1 ? "beoordeling" : "beoordelingen"}`
                : "Nog geen beoordelingen"}
            </span>
          </p>
          {minPrice !== null && (
            <p className="mt-1 text-sm font-semibold text-[var(--text)]">Vanaf {priceLabel(minPrice)}</p>
          )}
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
      <button className={`${ghostBtn} mt-3 w-full`} onClick={onOpen}>
        Bekijk vrije tijden en boek
      </button>
    </article>
  );
}


// --- AI-boekingsassistent -------------------------------------------------------

function AiChat({ onConfirmed }: { onConfirmed: (b: Booking) => void }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [state, setState] = useState<AiState>({ category: null, templateId: null, timing: null, name: null, afterMin: null, beforeMin: null, manage: null, refCode: null, managePhone: null, manageTarget: null, pendingReschedule: null });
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
      setState({ category: null, templateId: null, timing: null, name: null, afterMin: null, beforeMin: null, manage: null, refCode: null, managePhone: null, manageTarget: null, pendingReschedule: null });
      onConfirmed(r.booking);
    },
    onError: (e) => setBookError(e instanceof Error ? e.message : "Boeken is niet gelukt."),
  });

  const restart = () => {
    setMessages([]);
    setState({ category: null, templateId: null, timing: null, name: null, afterMin: null, beforeMin: null, manage: null, refCode: null, managePhone: null, manageTarget: null, pendingReschedule: null });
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
            eerste vrije plek bij een aangesloten zaak in de buurt.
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
                name="name" required minLength={1} maxLength={80}
                aria-label="Jouw naam"
                placeholder="Jouw naam"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputCls}
              />
              <input
                name="phone" required minLength={6} maxLength={24}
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

function MyBookingCard({
  booking,
  phone,
  onCancelled,
}: {
  booking: Booking;
  phone: string;
  onCancelled?: () => void;
}) {
  const queryClient = useQueryClient();
  const now = Date.now();
  const isPast = booking.status === "confirmed" && booking.startsAtMs + booking.durationMin * 60_000 <= now;
  const isUpcoming = booking.status === "confirmed" && booking.startsAtMs >= now;
  // Annuleringsbeleid van de zaak (cancelHours) voor de juiste melding.
  const biz = useQuery({
    queryKey: ["business", booking.businessId],
    queryFn: () => api.getBusiness({ businessId: booking.businessId }),
    enabled: isUpcoming,
  });
  const cancelHours = biz.data?.business.cancelHours;
  const cancel = useMutation({
    mutationFn: async () => await api.cancelMyBooking({ id: booking.id, phone }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["myBookings"] });
      void queryClient.invalidateQueries({ queryKey: ["bookingByRef"] });
      onCancelled?.();
    },
  });

  // Afspraak verzetten: nieuwe dag + tijd kiezen uit de vrije slots
  // (zelfde dienst; dezelfde medewerker als die vaststond).
  const [rescheduling, setRescheduling] = useState(false);
  const [resDate, setResDate] = useState(dateStrOfMs(booking.startsAtMs));
  const [resSlotMs, setResSlotMs] = useState<number | null>(null);
  const [resSuccess, setResSuccess] = useState(false);
  const resSlots = useQuery({
    queryKey: ["slots", booking.businessId, booking.serviceId, resDate, booking.staffId ?? null],
    queryFn: () =>
      api.getSlots({
        businessId: booking.businessId,
        serviceId: booking.serviceId!,
        date: resDate,
        staffId: booking.staffId ?? undefined,
      }),
    enabled: rescheduling && booking.serviceId !== null,
  });
  const reschedule = useMutation({
    mutationFn: async (startsAtMs: number) =>
      await api.rescheduleBooking({ bookingId: booking.id, phone, startsAtMs }),
    onSuccess: () => {
      setResSlotMs(null);
      setRescheduling(false);
      setResSuccess(true);
      void queryClient.invalidateQueries({ queryKey: ["myBookings"] });
      void queryClient.invalidateQueries({ queryKey: ["bookingByRef"] });
    },
  });

  return (
    <div
      className={`rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 ${booking.status === "cancelled" ? "opacity-70" : ""}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-bold text-[var(--text)]">{whenLabel(booking.startsAtMs)}</p>
          <p className="text-sm text-[var(--dim)]">
            {booking.serviceLabel} bij {booking.businessName}
            {priceLabel(booking.priceCents) ? ` \u00b7 ${priceLabel(booking.priceCents)}` : ""}
          </p>
          <p className="flex items-center gap-1 text-sm text-[var(--dim)]">
            <MapPin size={14} aria-hidden /> {booking.businessAddress}
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Referentiecode:{" "}
            <strong className="tracking-wider text-[var(--text)]">{booking.referenceCode ?? "\u2014"}</strong>
            {booking.staffName ? ` \u00b7 Medewerker: ${booking.staffName}` : ""}
          </p>
          <p className="text-sm text-[var(--dim)]">
            {booking.status === "cancelled"
              ? booking.cancelledBy === "business"
                ? "Geannuleerd door de zaak"
                : "Geannuleerd door jou"
              : isPast
                ? "Afgelopen"
                : "Bevestigd"}
          </p>
        </div>
        {isUpcoming && (
          <div className="flex shrink-0 flex-col gap-2">
            <button
              className="rounded-xl border border-red-300 px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50 dark:border-red-800 dark:text-red-400 min-h-9"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
            >
              Annuleer
            </button>
            {booking.serviceId !== null && (
              <button
                className="rounded-xl border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)] disabled:opacity-50 min-h-9"
                disabled={reschedule.isPending}
                onClick={() => setRescheduling((v) => !v)}
              >
                {rescheduling ? "Sluiten" : "Verzetten"}
              </button>
            )}
          </div>
        )}
      </div>
      {resSuccess && (
        <p className="mt-2 text-sm font-semibold text-[var(--accent)]">Je afspraak is verzet.</p>
      )}
      {isUpcoming && rescheduling && (
        <div className="mt-3 rounded-2xl border border-[var(--border)] p-3">
          <p className="text-sm font-semibold text-[var(--text)]">
            Kies een nieuwe dag en tijd{booking.staffName ? ` — je blijft bij ${booking.staffName}` : ""}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Kies een nieuwe dag">
            {Array.from({ length: 14 }, (_, i) => {
              const ds = addDaysStr(todayStr(), i);
              return (
                <button
                  key={ds}
                  onClick={() => {
                    setResDate(ds);
                    setResSlotMs(null);
                  }}
                  aria-pressed={resDate === ds}
                  className={`rounded-full px-3 py-2 text-sm font-semibold min-h-9 ${
                    resDate === ds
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
            {resSlots.isLoading && <p className="col-span-full text-sm text-[var(--dim)]">Tijden laden…</p>}
            {!resSlots.isLoading &&
              (resSlots.data?.slots ?? []).every((s) => s.freeSeats <= 0) && (
                <p className="col-span-full text-sm text-[var(--dim)]">
                  Geen vrije plekken op deze dag. Kies een andere dag.
                </p>
              )}
            {(resSlots.data?.slots ?? []).map((slot) => (
              <button
                key={slot.startsAtMs}
                disabled={slot.freeSeats <= 0 || reschedule.isPending}
                onClick={() => setResSlotMs(slot.startsAtMs)}
                aria-pressed={resSlotMs === slot.startsAtMs}
                className={`rounded-xl border px-2 py-2.5 text-center disabled:opacity-40 ${
                  resSlotMs === slot.startsAtMs
                    ? "border-[var(--accent)] ring-1 ring-[var(--accent)]"
                    : "border-[var(--border)]"
                }`}
              >
                <span className="block font-bold text-[var(--text)]">{timeFmt.format(new Date(slot.startsAtMs))}</span>
                <span className="block text-xs text-[var(--dim)]">
                  {slot.freeSeats <= 0 ? "Volzet" : "Vrij"}
                </span>
              </button>
            ))}
          </div>
          <ErrorText error={resSlots.error ?? reschedule.error} />
          <button
            className={`${primaryBtn} mt-3 w-full`}
            disabled={resSlotMs === null || reschedule.isPending}
            onClick={() => resSlotMs !== null && reschedule.mutate(resSlotMs)}
          >
            {reschedule.isPending
              ? "Bezig…"
              : resSlotMs !== null
                ? `Verzet naar ${whenLabel(resSlotMs)}`
                : "Kies eerst een tijdstip"}
          </button>
        </div>
      )}
      {isUpcoming && (
        <p className="mt-2 text-xs text-[var(--dim)]">
          {cancelHours !== undefined
            ? `Gratis annuleren tot ${cancelHours} uur vooraf. Daarna neemt de server de annulering niet meer aan \u2014 neem dan contact op met de zaak.`
            : "Gratis annuleren kan tot een aantal uur vooraf (beleid van de zaak)."}
        </p>
      )}
      {isUpcoming && (
        <button className={`${ghostBtn} mt-2`} onClick={() => downloadIcs(booking)}>
          Voeg toe aan agenda (.ics)
        </button>
      )}
      {isPast && !booking.hasReview && booking.referenceCode && (
        <ReviewForm referenceCode={booking.referenceCode} />
      )}
      {isPast && booking.hasReview && (
        <p className="mt-2 text-sm font-semibold text-[var(--accent)]">Je hebt deze boeking al beoordeeld. Bedankt!</p>
      )}
      <ErrorText error={cancel.error} />
    </div>
  );
}

function MyBookings() {
  const [phone, setPhone] = useState("");
  const [searchedPhone, setSearchedPhone] = useState("");
  const [refCode, setRefCode] = useState("");
  const [searchedRef, setSearchedRef] = useState("");
  const bookings = useQuery({
    queryKey: ["myBookings", searchedPhone],
    queryFn: () => api.myBookings({ phone: searchedPhone }),
    enabled: searchedPhone.length >= 6,
  });
  const byRef = useQuery({
    queryKey: ["bookingByRef", searchedRef],
    queryFn: () => api.getBookingByRef({ referenceCode: searchedRef }),
    enabled: searchedRef.length >= 1,
    retry: false,
  });
  const now = Date.now();
  const upcoming = (bookings.data?.bookings ?? []).filter((b) => b.status === "confirmed" && b.startsAtMs >= now);
  const past = (bookings.data?.bookings ?? []).filter((b) => !(b.status === "confirmed" && b.startsAtMs >= now));

  return (
    <section aria-label="Mijn boekingen" id="mijn-boekingen" className="mt-10">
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
          name="phone" required minLength={6} maxLength={24}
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
          <MyBookingCard key={b.id} booking={b} phone={searchedPhone} />
        ))}
        {past.map((b) => (
          <MyBookingCard key={b.id} booking={b} phone={searchedPhone} />
        ))}
      </div>

      <h4 className="mt-8 text-lg font-extrabold text-[var(--text)]">Boeking opzoeken met referentiecode</h4>
      <p className="text-sm text-[var(--dim)]">
        Heb je je referentiecode uit de bevestiging? Zoek je boeking hier op om ze in je agenda te zetten of te annuleren.
      </p>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSearchedRef(refCode.trim().toUpperCase());
        }}
      >
        <input
          aria-label="Referentiecode van je boeking"
          placeholder="Bijv. K7X2PQ"
          maxLength={20}
          value={refCode}
          onChange={(e) => setRefCode(e.target.value.toUpperCase())}
          className={`${inputCls} uppercase tracking-widest`}
        />
        <button type="submit" className={primaryBtn} disabled={!refCode.trim()}>
          Zoek
        </button>
      </form>
      <ErrorText error={byRef.error} />
      {byRef.data?.booking && (
        <div className="mt-3">
          <MyBookingCard booking={byRef.data.booking} phone={byRef.data.booking.customerPhone} />
        </div>
      )}
    </section>
  );
}


// --- Voor zaken ------------------------------------------------------------------

interface HourRow {
  weekday: number;
  open: string;
  close: string;
  breakStart: string | null;
  breakEnd: string | null;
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
                onClick={() => onChange([...value, { weekday: wd, open: "09:00", close: "18:00", breakStart: null, breakEnd: null }])}
              >
                <Plus size={14} aria-hidden /> Uren toevoegen
              </button>
            </div>
            {rows.length === 0 && <p className="mt-1 text-sm text-[var(--dim)]">Gesloten</p>}
            {rows.map((row, i) => {
              const idx = value.indexOf(row);
              const hasBreak = row.breakStart !== null && row.breakEnd !== null;
              return (
                <div key={i} className="mt-2 grid gap-2">
                  <div className="flex items-center gap-2">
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
                  <label className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
                    <input
                      type="checkbox"
                      checked={hasBreak}
                      onChange={(e) =>
                        onChange(
                          value.map((h, j) =>
                            j === idx
                              ? e.target.checked
                                ? { ...h, breakStart: "12:00", breakEnd: "13:00" }
                                : { ...h, breakStart: null, breakEnd: null }
                              : h,
                          ),
                        )
                      }
                      className="h-5 w-5"
                    />
                    Pauze op deze dag
                  </label>
                  {hasBreak && (
                    <div className="flex items-center gap-2">
                      <input
                        type="time"
                        aria-label={`Begin van de pauze op ${WEEKDAYS[wd]}`}
                        value={row.breakStart ?? ""}
                        onChange={(e) =>
                          onChange(value.map((h, j) => (j === idx ? { ...h, breakStart: e.target.value } : h)))
                        }
                        className={inputCls}
                      />
                      <span className="text-[var(--dim)]">tot</span>
                      <input
                        type="time"
                        aria-label={`Einde van de pauze op ${WEEKDAYS[wd]}`}
                        value={row.breakEnd ?? ""}
                        onChange={(e) =>
                          onChange(value.map((h, j) => (j === idx ? { ...h, breakEnd: e.target.value } : h)))
                        }
                        className={inputCls}
                      />
                    </div>
                  )}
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
  const [city, setCity] = useState("");
  const [postcode, setPostcode] = useState("");
  const [cancelHours, setCancelHours] = useState(24);
  const [bufferMin, setBufferMin] = useState(0);
  const [blurb, setBlurb] = useState("");
  const [contactName, setContactName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [seats, setSeats] = useState(2);
  const [accessCode, setAccessCode] = useState("");
  const [accessCode2, setAccessCode2] = useState("");
  const [drafts, setDrafts] = useState<DraftService[]>([]);
  const [hours, setHours] = useState<HourRow[]>([
    { weekday: 1, open: "09:00", close: "18:00", breakStart: null, breakEnd: null },
    { weekday: 2, open: "09:00", close: "18:00", breakStart: null, breakEnd: null },
    { weekday: 3, open: "09:00", close: "18:00", breakStart: null, breakEnd: null },
    { weekday: 4, open: "09:00", close: "18:00", breakStart: null, breakEnd: null },
    { weekday: 5, open: "09:00", close: "18:00", breakStart: null, breakEnd: null },
    { weekday: 6, open: "09:00", close: "17:00", breakStart: null, breakEnd: null },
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
        city: city.trim(),
        postcode: postcode.trim() || undefined,
        cancelHours,
        bufferMin,
        blurb: blurb.trim() || undefined,
        contactName: contactName.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
        seats,
        accessCode,
        services,
        hours: hours.map((h) => ({
          weekday: h.weekday,
          open: h.open,
          close: h.close,
          ...(h.breakStart && h.breakEnd ? { breakStart: h.breakStart, breakEnd: h.breakEnd } : {}),
        })),
      });
    },
    onSuccess: (r) => onRegistered(r.business, accessCode),
    onError: (e) => setFormError(e instanceof Error ? e.message : "Aanmelden is niet gelukt."),
  });

  const submit = () => {
    setFormError(null);
    if (name.trim().length < 2) return setFormError("Vul de naam van je zaak in.");
    if (address.trim().length < 4) return setFormError("Vul het adres van je zaak in (straat + nummer).");
    if (city.trim().length < 2) return setFormError("Vul de gemeente van je zaak in.");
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
          <input id="reg-name" name="name" required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Bijv. Kapsalon Voorbeeld" />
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
          <input id="reg-address" name="address" required minLength={4} maxLength={120} value={address} onChange={(e) => setAddress(e.target.value)} className={inputCls} placeholder="Straat + nummer, 9000 Gent" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="reg-city" className={labelCls}>Gemeente</label>
            <input id="reg-city" name="city" required minLength={2} maxLength={80} value={city} onChange={(e) => setCity(e.target.value)} className={inputCls} placeholder="Bijv. Gent" />
          </div>
          <div>
            <label htmlFor="reg-postcode" className={labelCls}>Postcode (optioneel)</label>
            <input id="reg-postcode" name="postcode" maxLength={10} value={postcode} onChange={(e) => setPostcode(e.target.value)} className={inputCls} placeholder="Bijv. 9000" />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="reg-cancel" className={labelCls}>Gratis annuleren tot (uren vooraf)</label>
            <input id="reg-cancel" type="number" name="cancelHours" min={0} max={168} value={cancelHours} onChange={(e) => setCancelHours(Number(e.target.value))} className={inputCls} />
          </div>
          <div>
            <label htmlFor="reg-buffer" className={labelCls}>Standaard buffertijd tussen afspraken (minuten)</label>
            <input id="reg-buffer" type="number" name="bufferMin" min={0} max={60} value={bufferMin} onChange={(e) => setBufferMin(Number(e.target.value))} className={inputCls} />
          </div>
        </div>
        <div>
          <label htmlFor="reg-blurb" className={labelCls}>Korte omschrijving (optioneel)</label>
          <input id="reg-blurb" name="blurb" maxLength={200} value={blurb} onChange={(e) => setBlurb(e.target.value)} className={inputCls} placeholder="Eén zin over je zaak" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="reg-seats" className={labelCls}>Plaatsen per tijdslot (stoelen / tafels / ruimtes)</label>
            <input id="reg-seats" type="number" name="seats" required min={1} max={50} value={seats} onChange={(e) => setSeats(Number(e.target.value))} className={inputCls} />
          </div>
          <div>
            <label htmlFor="reg-phone" className={labelCls}>Telefoon van de zaak (optioneel)</label>
            <input id="reg-phone" name="phone" maxLength={24} value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} inputMode="tel" />
          </div>
        </div>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="text-lg font-extrabold text-[var(--text)]">Contact en toegang</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="reg-contact" className={labelCls}>Jouw naam</label>
            <input id="reg-contact" name="contactName" required minLength={2} maxLength={80} value={contactName} onChange={(e) => setContactName(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor="reg-email" className={labelCls}>E-mailadres (om in te loggen)</label>
            <input id="reg-email" type="email" name="email" required maxLength={120} value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="reg-code" className={labelCls}>Toegangscode (min. 4 tekens)</label>
            <input id="reg-code" type="password" name="accessCode" required minLength={4} maxLength={64} value={accessCode} onChange={(e) => setAccessCode(e.target.value)} className={inputCls} autoComplete="new-password" />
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
                name="label" required minLength={1} maxLength={80}
                value={d.label}
                onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                className="min-w-36 flex-1 rounded-lg border border-[var(--border)] px-2 py-2"
              />
              <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
                <input
                  type="number"
                  aria-label="Duur in minuten"
                  name="durationMin" required min={10} max={480}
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
        <input id="login-email" type="email" name="email" required maxLength={120} value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} autoComplete="username" />
      </div>
      <div>
        <label htmlFor="login-code" className={labelCls}>Toegangscode</label>
        <input id="login-code" type="password" name="accessCode" required minLength={1} maxLength={64} value={code} onChange={(e) => setCode(e.target.value)} className={inputCls} autoComplete="current-password" />
      </div>
      <ErrorText error={login.error} />
      <button type="submit" className={primaryBtn} disabled={login.isPending || !email.trim() || !code}>
        <LogIn size={18} aria-hidden /> {login.isPending ? "Bezig…" : "Log in op mijn zaak"}
      </button>
    </form>
  );
}

// --- Dashboard voor zaken ---------------------------------------------------------


type Session = { businessId: number; accessCode: string };

function DashboardServiceRow({
  service,
  auth,
  staff,
}: {
  service: Dashboard["services"][number];
  auth: Session;
  staff: Dashboard["staff"];
}) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState(service.label);
  const [durationMin, setDurationMin] = useState(service.durationMin);
  const [priceStr, setPriceStr] = useState(centsToEuroInput(service.priceCents));
  const [bufferStr, setBufferStr] = useState(service.bufferMin === null ? "" : String(service.bufferMin));
  const [staffIds, setStaffIds] = useState<number[]>(service.staffIds);
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  const update = useMutation({
    mutationFn: async () =>
      await api.updateService({
        ...auth,
        serviceId: service.id,
        label: label.trim(),
        durationMin,
        priceCents: euroInputToCents(priceStr),
        bufferMin: bufferStr.trim() === "" ? null : Math.max(0, Math.min(60, Number(bufferStr) || 0)),
        staffIds,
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
        <input aria-label="Naam van de dienst" name="label" minLength={1} maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} className="min-w-36 flex-1 rounded-lg border border-[var(--border)] px-2 py-2" />
        <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
          <input type="number" aria-label="Duur in minuten" name="durationMin" min={10} max={480} step={5} value={durationMin} onChange={(e) => setDurationMin(Number(e.target.value))} className="w-20 rounded-lg border border-[var(--border)] px-2 py-2" />
          min
        </label>
        <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
          €
          <input aria-label="Prijs in euro (leeg = geen prijs)" value={priceStr} inputMode="decimal" placeholder="—" onChange={(e) => setPriceStr(e.target.value)} className="w-20 rounded-lg border border-[var(--border)] px-2 py-2" />
        </label>
        <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
          <input
            type="number"
            aria-label="Buffertijd in minuten (leeg = standaard van de zaak)"
            min={0}
            max={60}
            value={bufferStr}
            placeholder="buffer"
            onChange={(e) => setBufferStr(e.target.value)}
            className="w-20 rounded-lg border border-[var(--border)] px-2 py-2"
          />
          min buffer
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
      {staff.length > 0 && (
        <fieldset className="mt-2">
          <legend className="text-sm font-semibold text-[var(--text)]">
            Medewerkers voor deze dienst (niets aangevinkt = iedereen)
          </legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {staff.map((m) => (
              <label
                key={m.id}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-semibold min-h-9 ${
                  staffIds.includes(m.id)
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                    : "border-[var(--border)] text-[var(--text)]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={staffIds.includes(m.id)}
                  onChange={(e) =>
                    setStaffIds(
                      e.target.checked ? [...staffIds, m.id] : staffIds.filter((id) => id !== m.id),
                    )
                  }
                  className="h-4 w-4"
                />
                {m.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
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

  const [profile, setProfile] = useState<{
    name: string;
    address: string;
    city: string;
    postcode: string;
    cancelHours: number;
    bufferMin: number;
    blurb: string;
    phone: string;
    seats: number;
  } | null>(null);
  const [hours, setHours] = useState<HourRow[] | null>(null);
  const [newService, setNewService] = useState({ label: "", durationMin: 30, priceStr: "", bufferStr: "" });
  const [newServiceStaff, setNewServiceStaff] = useState<number[]>([]);
  const [block, setBlock] = useState({ date: todayStr(), start: "00:00", end: "23:59", reason: "" });
  const [closure, setClosure] = useState({ start: todayStr(), end: todayStr(), reason: "" });

  useEffect(() => {
    if (dash.data && profile === null) {
      const b = dash.data.business;
      setProfile({
        name: b.name,
        address: b.address,
        city: b.city,
        postcode: b.postcode ?? "",
        cancelHours: b.cancelHours,
        bufferMin: b.bufferMin,
        blurb: b.blurb,
        phone: b.phone ?? "",
        seats: b.seats,
      });
      setHours(
        dash.data.hours.map((h) => ({
          weekday: h.weekday,
          open: h.open,
          close: h.close,
          breakStart: h.breakStart,
          breakEnd: h.breakEnd,
        })),
      );
    }
  }, [dash.data, profile]);

  const saveProfile = useMutation({
    mutationFn: async () => {
      if (!profile) throw new Error("Profiel is nog niet geladen.");
      return await api.updateBusinessProfile({
        ...auth,
        name: profile.name.trim(),
        address: profile.address.trim(),
        city: profile.city.trim(),
        postcode: profile.postcode.trim() ? profile.postcode.trim() : null,
        cancelHours: profile.cancelHours,
        bufferMin: profile.bufferMin,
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
    mutationFn: async () =>
      await api.updateOpeningHours({
        ...auth,
        hours: (hours ?? []).map((h) => ({
          weekday: h.weekday,
          open: h.open,
          close: h.close,
          ...(h.breakStart && h.breakEnd ? { breakStart: h.breakStart, breakEnd: h.breakEnd } : {}),
        })),
      }),
    onSuccess: invalidate,
  });
  const addService = useMutation({
    mutationFn: async () =>
      await api.addService({
        ...auth,
        service: {
          label: newService.label.trim(),
          durationMin: newService.durationMin,
          priceCents: euroInputToCents(newService.priceStr),
          bufferMin: newService.bufferStr.trim() === "" ? null : Math.max(0, Math.min(60, Number(newService.bufferStr) || 0)),
        },
        staffIds: newServiceStaff,
      }),
    onSuccess: () => {
      setNewService({ label: "", durationMin: 30, priceStr: "", bufferStr: "" });
      setNewServiceStaff([]);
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
  const addClosure = useMutation({
    mutationFn: async () =>
      await api.addBusinessClosure({
        ...auth,
        startDate: closure.start,
        endDate: closure.end,
        reason: closure.reason.trim() || undefined,
      }),
    onSuccess: invalidate,
  });
  const removeClosure = useMutation({
    mutationFn: async (closureId: number) => await api.removeBusinessClosure({ ...auth, closureId }),
    onSuccess: invalidate,
  });
  const cancelBooking = useMutation({
    mutationFn: async (bookingId: number) => await api.cancelBusinessBooking({ ...auth, bookingId }),
    onSuccess: invalidate,
  });
  const markNoShow = useMutation({
    mutationFn: async (args: { bookingId: number; noShow: boolean }) =>
      await api.markNoShow({ ...auth, bookingId: args.bookingId, noShow: args.noShow }),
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
            <MapPin size={14} aria-hidden /> {biz.address}
            {biz.postcode ? `, ${biz.postcode}` : ""} {biz.city} · {biz.email}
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
                  {b.staffName ? ` · ${b.staffName}` : ""}
                </p>
                {b.referenceCode && (
                  <p className="text-sm text-[var(--dim)]">
                    Ref: <strong className="tracking-wider text-[var(--text)]">{b.referenceCode}</strong>
                    {b.hasReview ? " · beoordeeld" : ""}
                  </p>
                )}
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
        <ErrorText error={cancelBooking.error ?? markNoShow.error} />
        {other.length > 0 && (
          <details className="mt-3">
            <summary className="cursor-pointer py-2 font-semibold text-[var(--text)]">Afgelopen en geannuleerd ({other.length})</summary>
            <div className="mt-2 grid gap-2">
              {other.map((b) => (
                <div key={b.id} className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] p-3 text-sm text-[var(--dim)]">
                  <p>
                    {whenLabel(b.startsAtMs)} — {b.serviceLabel} — {b.customerName}
                    {b.staffName ? ` (${b.staffName})` : ""} —{" "}
                    {b.status === "cancelled" ? `geannuleerd${b.cancelledBy === "business" ? " door jou" : " door de klant"}` : "afgelopen"}
                    {b.noShow ? " · no-show" : ""}
                    {b.referenceCode ? ` · ref ${b.referenceCode}` : ""}
                  </p>
                  {b.status === "confirmed" && !b.noShow && (
                    <button
                      className="shrink-0 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)] disabled:opacity-50 min-h-9"
                      disabled={markNoShow.isPending}
                      onClick={() => markNoShow.mutate({ bookingId: b.id, noShow: true })}
                      title="Markeer dat deze klant niet is komen opdagen"
                    >
                      No-show
                    </button>
                  )}
                </div>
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
          <input aria-label="Reden (optioneel)" placeholder="Reden (optioneel)" name="reason" maxLength={120} value={block.reason} onChange={(e) => setBlock({ ...block, reason: e.target.value })} className={inputCls} />
        </div>
        <ErrorText error={addBlock.error ?? removeBlock.error} />
        <button className={`${ghostBtn} mt-2`} onClick={() => addBlock.mutate()} disabled={addBlock.isPending || !block.date}>
          <Ban size={16} aria-hidden /> Blokkeer deze periode
        </button>
      </section>

      <section aria-label="Sluitingsdagen">
        <h4 className="flex items-center gap-2 text-lg font-extrabold text-[var(--text)]">
          <Ban size={20} aria-hidden className="text-[var(--accent)]" /> Sluitingsdagen en vakantie
        </h4>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Op een gesloten dag kan niemand boeken — ook “Eerst vrij” en de assistent slaan die dagen over.
        </p>
        <div className="mt-3 grid gap-2">
          {data.closures
            .filter((c) => c.endDate >= todayStr())
            .map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <p className="text-sm text-[var(--text)]">
                  <strong>
                    Gesloten van {dayChipLabel(c.startDate, -1)} tot en met {dayChipLabel(c.endDate, -1)}
                  </strong>
                  {c.reason ? ` — ${c.reason}` : ""}
                </p>
                <button className="rounded-lg p-2 text-red-600 min-h-9" aria-label="Verwijder sluitingsperiode" onClick={() => removeClosure.mutate(c.id)} disabled={removeClosure.isPending}>
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            ))}
        </div>
        <div className="mt-3 grid gap-2 rounded-2xl border border-[var(--border)] p-3 sm:grid-cols-3">
          <input type="date" aria-label="Startdatum van de sluiting" value={closure.start} min={todayStr()} onChange={(e) => setClosure({ ...closure, start: e.target.value })} className={inputCls} />
          <input type="date" aria-label="Einddatum van de sluiting" value={closure.end} min={closure.start} onChange={(e) => setClosure({ ...closure, end: e.target.value })} className={inputCls} />
          <input aria-label="Reden (optioneel)" placeholder="Reden, bv. Vakantie" name="reason" maxLength={120} value={closure.reason} onChange={(e) => setClosure({ ...closure, reason: e.target.value })} className={inputCls} />
        </div>
        <ErrorText error={addClosure.error ?? removeClosure.error} />
        <button className={`${ghostBtn} mt-2`} onClick={() => addClosure.mutate()} disabled={addClosure.isPending || !closure.start || !closure.end}>
          <Ban size={16} aria-hidden /> Sluit deze dagen
        </button>
      </section>

      <WaitlistSection auth={auth} />

      <section aria-label="Diensten beheren">
        <h4 className="flex items-center gap-2 text-lg font-extrabold text-[var(--text)]">
          <Clock size={20} aria-hidden className="text-[var(--accent)]" /> Diensten
        </h4>
        <div className="mt-3 grid gap-2">
          {data.services.map((s) => (
            <DashboardServiceRow key={s.id} service={s} auth={auth} staff={data.staff} />
          ))}
        </div>
        <div className="mt-3 grid gap-2 rounded-2xl border border-dashed border-[var(--border)] p-3">
          <div className="flex flex-wrap items-center gap-2">
            <input aria-label="Naam van de nieuwe dienst" placeholder="Nieuwe dienst" name="label" required minLength={1} maxLength={80} value={newService.label} onChange={(e) => setNewService({ ...newService, label: e.target.value })} className="min-w-36 flex-1 rounded-lg border border-[var(--border)] px-2 py-2" />
            <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
              <input type="number" aria-label="Duur in minuten" name="durationMin" required min={10} max={480} step={5} value={newService.durationMin} onChange={(e) => setNewService({ ...newService, durationMin: Number(e.target.value) })} className="w-20 rounded-lg border border-[var(--border)] px-2 py-2" />
              min
            </label>
            <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
              €
              <input aria-label="Prijs in euro (leeg = geen prijs)" value={newService.priceStr} inputMode="decimal" placeholder="—" onChange={(e) => setNewService({ ...newService, priceStr: e.target.value })} className="w-20 rounded-lg border border-[var(--border)] px-2 py-2" />
            </label>
            <label className="flex items-center gap-1 text-sm text-[var(--dim)]">
              <input type="number" aria-label="Buffertijd in minuten (leeg = standaard van de zaak)" min={0} max={60} value={newService.bufferStr} placeholder="buffer" onChange={(e) => setNewService({ ...newService, bufferStr: e.target.value })} className="w-20 rounded-lg border border-[var(--border)] px-2 py-2" />
              min buffer
            </label>
          </div>
          {data.staff.length > 0 && (
            <fieldset>
              <legend className="text-sm font-semibold text-[var(--text)]">
                Medewerkers voor deze dienst (niets aangevinkt = iedereen)
              </legend>
              <div className="mt-1 flex flex-wrap gap-2">
                {data.staff.map((m) => (
                  <label
                    key={m.id}
                    className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-semibold min-h-9 ${
                      newServiceStaff.includes(m.id)
                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                        : "border-[var(--border)] text-[var(--text)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={newServiceStaff.includes(m.id)}
                      onChange={(e) =>
                        setNewServiceStaff(
                          e.target.checked
                            ? [...newServiceStaff, m.id]
                            : newServiceStaff.filter((id) => id !== m.id),
                        )
                      }
                      className="h-4 w-4"
                    />
                    {m.name}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div>
            <button className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50 min-h-9" disabled={addService.isPending || !newService.label.trim()} onClick={() => addService.mutate()}>
              <Plus size={14} aria-hidden /> Voeg toe
            </button>
          </div>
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
              <input id="prof-name" name="name" minLength={2} maxLength={80} value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label htmlFor="prof-address" className={labelCls}>Adres</label>
              <input id="prof-address" name="address" minLength={4} maxLength={120} value={profile.address} onChange={(e) => setProfile({ ...profile, address: e.target.value })} className={inputCls} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="prof-city" className={labelCls}>Gemeente</label>
                <input id="prof-city" name="city" minLength={2} maxLength={80} value={profile.city} onChange={(e) => setProfile({ ...profile, city: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label htmlFor="prof-postcode" className={labelCls}>Postcode</label>
                <input id="prof-postcode" name="postcode" maxLength={10} value={profile.postcode} onChange={(e) => setProfile({ ...profile, postcode: e.target.value })} className={inputCls} />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="prof-cancel" className={labelCls}>Gratis annuleren tot (uren vooraf)</label>
                <input id="prof-cancel" type="number" name="cancelHours" min={0} max={168} value={profile.cancelHours} onChange={(e) => setProfile({ ...profile, cancelHours: Number(e.target.value) })} className={inputCls} />
              </div>
              <div>
                <label htmlFor="prof-buffer" className={labelCls}>Standaard buffertijd (minuten)</label>
                <input id="prof-buffer" type="number" name="bufferMin" min={0} max={60} value={profile.bufferMin} onChange={(e) => setProfile({ ...profile, bufferMin: Number(e.target.value) })} className={inputCls} />
              </div>
            </div>
            <div>
              <label htmlFor="prof-blurb" className={labelCls}>Korte omschrijving</label>
              <input id="prof-blurb" name="blurb" maxLength={200} value={profile.blurb} onChange={(e) => setProfile({ ...profile, blurb: e.target.value })} className={inputCls} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="prof-phone" className={labelCls}>Telefoon</label>
                <input id="prof-phone" name="phone" maxLength={24} value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} className={inputCls} inputMode="tel" />
              </div>
              <div>
                <label htmlFor="prof-seats" className={labelCls}>Plaatsen per tijdslot</label>
                <input id="prof-seats" type="number" name="seats" min={1} max={50} value={profile.seats} onChange={(e) => setProfile({ ...profile, seats: Number(e.target.value) })} className={inputCls} />
              </div>
            </div>
            <ErrorText error={saveProfile.error} />
            <div>
              <button className={primaryBtn} onClick={() => saveProfile.mutate()} disabled={saveProfile.isPending || profile.name.trim().length < 2 || profile.city.trim().length < 2}>
                {saveProfile.isPending ? "Bewaren…" : "Bewaar profiel"}
              </button>
            </div>
          </div>
        )}
      </section>

      <StaffSection auth={auth} staff={data.staff} staffBlocks={data.staffBlocks} />
      <CustomersSection auth={auth} />
      <StatsSection auth={auth} />
      <ReviewsSection businessId={biz.id} />
    </div>
  );
}

// --- App ---------------------------------------------------------------------------

const SESSION_KEY = "boekingsapp-session";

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
      <div />
      <main className="mx-auto w-full max-w-3xl px-4 pb-28 pt-4 sm:pt-6">
        <p className="text-sm font-semibold text-[var(--accent)]">Kappers, restaurants en schoonheidssalons</p>
        <h1 className="mt-1 text-3xl font-extrabold tracking-tight text-[var(--text)] sm:text-4xl">
          Boekingsapp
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
              <BookingConfirmation
                booking={confirmed}
                onBookMore={() => setConfirmed(null)}
                onMyBookings={() => {
                  setConfirmed(null);
                  setTimeout(
                    () => document.getElementById("mijn-boekingen")?.scrollIntoView({ behavior: "smooth" }),
                    50,
                  );
                }}
              />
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
      <footer className="mx-auto w-full max-w-3xl px-4 pb-8 text-center text-sm text-[var(--dim)]">
        <p className="font-bold text-[var(--text)]">Boekingsapp</p>
        <p>Kappers, restaurants en schoonheidssalons — de eerste vrije plek bij jou in de buurt, zonder rondbellen.</p>
      </footer>
      {view === "klant" && <AiChat onConfirmed={handleConfirmed} />}
    </div>
  );
}
