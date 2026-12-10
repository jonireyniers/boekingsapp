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
  Star,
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
  accentTextColor,
  addDaysStr,
  bookingSlugFromUrl,
  brusselsToMs,
  cardCls,
  centsToEuroInput,
  dangerBtnCls,
  dashTitleCls,
  dateStrOfMs,
  dayChipLabel,
  displayAddress,
  downloadIcs,
  euroInputToCents,
  fullDateFmt,
  ghostBtn,
  inputCls,
  labelCls,
  loadCustomerPreferences,
  loadFavoriteIds,
  parseHmClient,
  priceLabel,
  primaryBtn,
  readFileAsDataUri,
  routeUrlFor,
  sectionSubCls,
  sectionTitleCls,
  sortFavoritesFirst,
  timeFmt,
  toChatPreferences,
  todayStr,
  toggleFavoriteId,
  WEEKDAYS,
  whenLabel,
} from "./lib";
import { BusinessPage } from "./components/BusinessPage";
import { BookingConfirmation } from "./components/Confirmation";
import { ReviewForm } from "./components/ReviewForm";
import { BranchesSection, CustomersSection, ExportSection, PackagesSection, PhotosSection, PromotionsSection, QuietCustomersSection, ReviewsSection, ShareSection, StaffSection, StatsSection, WaitlistSection } from "./components/DashboardExtras";
import { Stars } from "./components/Stars";

function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : "Er ging iets mis. Probeer opnieuw.";
  return (
    <p role="alert" className="mt-2 text-sm font-medium text-danger">
      {msg}
    </p>
  );
}

// --- Klantenweergave ----------------------------------------------------------

function CustomerView({ onConfirmed }: { onConfirmed: (b: Booking, noShowWarning?: string | null) => void }) {
  const [categoryId, setCategoryId] = useState<string>("kapper");
  const [templateByCat, setTemplateByCat] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [wish, setWish] = useState("");
  /** Naam van de persoon voor wie deze boeking is (batch 6; leeg = voor jezelf). */
  const [bookedFor, setBookedFor] = useState("");
  const [heroError, setHeroError] = useState<string | null>(null);
  const [selectedBiz, setSelectedBiz] = useState<number | null>(null);
  const [selectedServiceId, setSelectedServiceId] = useState<number | undefined>(undefined);
  // Finderfilters
  const [city, setCity] = useState("");
  const [nameQuery, setNameQuery] = useState("");
  const [maxPriceStr, setMaxPriceStr] = useState("");
  const [minRating, setMinRating] = useState(0);
  const [onlyFirstFree, setOnlyFirstFree] = useState(false);
  const [sort, setSort] = useState<"earliest" | "rated">("earliest");
  const [favorites, setFavorites] = useState<number[]>(() => loadFavoriteIds());
  const toggleFav = (id: number) => setFavorites(toggleFavoriteId(id));

  // Eigen boekingslink (`/?zaak=<slug>`): open de zaak rechtstreeks.
  const [deepLinkSlug] = useState<string | null>(() => bookingSlugFromUrl());
  const deepLink = useQuery({
    queryKey: ["businessBySlug", deepLinkSlug],
    queryFn: () => api.getBusinessBySlug({ slug: deepLinkSlug! }),
    enabled: deepLinkSlug !== null,
  });
  useEffect(() => {
    if (deepLink.data && selectedBiz === null) {
      setSelectedBiz(deepLink.data.business.id);
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("zaak");
        window.history.replaceState(null, "", url.toString());
      } catch {
        /* negeren */
      }
    }
  }, [deepLink.data, selectedBiz]);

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
  const todayFree = useQuery({
    queryKey: ["todayFree", category?.id, city],
    queryFn: () =>
      api.getTodayFree({
        category: category!.id as Category["id"],
        city: city || undefined,
      }),
    enabled: !!category,
  });
  const maxPriceCents = euroInputToCents(maxPriceStr);
  const businesses = useQuery({
    queryKey: ["businesses", category?.id, templateId, city, nameQuery, maxPriceCents, minRating, onlyFirstFree],
    queryFn: () =>
      api.listBusinesses({
        category: category!.id as Category["id"],
        templateId: templateId || undefined,
        city: city || undefined,
        query: nameQuery.trim() || undefined,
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
  // Favoriete zaken staan altijd bovenaan; binnen elke groep geldt de gekozen sortering.
  const listedFav = sortFavoritesFirst(listed, favorites);

  const bookEarliest = useMutation({
    mutationFn: async () => {
      if (!category || !template) throw new Error("Kies eerst wat je wil boeken.");
      return await api.bookEarliest({
        category: category.id as Category["id"],
        templateId: template.id,
        name: name.trim(),
        phone: phone.trim(),
        wish: wish.trim() || undefined,
        bookedFor: bookedFor.trim() || undefined,
      });
    },
    onSuccess: (r) => {
      setHeroError(null);
      onConfirmed(r.booking, r.noShowWarning);
    },
    onError: (e) => setHeroError(e instanceof Error ? e.message : "Boeken is niet gelukt."),
  });

  const noBusinesses = category !== undefined && category.businessCount === 0;

  return (
    <div>
      {/* Eerste vrije plek */}
      <section aria-label="Eerste vrije plek boeken" className="rounded-card bg-accent p-6 text-on-accent shadow-card sm:p-8">
        <h2 className="text-balance text-2xl font-extrabold tracking-tight sm:text-3xl">De eerste vrije plek bij jou in de buurt, zonder rondbellen.</h2>
        <p className="mt-1 text-sm opacity-90">Kies wat je nodig hebt — wij vinden de zaak die het eerst plaats heeft.</p>

        <div className="mt-5 grid grid-cols-3 gap-2" role="tablist" aria-label="Categorie">
          {categories.map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={category?.id === c.id}
              onClick={() => setCategoryId(c.id)}
              className={`relative overflow-hidden rounded-panel text-left transition ${
                category?.id === c.id ? "ring-4 ring-white/70" : "opacity-80 hover:opacity-100"
              }`}
            >
              <img src={CATEGORY_IMAGES[c.id]} alt="" className="h-16 w-full object-cover sm:h-20" />
              <span className="absolute inset-x-0 bottom-0 bg-black/45 px-2 py-1.5 text-xs font-bold leading-tight text-white sm:text-sm">{c.label}</span>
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
              className="w-full rounded-control border-0 bg-surface px-3 py-3 text-base font-medium text-text"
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
          <div className="mt-4 rounded-panel bg-white/15 p-4">
            <p className="font-semibold">Er is nog geen {category?.label.toLowerCase()} aangesloten in jouw buurt.</p>
            <p className="mt-1 text-sm opacity-90">
              Zaken kunnen zich hieronder gratis aanmelden voor de proefperiode. Zodra de eerste zaak live staat, kan je
              hier meteen boeken.
            </p>
          </div>
        ) : earliest.data?.match ? (
          <div className="mt-4 rounded-panel bg-surface p-4 text-text">
            <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-accent">
              <Zap size={14} aria-hidden /> Eerste vrije plek
            </p>
            <p className="mt-1 text-xl font-extrabold">{whenLabel(earliest.data.match.startsAtMs)}</p>
            <p className="text-sm text-dim">
              {earliest.data.match.businessName} · {earliest.data.match.serviceLabel}
              {priceLabel(earliest.data.match.priceCents) ? ` · ${priceLabel(earliest.data.match.priceCents)}` : ""} ·{" "}
              {earliest.data.match.durationMin} min
            </p>
            <p className="flex items-center gap-1 text-sm text-dim">
              <MapPin size={14} aria-hidden /> {earliest.data.match.businessAddress}
            </p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <input
                name="name" required minLength={1} maxLength={80}
                aria-label="Jouw naam"
                placeholder="Jouw naam"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="rounded-control border border-border px-3 py-2.5 text-base"
              />
              <input
                name="phone" required minLength={6} maxLength={24}
                aria-label="Jouw telefoonnummer"
                placeholder="Telefoonnummer (voor je boeking)"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="rounded-control border border-border px-3 py-2.5 text-base"
              />
            </div>
            <input
              name="wish" maxLength={200}
              aria-label="Wens bij je boeking (optioneel)"
              placeholder="Wens? Bijvoorbeeld: graag geen föhn"
              value={wish}
              onChange={(e) => setWish(e.target.value)}
              className="mt-2 w-full rounded-control border border-border px-3 py-2.5 text-base"
            />
            <input
              name="bookedFor" maxLength={80}
              aria-label="Boek je voor iemand anders? (optioneel)"
              placeholder="Bijv. mijn moeder"
              value={bookedFor}
              onChange={(e) => setBookedFor(e.target.value)}
              className="mt-2 w-full rounded-control border border-border px-3 py-2.5 text-base"
            />
            {heroError && (
              <p role="alert" className="mt-2 text-sm font-medium text-danger">
                {heroError}
              </p>
            )}
            <button
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-control bg-accent px-4 py-3 font-bold text-on-accent disabled:opacity-50"
              disabled={bookEarliest.isPending || !name.trim() || phone.trim().length < 6}
              onClick={() => bookEarliest.mutate()}
            >
              <CalendarCheck size={18} aria-hidden />
              {bookEarliest.isPending ? "Bezig met boeken…" : "Boek deze plek"}
            </button>
            {!name.trim() || phone.trim().length < 6 ? (
              <p className="mt-1 text-xs text-dim">Vul je naam en telefoonnummer in om te boeken.</p>
            ) : null}
          </div>
        ) : earliest.isLoading ? (
          <p className="mt-4 text-sm opacity-90">We zoeken de eerste vrije plek…</p>
        ) : category ? (
          <p className="mt-4 rounded-panel bg-white/15 p-4 text-sm">
            Er is de komende twee weken nergens een vrije plek voor {template?.label.toLowerCase()}. Probeer een andere
            behandeling of kijk later opnieuw.
          </p>
        ) : null}
      </section>

      {/* Vandaag nog vrij */}
      <section aria-label="Vandaag nog vrij" className="mt-10">
        <h3 className={sectionTitleCls}>Vandaag nog vrij</h3>
        <p className={sectionSubCls}>
          Deze {category ? `${category.label.toLowerCase()}s` : "zaken"} hebben vandaag nog een vrije plek — tik om
          meteen te boeken.
        </p>
        {todayFree.isLoading && <p className="mt-3 text-sm text-dim">We zoeken vrije plekken voor vandaag…</p>}
        {!todayFree.isLoading && (todayFree.data?.free ?? []).length === 0 && (
          <p className="mt-3 rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
            Vandaag is er nergens meer een vrije plek{city ? ` in ${city}` : ""}. Probeer morgen, of boek via “Eerste
            vrije plek” hierboven.
          </p>
        )}
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {(todayFree.data?.free ?? []).map((f) => (
            <article key={f.businessId} className={cardCls}>
              <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-accent">
                <Zap size={14} aria-hidden /> Vandaag · {timeFmt.format(new Date(f.startsAtMs))}
              </p>
              <p className="mt-1 text-lg font-bold text-text">{f.businessName}</p>
              <p className="text-sm text-dim">
                {f.serviceLabel}
                {f.staffName ? ` · bij ${f.staffName}` : ""}
                {priceLabel(f.priceCents) ? ` · ${priceLabel(f.priceCents)}` : ""} · {f.durationMin} min
              </p>
              <p className="flex items-center gap-1 text-sm text-dim">
                <MapPin size={14} aria-hidden /> {displayAddress(f.businessAddress, null, f.city)}
              </p>
              <button
                className={`${ghostBtn} mt-3 w-full`}
                onClick={() => {
                  setSelectedServiceId(f.serviceId);
                  setSelectedBiz(f.businessId);
                }}
              >
                Boek deze plek
              </button>
            </article>
          ))}
        </div>
      </section>

      {/* Zakenlijst met filters */}
      {selectedBiz !== null ? (
        <div className="mt-8">
          <BusinessPage
            businessId={selectedBiz}
            initialServiceId={
              selectedServiceId ??
              (businesses.data?.businesses ?? [])
                .find((b) => b.id === selectedBiz)
                ?.services.find((s) => s.templateId === templateId)?.id
            }
            customerName={name}
            customerPhone={phone}
            onConfirmed={onConfirmed}
            isFavorite={favorites.includes(selectedBiz)}
            onToggleFavorite={() => toggleFav(selectedBiz)}
            onBack={() => {
              setSelectedBiz(null);
              setSelectedServiceId(undefined);
            }}
          />
        </div>
      ) : (
        <section aria-label="Zaken in de buurt" className="mt-10">
          <h3 className={sectionTitleCls}>
            {category ? `${category.label}s in de buurt` : "Zaken in de buurt"}
          </h3>
          {category && <p className={sectionSubCls}>{category.tagline}</p>}

          <div className="mt-3 grid gap-2 rounded-card border border-border bg-surface p-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label htmlFor="filter-name" className={labelCls}>
                Zoek op naam
              </label>
              <input
                id="filter-name"
                placeholder="Bijv. Voorbeeld"
                value={nameQuery}
                onChange={(e) => setNameQuery(e.target.value)}
                className={inputCls}
              />
            </div>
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
            <label className="flex min-h-11 items-center gap-2 self-end pb-1 text-sm font-semibold text-text">
              <input
                type="checkbox"
                checked={onlyFirstFree}
                onChange={(e) => setOnlyFirstFree(e.target.checked)}
                className="h-5 w-5"
              />
              Alleen eerst vrij
            </label>
            {(nameQuery || city || maxPriceStr || minRating > 0 || onlyFirstFree) && (
              <button
                className={ghostBtn}
                onClick={() => {
                  setNameQuery("");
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
              <p className="rounded-panel border border-dashed border-border p-5 text-center text-dim">
                Geen zaken gevonden met deze filters. Ben jij een zaak in de buurt? Meld je gratis aan via het
                tabblad “Voor zaken”.
              </p>
            )}
            {businesses.isLoading && <p className="text-sm text-dim">Zaken laden…</p>}
            {listedFav.map((biz) => (
              <BusinessCard
                key={biz.id}
                biz={biz}
                isFavorite={favorites.includes(biz.id)}
                onToggleFavorite={() => toggleFav(biz.id)}
                onOpen={() => {
                  setSelectedServiceId(undefined);
                  setSelectedBiz(biz.id);
                }}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function BusinessCard({
  biz,
  isFavorite,
  onToggleFavorite,
  onOpen,
}: {
  biz: BizOption;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onOpen: () => void;
}) {
  const minPrice = biz.services.reduce<number | null>((acc, s) => {
    if (s.priceCents === null) return acc;
    return acc === null ? s.priceCents : Math.min(acc, s.priceCents);
  }, null);
  return (
    <article className={cardCls}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-1.5 text-lg font-bold text-text">
            {biz.name}
            <button
              onClick={onToggleFavorite}
              aria-pressed={isFavorite}
              aria-label={isFavorite ? "Verwijder uit favorieten" : "Bewaar als favoriet"}
              className="min-h-10 min-w-10 rounded-lg p-2 text-text"
            >
              <Star size={18} aria-hidden className={isFavorite ? "fill-amber-400 text-amber-400" : ""} />
            </button>
          </h4>
          <p className="flex items-center gap-1 text-sm text-dim">
            <MapPin size={14} aria-hidden /> {displayAddress(biz.address, biz.postcode, biz.city)}
          </p>
          {biz.blurb && <p className="mt-1 text-sm text-dim">{biz.blurb}</p>}
          <p className="mt-2 flex flex-wrap items-center gap-2">
            <Stars rating={biz.ratingAvg} />
            {biz.reviewCount > 0 && (
              <span className="text-sm text-dim">
                {`${biz.reviewCount} ${biz.reviewCount === 1 ? "beoordeling" : "beoordelingen"}`}
              </span>
            )}
          </p>
          {minPrice !== null && (
            <p className="mt-1 text-sm font-semibold text-text">Vanaf {priceLabel(minPrice)}</p>
          )}
          {biz.promotions.length > 0 && (
            <p className="mt-2 inline-block rounded-full bg-accent px-2.5 py-1 text-xs font-bold text-on-accent">
              Actie: {biz.promotions[0]!.label}
            </p>
          )}
        </div>
        <div className="shrink-0 text-right">
          {biz.nextSlotMs ? (
            <>
              <p className="text-xs font-bold uppercase tracking-wide text-accent">Eerst vrij</p>
              <p className="text-sm font-bold text-text">{whenLabel(biz.nextSlotMs)}</p>
            </>
          ) : (
            <p className="text-sm font-semibold text-dim">Volzet</p>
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

function AiChat({ onConfirmed }: { onConfirmed: (b: Booking, noShowWarning?: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [state, setState] = useState<AiState>({ category: null, templateId: null, timing: null, onlyDate: null, name: null, afterMin: null, beforeMin: null, manage: null, lookupBookings: false, refCode: null, managePhone: null, manageTarget: null, pendingReschedule: null, manageStaffId: null, manageStaffName: null, staffNameHint: null, staffId: null, partySize: null, awaitingStaff: false, wish: null, bookedFor: null, pendingAlternative: null });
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
    // Vaste voorkeuren van de klant (batch 7) gaan mee met elke
    // chatbeurt; de server vult ze alleen als standaardkeuze in.
    mutationFn: async (msgs: ChatMsg[]) =>
      await api.aiChat({ messages: msgs, state, preferences: toChatPreferences(loadCustomerPreferences()) }),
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
        staffId: proposal.staffId ?? undefined,
        partySize: proposal.partySize ?? undefined,
        name: name.trim(),
        phone: phone.trim(),
        wish: state.wish ?? undefined,
        bookedFor: proposal.bookedFor ?? undefined,
      });
    },
    onSuccess: (r) => {
      setBookError(null);
      setProposal(null);
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Je boeking staat genoteerd. Tot dan!" },
        ...(r.noShowWarning ? [{ role: "assistant" as const, content: r.noShowWarning }] : []),
      ]);
      setState({ category: null, templateId: null, timing: null, onlyDate: null, name: null, afterMin: null, beforeMin: null, manage: null, lookupBookings: false, refCode: null, managePhone: null, manageTarget: null, pendingReschedule: null, manageStaffId: null, manageStaffName: null, staffNameHint: null, staffId: null, partySize: null, awaitingStaff: false, wish: null, bookedFor: null, pendingAlternative: null });
      onConfirmed(r.booking, r.noShowWarning);
    },
    onError: (e) => setBookError(e instanceof Error ? e.message : "Boeken is niet gelukt."),
  });

  const restart = () => {
    setMessages([]);
    setState({ category: null, templateId: null, timing: null, onlyDate: null, name: null, afterMin: null, beforeMin: null, manage: null, lookupBookings: false, refCode: null, managePhone: null, manageTarget: null, pendingReschedule: null, manageStaffId: null, manageStaffName: null, staffNameHint: null, staffId: null, partySize: null, awaitingStaff: false, wish: null, bookedFor: null, pendingAlternative: null });
    setQuickReplies([]);
    setProposal(null);
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-safe-offset-4 right-4 z-40 flex items-center gap-2 rounded-full bg-accent px-4 py-3 font-bold text-on-accent shadow-lift"
        aria-label="Open de boekingsassistent"
      >
        <Bot size={20} aria-hidden /> Boek met hulp
      </button>
    );
  }

  return (
    <section
      aria-label="Boekingsassistent"
      className="fixed inset-x-0 bottom-0 z-40 mx-auto flex max-h-[85dvh] w-full max-w-xl flex-col rounded-t-card border border-border bg-surface shadow-lift sm:inset-x-4 sm:bottom-4 sm:rounded-card"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <p className="flex items-center gap-2 font-bold text-text">
          <Bot size={20} aria-hidden className="text-accent" /> Boekingsassistent
        </p>
        <div className="flex gap-1">
          <button onClick={restart} className="min-h-10 min-w-10 rounded-full p-2 text-dim" aria-label="Gesprek opnieuw starten">
            <RotateCcw size={18} aria-hidden />
          </button>
          <button onClick={() => setOpen(false)} className="min-h-10 min-w-10 rounded-full p-2 text-dim" aria-label="Assistent sluiten">
            <X size={18} aria-hidden />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3">
        {messages.length === 0 && (
          <>
            <div className="rounded-panel bg-bg p-3 text-sm text-text">
              Vertel me gewoon wat je wil boeken — bijvoorbeeld “ik wil morgen mijn haar laten knippen” — dan zoek ik de
              eerste vrije plek bij een aangesloten zaak in de buurt.
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {["Ik wil morgen naar de kapper", "Wat kost knippen?", "Wat heb ik geboekt?"].map((q) => (
                <button
                  key={q}
                  onClick={() => send(q)}
                  className="min-h-11 rounded-full border border-accent px-3 py-2 text-sm font-semibold text-accent"
                >
                  {q}
                </button>
              ))}
            </div>
          </>
        )}
        <div className="grid gap-2">
          {messages.map((m, i) => (
            <div
              key={i}
              className={`max-w-[85%] rounded-panel px-3.5 py-2.5 text-sm ${
                m.role === "user"
                  ? "justify-self-end rounded-br-md bg-accent text-on-accent"
                  : "justify-self-start rounded-bl-md border border-border bg-bg text-text"
              }`}
            >
              {m.content}
            </div>
          ))}
          {chat.isPending && <p className="text-sm text-dim">Even zoeken…</p>}
        </div>

        {proposal && (
          <div className="mt-3 rounded-panel border-2 border-accent p-3">
            <p className="text-xs font-bold uppercase tracking-wide text-accent">Eerste vrije plek</p>
            <p className="mt-0.5 font-extrabold text-text">{whenLabel(proposal.startsAtMs)}</p>
            <p className="text-sm text-dim">
              {proposal.businessName} · {proposal.serviceLabel}
              {proposal.staffName ? ` · bij ${proposal.staffName}` : ""}
              {proposal.partySize ? ` · ${proposal.partySize} personen` : ""}
              {proposal.bookedFor ? ` · voor ${proposal.bookedFor}` : ""}
              {priceLabel(proposal.priceCents) ? ` · ${priceLabel(proposal.priceCents)}` : ""} · {proposal.durationMin} min
            </p>
            {state.wish && (
              <p className="mt-1 text-sm text-dim">
                Wens: <span className="font-semibold text-text">{state.wish}</span>
              </p>
            )}
            <p className="flex items-center gap-1 text-sm text-dim">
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
              <p role="alert" className="mt-2 text-sm font-medium text-danger">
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
                className="min-h-11 rounded-full border border-accent px-3 py-2 text-sm font-semibold text-accent"
              >
                {q}
              </button>
            ))}
          </div>
        )}
      </div>

      <form
        className="flex gap-2 border-t border-border p-3 pb-safe"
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
  onConfirmed,
}: {
  booking: Booking;
  phone: string;
  onCancelled?: () => void;
  /** Na een geslaagde herboeking: toon het bevestigingsscherm. */
  onConfirmed?: (booking: Booking, noShowWarning?: string | null) => void;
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
  // Routebeschrijving (batch 7): alleen als de zaak een adres heeft;
  // zonder adres geen link in plaats van een kapotte link.
  const routeUrl = routeUrlFor(
    booking.businessAddress,
    biz.data?.business.postcode ?? null,
    biz.data?.business.city ?? null,
  );
  const cancel = useMutation({
    mutationFn: async () => await api.cancelMyBooking({ id: booking.id, phone }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["myBookings"] });
      void queryClient.invalidateQueries({ queryKey: ["bookingByRef"] });
      onCancelled?.();
    },
  });

  // Opnieuw boeken in één tik: dezelfde zaak, dienst en (als die er was)
  // medewerker, op het eerstvolgende vrije slot. Is de dienst of de
  // medewerker intussen verdwenen, dan geeft de server een nette fout
  // in plaats van een foute boeking.
  const rebook = useMutation({
    mutationFn: async () => await api.rebookBooking({ bookingId: booking.id, phone }),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ["myBookings"] });
      void queryClient.invalidateQueries({ queryKey: ["bookingByRef"] });
      onConfirmed?.(r.booking, r.noShowWarning);
    },
  });

  // Afspraak verzetten: nieuwe dag + tijd kiezen uit de vrije slots
  // (zelfde dienst; dezelfde medewerker als die vaststond, of een
  // andere medewerker die de dienst kan — batch 7).
  const [rescheduling, setRescheduling] = useState(false);
  const [resDate, setResDate] = useState(dateStrOfMs(booking.startsAtMs));
  const [resSlotMs, setResSlotMs] = useState<number | null>(null);
  const [resSuccess, setResSuccess] = useState(false);
  const [resStaffId, setResStaffId] = useState<number | undefined>(booking.staffId ?? undefined);
  const resService = biz.data?.services.find((s) => s.id === booking.serviceId);
  const resEligibleStaff = (biz.data?.staff ?? []).filter(
    (m) => !resService || resService.staffIds.length === 0 || resService.staffIds.includes(m.id),
  );
  const resStaffName = resEligibleStaff.find((m) => m.id === resStaffId)?.name;
  const resSlots = useQuery({
    queryKey: ["slots", booking.businessId, booking.serviceId, resDate, resStaffId ?? null],
    queryFn: () =>
      api.getSlots({
        businessId: booking.businessId,
        serviceId: booking.serviceId!,
        date: resDate,
        staffId: resStaffId,
      }),
    enabled: rescheduling && booking.serviceId !== null,
  });
  const reschedule = useMutation({
    mutationFn: async (startsAtMs: number) =>
      await api.rescheduleBooking({ bookingId: booking.id, phone, startsAtMs, staffId: resStaffId }),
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
      className={`${cardCls} ${booking.status === "cancelled" ? "opacity-70" : ""}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-bold text-text">{whenLabel(booking.startsAtMs)}</p>
          <p className="text-sm text-dim">
            {booking.serviceLabel} bij {booking.businessName}
            {booking.partySize ? ` · ${booking.partySize} personen` : ""}
            {booking.bookedForName ? ` · voor ${booking.bookedForName}` : ""}
            {priceLabel(booking.priceCents) ? ` \u00b7 ${priceLabel(booking.priceCents)}` : ""}
          </p>
          <p className="flex items-center gap-1 text-sm text-dim">
            <MapPin size={14} aria-hidden /> {booking.businessAddress}
          </p>
          {routeUrl && (
            <a
              className="mt-1 inline-flex items-center gap-1 text-sm font-semibold text-accent"
              href={routeUrl}
              target="_blank"
              rel="noreferrer"
            >
              Route naar {booking.businessName}
            </a>
          )}
          <p className="mt-1 text-sm text-dim">
            Referentiecode:{" "}
            <strong className="tracking-wider text-text">{booking.referenceCode ?? "\u2014"}</strong>
            {booking.staffName ? ` \u00b7 Medewerker: ${booking.staffName}` : ""}
          </p>
          {booking.wish && (
            <p className="mt-1 text-sm text-dim">
              Wens: <span className="font-semibold text-text">{booking.wish}</span>
            </p>
          )}
          <p className="text-sm text-dim">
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
              className="rounded-control border border-danger-border px-3 py-2 text-sm font-semibold text-danger disabled:opacity-50 min-h-9"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
            >
              Annuleer
            </button>
            {booking.serviceId !== null && (
              <button
                className="rounded-control border border-border px-3 py-2 text-sm font-semibold text-text disabled:opacity-50 min-h-9"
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
        <p className="mt-2 text-sm font-semibold text-accent">Je afspraak is verzet.</p>
      )}
      {isUpcoming && rescheduling && (
        <div className="mt-3 rounded-panel border border-border p-3">
          <p className="text-sm font-semibold text-text">
            Kies een nieuwe dag, tijd en eventueel een andere medewerker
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
                      ? "bg-accent text-on-accent"
                      : "border border-border text-text"
                  }`}
                >
                  {dayChipLabel(ds, i)}
                </button>
              );
            })}
          </div>
          {resEligibleStaff.length > 0 && (
            <div className="mt-3">
              <label htmlFor={`res-staff-${booking.id}`} className={labelCls}>
                Medewerker
              </label>
              <select
                id={`res-staff-${booking.id}`}
                value={resStaffId ?? ""}
                onChange={(e) => {
                  setResStaffId(e.target.value ? Number(e.target.value) : undefined);
                  setResSlotMs(null);
                }}
                className={inputCls}
              >
                {booking.staffId === null && <option value="">Om het even wie</option>}
                {resStaffId !== undefined && !resEligibleStaff.some((m) => m.id === resStaffId) && (
                  <option value={resStaffId} disabled>
                    {booking.staffName ?? "Vorige medewerker"} (kan deze dienst niet meer)
                  </option>
                )}
                {resEligibleStaff.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.id === booking.staffId ? " (huidige medewerker)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
            {resSlots.isLoading && <p className="col-span-full text-sm text-dim">Tijden laden…</p>}
            {!resSlots.isLoading &&
              (resSlots.data?.slots ?? []).every((s) => s.freeSeats <= 0) && (
                <p className="col-span-full text-sm text-dim">
                  Geen vrije plekken op deze dag. Kies een andere dag.
                </p>
              )}
            {(resSlots.data?.slots ?? []).map((slot) => (
              <button
                key={slot.startsAtMs}
                disabled={slot.freeSeats <= 0 || reschedule.isPending}
                onClick={() => setResSlotMs(slot.startsAtMs)}
                aria-pressed={resSlotMs === slot.startsAtMs}
                className={`rounded-control border px-2 py-2.5 text-center disabled:opacity-40 ${
                  resSlotMs === slot.startsAtMs
                    ? "border-accent ring-1 ring-accent"
                    : "border-border"
                }`}
              >
                <span className="block font-bold text-text">{timeFmt.format(new Date(slot.startsAtMs))}</span>
                <span className="block text-xs text-dim">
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
                ? `Verzet naar ${whenLabel(resSlotMs)}${resStaffId !== undefined && resStaffId !== booking.staffId && resStaffName ? ` bij ${resStaffName}` : ""}`
                : "Kies eerst een tijdstip"}
          </button>
        </div>
      )}
      {isUpcoming && (
        <p className="mt-2 text-xs text-dim">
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
        <p className="mt-2 text-sm font-semibold text-accent">Je hebt deze boeking al beoordeeld. Bedankt!</p>
      )}
      {(isPast || booking.status === "cancelled") && booking.serviceId !== null && (
        <button
          type="button"
          className={`${ghostBtn} mt-2`}
          onClick={() => rebook.mutate()}
          disabled={rebook.isPending}
          title="Boek dezelfde zaak, dienst en medewerker opnieuw op het eerstvolgende vrije slot"
        >
          {rebook.isPending ? "Opnieuw boeken…" : "Opnieuw boeken"}
        </button>
      )}
      <ErrorText error={cancel.error ?? rebook.error} />
    </div>
  );
}

// --- Terugkerende afspraken -------------------------------------------------------

function RecurringSeries({ phone }: { phone: string }) {
  const queryClient = useQueryClient();
  const recurring = useQuery({
    queryKey: ["recurring", phone],
    queryFn: () => api.listRecurringBookings({ phone }),
    enabled: phone.length >= 6,
  });
  const [confirmingId, setConfirmingId] = useState<number | null>(null);
  const stop = useMutation({
    mutationFn: async (recurringId: number) => await api.stopRecurringBooking({ recurringId, phone }),
    onSuccess: () => {
      setConfirmingId(null);
      void queryClient.invalidateQueries({ queryKey: ["recurring", phone] });
      void queryClient.invalidateQueries({ queryKey: ["myBookings"] });
    },
  });
  const series = recurring.data?.recurring ?? [];
  if (!recurring.isLoading && series.length === 0) return null;
  return (
    <div className="mt-6">
      <h4 className="text-lg font-extrabold tracking-tight text-text">Terugkerende afspraken</h4>
      <p className={sectionSubCls}>
        Dezelfde afspraak om de zoveel weken, tot je de reeks stopt. Herhalingen ontstaan zodra ze binnen de komende
        twee weken vallen.
      </p>
      {recurring.isLoading && <p className="mt-2 text-sm text-dim">Terugkerende afspraken laden…</p>}
      <ErrorText error={recurring.error ?? stop.error} />
      <div className="mt-3 grid gap-3">
        {series.map((r) => (
          <div
            key={r.id}
            className={`${cardCls} ${r.status === "gestopt" ? "opacity-70" : ""}`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-bold text-text">
                  {r.serviceLabel} bij {r.businessName}
                  {r.staffName ? ` · bij ${r.staffName}` : ""}
                </p>
                <p className="text-sm text-dim">
                  Elke {r.intervalWeeks} {r.intervalWeeks === 1 ? "week" : "weken"}
                  {r.nextBookingMs
                    ? ` · volgende: ${whenLabel(r.nextBookingMs)}`
                    : ` · volgende herhaling: ${whenLabel(r.nextStartsAtMs)}`}
                </p>
                <p className="text-sm text-dim">
                  {r.createdBookingCount} {r.createdBookingCount === 1 ? "afspraak" : "afspraken"} aangemaakt
                  {r.status === "gestopt" ? " · gestopt" : ""}
                </p>
              </div>
              {r.status === "actief" &&
                (confirmingId === r.id ? (
                  <div className="flex shrink-0 flex-col gap-2">
                    <p className="text-sm font-semibold text-text">
                      Zeker weten? Al gemaakte boekingen blijven staan.
                    </p>
                    <button
                      className={dangerBtnCls}
                      disabled={stop.isPending}
                      onClick={() => stop.mutate(r.id)}
                    >
                      Ja, stop de reeks
                    </button>
                    <button className={ghostBtn} onClick={() => setConfirmingId(null)}>
                      Annuleer
                    </button>
                  </div>
                ) : (
                  <button
                    className="shrink-0 rounded-control border border-border px-3 py-2 text-sm font-semibold text-text min-h-9"
                    onClick={() => setConfirmingId(r.id)}
                  >
                    Stop reeks
                  </button>
                ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MyBookings({ onConfirmed }: { onConfirmed: (booking: Booking, noShowWarning?: string | null) => void }) {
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
      <h3 className={sectionTitleCls}>Mijn boekingen</h3>
      <p className={sectionSubCls}>Zoek je boekingen op met het telefoonnummer waarmee je boekte.</p>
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
        <p className="mt-3 rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
          Geen boekingen gevonden voor dit nummer.
        </p>
      )}
      <div className="mt-3 grid gap-3">
        {upcoming.map((b) => (
          <MyBookingCard key={b.id} booking={b} phone={searchedPhone} onConfirmed={onConfirmed} />
        ))}
        {past.map((b) => (
          <MyBookingCard key={b.id} booking={b} phone={searchedPhone} onConfirmed={onConfirmed} />
        ))}
      </div>

      {searchedPhone.length >= 6 && <RecurringSeries phone={searchedPhone} />}

      <h4 className="mt-8 text-lg font-extrabold tracking-tight text-text">Boeking opzoeken met referentiecode</h4>
      <p className={sectionSubCls}>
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
          <MyBookingCard booking={byRef.data.booking} phone={byRef.data.booking.customerPhone} onConfirmed={onConfirmed} />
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
          <div key={wd} className="rounded-panel border border-border p-3">
            <div className="flex items-center justify-between">
              <p className="font-semibold text-text">{WEEKDAYS[wd]}</p>
              <button
                type="button"
                className="flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-sm font-semibold text-accent min-h-9"
                onClick={() => onChange([...value, { weekday: wd, open: "09:00", close: "18:00", breakStart: null, breakEnd: null }])}
              >
                <Plus size={14} aria-hidden /> Uren toevoegen
              </button>
            </div>
            {rows.length === 0 && <p className="mt-1 text-sm text-dim">Gesloten</p>}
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
                    <span className="text-dim">tot</span>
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
                      className="rounded-lg p-2 text-danger min-h-9"
                      onClick={() => onChange(value.filter((_, j) => j !== idx))}
                    >
                      <Trash2 size={16} aria-hidden />
                    </button>
                  </div>
                  <label className="flex items-center gap-2 text-sm font-semibold text-text">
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
                      <span className="text-dim">tot</span>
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
      <div className="rounded-panel border border-warn bg-surface p-4">
        <p className="font-bold text-text">Proefperiode: 30 dagen gratis en vrijblijvend</p>
        <p className="mt-1 text-sm text-dim">
          Daarna €30 per maand (excl. btw), geen commissie op boekingen en maandelijks opzegbaar. Je zaak verschijnt
          meteen in de app zodra je je aanmeldt.
        </p>
      </div>

      <fieldset className="grid gap-3">
        <legend className="text-lg font-extrabold text-text">Je zaak</legend>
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
        <legend className="text-lg font-extrabold text-text">Contact en toegang</legend>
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
        <p className="text-sm text-dim">Met je e-mailadres en deze code log je in om je agenda, diensten en uren te beheren. Bewaar de code goed.</p>
      </fieldset>

      <fieldset>
        <legend className="text-lg font-extrabold text-text">Diensten en prijzen</legend>
        <p className="mb-2 text-sm text-dim">Vink aan wat klanten bij jou kunnen boeken en pas duur en prijs aan. Standaarddiensten doen mee aan de “eerste vrije plek”-zoekfunctie.</p>
        <div className="grid gap-2">
          {drafts.map((d, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-panel border border-border bg-surface p-3">
              <label className="flex min-h-9 items-center gap-2 font-semibold text-text">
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
                className="min-w-36 flex-1 rounded-lg border border-border px-2 py-2"
              />
              <label className="flex items-center gap-1 text-sm text-dim">
                <input
                  type="number"
                  aria-label="Duur in minuten"
                  name="durationMin" required min={10} max={480}
                  step={5}
                  value={d.durationMin}
                  onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, durationMin: Number(e.target.value) } : x)))}
                  className="w-20 rounded-lg border border-border px-2 py-2"
                />
                min
              </label>
              <label className="flex items-center gap-1 text-sm text-dim">
                €
                <input
                  aria-label="Prijs in euro (leeg = geen prijs)"
                  value={d.priceStr}
                  inputMode="decimal"
                  placeholder="—"
                  onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, priceStr: e.target.value } : x)))}
                  className="w-20 rounded-lg border border-border px-2 py-2"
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
        <p className="mt-1 text-xs text-dim">Een eigen dienst is alleen boekbaar via je eigen pagina in de zakenlijst, niet via de eerste-vrije-plek-zoeker.</p>
      </fieldset>

      <fieldset>
        <legend className="text-lg font-extrabold text-text">Openingsuren</legend>
        <HoursEditor value={hours} onChange={setHours} />
      </fieldset>

      {formError && (
        <p role="alert" className="text-sm font-medium text-danger">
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
    <div className={`rounded-panel border border-border bg-surface p-3 ${service.active ? "" : "opacity-60"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Naam van de dienst" name="label" minLength={1} maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} className="min-w-36 flex-1 rounded-lg border border-border px-2 py-2" />
        <label className="flex items-center gap-1 text-sm text-dim">
          <input type="number" aria-label="Duur in minuten" name="durationMin" min={10} max={480} step={5} value={durationMin} onChange={(e) => setDurationMin(Number(e.target.value))} className="w-20 rounded-lg border border-border px-2 py-2" />
          min
        </label>
        <label className="flex items-center gap-1 text-sm text-dim">
          €
          <input aria-label="Prijs in euro (leeg = geen prijs)" value={priceStr} inputMode="decimal" placeholder="—" onChange={(e) => setPriceStr(e.target.value)} className="w-20 rounded-lg border border-border px-2 py-2" />
        </label>
        <label className="flex items-center gap-1 text-sm text-dim">
          <input
            type="number"
            aria-label="Buffertijd in minuten (leeg = standaard van de zaak)"
            min={0}
            max={60}
            value={bufferStr}
            placeholder="buffer"
            onChange={(e) => setBufferStr(e.target.value)}
            className="w-20 rounded-lg border border-border px-2 py-2"
          />
          min buffer
        </label>
        <button className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-on-accent disabled:opacity-50 min-h-9" disabled={update.isPending || !label.trim()} onClick={() => update.mutate()}>
          Bewaar
        </button>
        <button className="rounded-lg border border-border px-3 py-2 text-sm font-semibold text-text min-h-9" onClick={() => toggle.mutate()} disabled={toggle.isPending}>
          {service.active ? "Zet uit" : "Zet aan"}
        </button>
        <button className="rounded-lg p-2 text-danger min-h-9" aria-label={`Verwijder dienst ${service.label}`} onClick={() => remove.mutate()} disabled={remove.isPending}>
          <Trash2 size={16} aria-hidden />
        </button>
      </div>
      {staff.length > 0 && (
        <fieldset className="mt-2">
          <legend className="text-sm font-semibold text-text">
            Medewerkers voor deze dienst (niets aangevinkt = iedereen)
          </legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {staff.map((m) => (
              <label
                key={m.id}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-semibold min-h-9 ${
                  staffIds.includes(m.id)
                    ? "border-accent bg-accent text-on-accent"
                    : "border-border text-text"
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

/** Interne notitie bij een boeking (batch 7): alleen zichtbaar voor de
 *  zaak in het dashboard, nooit voor de klant. Bewerken en verwijderen
 *  (lege notitie = verwijderen). */
function BookingNoteEditor({
  bookingId,
  note,
  auth,
  onSaved,
}: {
  bookingId: number;
  note: string;
  auth: Session;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note);
  const save = useMutation({
    mutationFn: async (value: string) => await api.setBookingNote({ ...auth, bookingId, note: value }),
    onSuccess: () => {
      setEditing(false);
      onSaved();
    },
  });
  if (!editing) {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
        {note ? (
          <p className="text-dim">
            Interne notitie: <span className="font-semibold text-text">{note}</span>
          </p>
        ) : (
          <p className="text-dim">Geen interne notitie</p>
        )}
        <button
          className="shrink-0 rounded-lg border border-border px-2 py-1 text-xs font-semibold text-text disabled:opacity-50 min-h-9"
          onClick={() => {
            setText(note);
            setEditing(true);
          }}
        >
          {note ? "Bewerk notitie" : "Voeg notitie toe"}
        </button>
      </div>
    );
  }
  return (
    <div className="mt-1 grid gap-2">
      <label htmlFor={`note-${bookingId}`} className={labelCls}>
        Interne notitie (alleen zichtbaar voor jou, nooit voor de klant)
      </label>
      <input
        id={`note-${bookingId}`}
        value={text}
        maxLength={200}
        onChange={(e) => setText(e.target.value)}
        className={inputCls}
        placeholder="Bijv. komt altijd te laat, lievelingsstoel"
      />
      <div className="flex flex-wrap gap-2">
        <button className={primaryBtn} disabled={save.isPending} onClick={() => save.mutate(text.trim())}>
          {save.isPending ? "Bezig…" : "Bewaar notitie"}
        </button>
        {note && (
          <button className={ghostBtn} disabled={save.isPending} onClick={() => save.mutate("")}>
            Verwijder notitie
          </button>
        )}
        <button className={ghostBtn} onClick={() => setEditing(false)}>
          Annuleer
        </button>
      </div>
      <ErrorText error={save.error} />
    </div>
  );
}

function BusinessDashboard({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const queryClient = useQueryClient();
  // Vestiging die je nu beheert (batch 6): de login komt altijd binnen
  // op de hoofdvestiging; hier wissel je naar een vestiging (zelfde
  // toegangscode, eigen diensten/uren/medewerkers).
  const [activeBusinessId, setActiveBusinessId] = useState(session.businessId);
  const auth: Session = { businessId: activeBusinessId, accessCode: session.accessCode };
  const dash = useQuery({
    queryKey: ["dashboard", activeBusinessId],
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
    /** Maximum aantal personen per online boeking (restaurants). */
    maxPartySize: number;
    /** Eigen accentkleur (#RRGGBB, leeg = standaardkleur). */
    accentColor: string;
    /** Eigen logo als data-URI (null = geen logo). */
    logoDataUri: string | null;
    /** Belgische feestdagen automatisch gesloten. */
    holidaysClosed: boolean;
  } | null>(null);
  const [hours, setHours] = useState<HourRow[] | null>(null);
  const [newService, setNewService] = useState({ label: "", durationMin: 30, priceStr: "", bufferStr: "" });
  const [newServiceStaff, setNewServiceStaff] = useState<number[]>([]);
  const [block, setBlock] = useState({ date: todayStr(), start: "00:00", end: "23:59", reason: "" });
  const [closure, setClosure] = useState({ start: todayStr(), end: todayStr(), reason: "" });

  // Bij het wisselen van vestiging: profiel en uren opnieuw laden.
  useEffect(() => {
    setProfile(null);
    setHours(null);
  }, [activeBusinessId]);

  useEffect(() => {
    // Alleen vullen als de geladen data bij de actieve vestiging hoort
    // (de vorige vestiging kan nog even in de cache zitten).
    if (dash.data && profile === null && dash.data.business.id === activeBusinessId) {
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
        maxPartySize: b.maxPartySize,
        accentColor: b.accentColor ?? "",
        logoDataUri: b.logoDataUri ?? null,
        holidaysClosed: b.holidaysClosed,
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
  }, [dash.data, profile, activeBusinessId]);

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
        maxPartySize: profile.maxPartySize,
        accentColor: profile.accentColor.trim() ? profile.accentColor.trim() : null,
        logoDataUri: profile.logoDataUri,
        holidaysClosed: profile.holidaysClosed,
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

  if (dash.isLoading) return <p className="text-dim">Je zaak laden…</p>;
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
          <h3 className="text-2xl font-extrabold tracking-tight text-text">{biz.name}</h3>
          <p className="flex items-center gap-1 text-sm text-dim">
            <MapPin size={14} aria-hidden /> {displayAddress(biz.address, biz.postcode, biz.city)} · {biz.email}
          </p>
          <p className={`mt-2 inline-block rounded-full px-3 py-1 text-sm font-semibold ${inTrial ? "bg-warn-bg text-warn-text" : "bg-bg text-text"}`}>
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
        <p className="-mt-4 rounded-panel border border-warn p-3 text-sm text-text">
          Je zaak staat gepauzeerd: klanten zien je niet en kunnen niet boeken tot je opnieuw activeert.
        </p>
      )}

      <section aria-label="Agenda">
        <h4 className={dashTitleCls}>
          <CalendarCheck size={20} aria-hidden className="text-accent" /> Agenda — komende boekingen
        </h4>
        {upcoming.length === 0 && (
          <p className="mt-2 rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
            Nog geen boekingen. Zodra een klant boekt, verschijnt die hier meteen.
          </p>
        )}
        <div className="mt-3 grid gap-2">
          {upcoming.map((b) => (
            <div key={b.id} className="flex items-start justify-between gap-3 rounded-panel border border-border bg-surface p-4">
              <div>
                <p className="font-bold text-text">{whenLabel(b.startsAtMs)}</p>
                <p className="text-sm text-dim">
                  {b.serviceLabel} · {b.durationMin} min{b.priceCents !== null ? ` · ${priceLabel(b.priceCents)}` : ""}
                </p>
                <p className="text-sm text-text">
                  {b.customerName} · {b.customerPhone}
                  {b.staffName ? ` · ${b.staffName}` : ""}
                  {b.partySize ? ` · ${b.partySize} personen` : ""}
                  {b.bookedForName ? ` · voor ${b.bookedForName}` : ""}
                </p>
                {b.wish && (
                  <p className="mt-1 text-sm text-dim">
                    Wens: <span className="font-semibold text-text">{b.wish}</span>
                  </p>
                )}
                <BookingNoteEditor bookingId={b.id} note={b.internalNote} auth={auth} onSaved={invalidate} />
                {b.referenceCode && (
                  <p className="text-sm text-dim">
                    Ref: <strong className="tracking-wider text-text">{b.referenceCode}</strong>
                    {b.hasReview ? " · beoordeeld" : ""}
                  </p>
                )}
              </div>
              <button
                className="shrink-0 rounded-control border border-danger-border px-3 py-2 text-sm font-semibold text-danger disabled:opacity-50 min-h-9"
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
            <summary className="cursor-pointer py-2 font-semibold text-text">Afgelopen en geannuleerd ({other.length})</summary>
            <div className="mt-2 grid gap-2">
              {other.map((b) => (
                <div key={b.id} className="flex items-center justify-between gap-3 rounded-control border border-border p-3 text-sm text-dim">
                  <p>
                    {whenLabel(b.startsAtMs)} — {b.serviceLabel} — {b.customerName}
                    {b.staffName ? ` (${b.staffName})` : ""}{b.partySize ? ` · ${b.partySize} personen` : ""}{b.bookedForName ? ` · voor ${b.bookedForName}` : ""} —{" "}
                    {b.status === "cancelled" ? `geannuleerd${b.cancelledBy === "business" ? " door jou" : " door de klant"}` : "afgelopen"}
                    {b.noShow ? " · no-show" : ""}
                    {b.wish ? ` · wens: ${b.wish}` : ""}
                    {b.internalNote ? ` · notitie: ${b.internalNote}` : ""}
                    {b.referenceCode ? ` · ref ${b.referenceCode}` : ""}
                  </p>
                  {b.status === "confirmed" && !b.noShow && (
                    <button
                      className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-sm font-semibold text-text disabled:opacity-50 min-h-9"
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
        <h4 className={dashTitleCls}>
          <Ban size={20} aria-hidden className="text-accent" /> Blokkeer je agenda
        </h4>
        <p className="mt-1 text-sm text-dim">Voor verlof, een privédag of momenten die telefonisch volzet zijn. In een geblokkeerde periode kan niemand boeken.</p>
        <div className="mt-3 grid gap-2">
          {data.blocked
            .filter((b) => b.endsAtMs >= now)
            .map((b) => (
              <div key={b.id} className="flex items-center justify-between gap-3 rounded-panel border border-border bg-surface p-3">
                <p className="text-sm text-text">
                  <strong>{whenLabel(b.startsAtMs)}</strong> tot <strong>{whenLabel(b.endsAtMs)}</strong>
                  {b.reason ? ` — ${b.reason}` : ""}
                </p>
                <button className="rounded-lg p-2 text-danger min-h-9" aria-label="Verwijder geblokkeerde periode" onClick={() => removeBlock.mutate(b.id)} disabled={removeBlock.isPending}>
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            ))}
        </div>
        <div className="mt-3 grid gap-2 rounded-panel border border-border p-3 sm:grid-cols-4">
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
        <h4 className={dashTitleCls}>
          <Ban size={20} aria-hidden className="text-accent" /> Sluitingsdagen en vakantie
        </h4>
        <p className="mt-1 text-sm text-dim">
          Op een gesloten dag kan niemand boeken — ook “Eerst vrij” en de assistent slaan die dagen over.
        </p>
        <div className="mt-3 grid gap-2">
          {data.closures
            .filter((c) => c.endDate >= todayStr())
            .map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-3 rounded-panel border border-border bg-surface p-3">
                <p className="text-sm text-text">
                  <strong>
                    Gesloten van {dayChipLabel(c.startDate, -1)} tot en met {dayChipLabel(c.endDate, -1)}
                  </strong>
                  {c.reason ? ` — ${c.reason}` : ""}
                </p>
                <button className="rounded-lg p-2 text-danger min-h-9" aria-label="Verwijder sluitingsperiode" onClick={() => removeClosure.mutate(c.id)} disabled={removeClosure.isPending}>
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            ))}
        </div>
        <div className="mt-3 grid gap-2 rounded-panel border border-border p-3 sm:grid-cols-3">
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
        <h4 className={dashTitleCls}>
          <Clock size={20} aria-hidden className="text-accent" /> Diensten
        </h4>
        <div className="mt-3 grid gap-2">
          {data.services.map((s) => (
            <DashboardServiceRow key={s.id} service={s} auth={auth} staff={data.staff} />
          ))}
        </div>
        <div className="mt-3 grid gap-2 rounded-panel border border-dashed border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <input aria-label="Naam van de nieuwe dienst" placeholder="Nieuwe dienst" name="label" required minLength={1} maxLength={80} value={newService.label} onChange={(e) => setNewService({ ...newService, label: e.target.value })} className="min-w-36 flex-1 rounded-lg border border-border px-2 py-2" />
            <label className="flex items-center gap-1 text-sm text-dim">
              <input type="number" aria-label="Duur in minuten" name="durationMin" required min={10} max={480} step={5} value={newService.durationMin} onChange={(e) => setNewService({ ...newService, durationMin: Number(e.target.value) })} className="w-20 rounded-lg border border-border px-2 py-2" />
              min
            </label>
            <label className="flex items-center gap-1 text-sm text-dim">
              €
              <input aria-label="Prijs in euro (leeg = geen prijs)" value={newService.priceStr} inputMode="decimal" placeholder="—" onChange={(e) => setNewService({ ...newService, priceStr: e.target.value })} className="w-20 rounded-lg border border-border px-2 py-2" />
            </label>
            <label className="flex items-center gap-1 text-sm text-dim">
              <input type="number" aria-label="Buffertijd in minuten (leeg = standaard van de zaak)" min={0} max={60} value={newService.bufferStr} placeholder="buffer" onChange={(e) => setNewService({ ...newService, bufferStr: e.target.value })} className="w-20 rounded-lg border border-border px-2 py-2" />
              min buffer
            </label>
          </div>
          {data.staff.length > 0 && (
            <fieldset>
              <legend className="text-sm font-semibold text-text">
                Medewerkers voor deze dienst (niets aangevinkt = iedereen)
              </legend>
              <div className="mt-1 flex flex-wrap gap-2">
                {data.staff.map((m) => (
                  <label
                    key={m.id}
                    className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-semibold min-h-9 ${
                      newServiceStaff.includes(m.id)
                        ? "border-accent bg-accent text-on-accent"
                        : "border-border text-text"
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
            <button className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-on-accent disabled:opacity-50 min-h-9" disabled={addService.isPending || !newService.label.trim()} onClick={() => addService.mutate()}>
              <Plus size={14} aria-hidden /> Voeg toe
            </button>
          </div>
        </div>
        <ErrorText error={addService.error} />
      </section>

      <section aria-label="Openingsuren beheren">
        <h4 className="text-lg font-extrabold tracking-tight text-text">Openingsuren</h4>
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
          <p className="mt-2 text-sm text-dim">Uren laden…</p>
        )}
      </section>

      <section aria-label="Profiel beheren">
        <h4 className="text-lg font-extrabold tracking-tight text-text">Profiel van je zaak</h4>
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
            {data.business.category === "restaurant" && (
              <div>
                <label htmlFor="prof-maxparty" className={labelCls}>Maximum aantal personen per online boeking</label>
                <input
                  id="prof-maxparty"
                  type="number"
                  name="maxPartySize"
                  min={1}
                  max={50}
                  value={profile.maxPartySize}
                  onChange={(e) => setProfile({ ...profile, maxPartySize: Math.max(1, Math.min(50, Number(e.target.value) || 1)) })}
                  className={inputCls}
                />
                <p className="mt-1 text-xs text-dim">Grotere groepen kunnen niet online boeken en krijgen de melding om te bellen.</p>
              </div>
            )}
            <div className="rounded-panel border border-border p-3">
              <h5 className="font-bold text-text">Eigen stijl</h5>
              <p className="mt-0.5 text-sm text-dim">Kies een accentkleur en upload een logo: je bedrijfspagina krijgt dan jouw stijl in plaats van overal dezelfde.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="prof-accent" className={labelCls}>Accentkleur</label>
                  <div className="flex items-center gap-2">
                    <input
                      id="prof-accent"
                      type="color"
                      aria-label="Accentkleur kiezen"
                      value={/^#[0-9a-fA-F]{6}$/.test(profile.accentColor) ? profile.accentColor : "#1e3a5f"}
                      onChange={(e) => setProfile({ ...profile, accentColor: e.target.value })}
                      className="h-11 w-14 shrink-0 cursor-pointer rounded-lg border border-border bg-surface p-1"
                    />
                    <input
                      aria-label="Accentkleur als hexcode"
                      placeholder="#1e3a5f (leeg = standaard)"
                      maxLength={7}
                      value={profile.accentColor}
                      onChange={(e) => setProfile({ ...profile, accentColor: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                  <p className="mt-1 text-xs text-dim">Een geldige kleur ziet er zo uit: #RRGGBB, bijvoorbeeld #1e3a5f. Laat leeg voor de standaardkleur.</p>
                  {profile.accentColor.trim() !== "" && (
                    <p className="mt-2 inline-block rounded-lg px-3 py-1.5 text-sm font-bold" style={{ backgroundColor: profile.accentColor, color: accentTextColor(profile.accentColor) }}>
                      Voorbeeld van je kleur
                    </p>
                  )}
                </div>
                <div>
                  <span className={labelCls}>Logo</span>
                  {profile.logoDataUri && (
                    <img src={profile.logoDataUri} alt="Logo van je zaak" className="mb-2 max-h-16 max-w-full rounded-lg object-contain" />
                  )}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    aria-label="Logo uploaden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 1024 * 1024) {
                        alert("Kies een logo kleiner dan 1 MB.");
                        e.target.value = "";
                        return;
                      }
                      try {
                        const dataUri = await readFileAsDataUri(file);
                        setProfile({ ...profile, logoDataUri: dataUri });
                      } catch {
                        alert("Logo kon niet gelezen worden.");
                      }
                      e.target.value = "";
                    }}
                    className="w-full text-sm text-text file:mr-2 file:rounded-lg file:border-0 file:bg-accent file:px-3 file:py-2 file:font-bold file:text-on-accent"
                  />
                  {profile.logoDataUri && (
                    <button type="button" className="mt-2 text-sm font-semibold text-danger" onClick={() => setProfile({ ...profile, logoDataUri: null })}>
                      Logo verwijderen
                    </button>
                  )}
                  <p className="mt-1 text-xs text-dim">JPG, PNG, WebP of GIF, maximaal 1 MB. Het logo wordt in de database bewaard.</p>
                </div>
              </div>
            </div>
            <div className="rounded-panel border border-border p-3">
              <h5 className="font-bold text-text">Feestdagen</h5>
              <label className="mt-2 flex items-start gap-2 text-sm text-text">
                <input
                  type="checkbox"
                  checked={profile.holidaysClosed}
                  onChange={(e) => setProfile({ ...profile, holidaysClosed: e.target.checked })}
                  className="mt-0.5 h-4 w-4"
                />
                <span>
                  Belgische feestdagen automatisch gesloten
                  <span className="block text-xs text-dim">
                    Staat dit aan, dan kan niemand boeken op een feestdag — net als op een sluitingsdag. Zet het uit als je op feestdagen toch open bent.
                  </span>
                </span>
              </label>
              {(data.upcomingHolidays ?? []).length > 0 && (
                <p className="mt-2 text-sm text-dim">
                  Eerstvolgende feestdagen:{" "}
                  {data.upcomingHolidays.map((h) => `${h.label} (${fullDateFmt.format(new Date(`${h.date}T12:00:00`))})`).join(" · ")}.
                </p>
              )}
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

      <ShareSection business={data.business} />
      <BranchesSection
        auth={auth}
        business={data.business}
        rootBusiness={data.rootBusiness}
        branches={data.branches}
        parentBusinessId={data.parentBusinessId}
        onSwitchBusiness={setActiveBusinessId}
      />
      <StaffSection auth={auth} staff={data.staff} staffBlocks={data.staffBlocks} staffVacations={data.staffVacations} />
      <CustomersSection auth={auth} />
      <QuietCustomersSection auth={auth} />
      <StatsSection auth={auth} />
      <PromotionsSection auth={auth} services={data.services} />
      <PackagesSection auth={auth} services={data.services} />
      <PhotosSection auth={auth} photos={data.photos} />
      <ExportSection auth={auth} />
      <ReviewsSection businessId={biz.id} auth={auth} />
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
  const [confirmedWarning, setConfirmedWarning] = useState<string | null>(null);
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

  const handleConfirmed = (b: Booking, warning?: string | null) => {
    setConfirmed(b);
    setConfirmedWarning(warning ?? null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="min-h-dvh bg-bg">
      <div />
      <main className="mx-auto w-full max-w-3xl px-4 pb-32 pt-5 sm:pt-8">
        <p className="text-sm font-semibold text-accent">Kappers, restaurants en schoonheidssalons</p>
        <h1 className="mt-1 text-balance text-3xl font-extrabold tracking-tight text-text sm:text-4xl">
          Boekingsapp
        </h1>

        <div className="mt-4 grid grid-cols-2 gap-2 rounded-panel border border-border bg-surface p-1.5" role="tablist" aria-label="Hoofdweergave">
          <button
            role="tab"
            aria-selected={view === "klant"}
            onClick={() => setView("klant")}
            className={`flex items-center justify-center gap-2 rounded-control px-3 py-2.5 font-bold min-h-11 ${
              view === "klant" ? "bg-accent text-on-accent" : "text-text"
            }`}
          >
            <CalendarCheck size={18} aria-hidden /> Ik wil boeken
          </button>
          <button
            role="tab"
            aria-selected={view === "zaak"}
            onClick={() => setView("zaak")}
            className={`flex items-center justify-center gap-2 rounded-control px-3 py-2.5 font-bold min-h-11 ${
              view === "zaak" ? "bg-accent text-on-accent" : "text-text"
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
                noShowWarning={confirmedWarning}
                onBookMore={() => {
                  setConfirmed(null);
                  setConfirmedWarning(null);
                }}
                onMyBookings={() => {
                  setConfirmed(null);
                  setConfirmedWarning(null);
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
            <MyBookings onConfirmed={handleConfirmed} />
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
                    className={`rounded-control px-3 py-2.5 font-bold min-h-11 ${zaakTab === "register" ? "bg-accent text-on-accent" : "border border-border bg-surface text-text"}`}
                  >
                    Zaak aanmelden
                  </button>
                  <button
                    role="tab"
                    aria-selected={zaakTab === "login"}
                    onClick={() => setZaakTab("login")}
                    className={`rounded-control px-3 py-2.5 font-bold min-h-11 ${zaakTab === "login" ? "bg-accent text-on-accent" : "border border-border bg-surface text-text"}`}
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
      <footer className="mx-auto mt-12 w-full max-w-3xl border-t border-border px-4 pb-32 pt-6 text-center text-sm text-dim">
        <p className="font-bold text-text">Boekingsapp</p>
        <p>Kappers, restaurants en schoonheidssalons — de eerste vrije plek bij jou in de buurt, zonder rondbellen.</p>
      </footer>
      {view === "klant" && <AiChat onConfirmed={handleConfirmed} />}
    </div>
  );
}
