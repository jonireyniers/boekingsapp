import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarCheck, ChevronLeft, Clock, MapPin, Star } from "lucide-react";
import { api, type ApiResponse } from "../api";
import { kapperImg, restaurantImg, schoonheidImg } from "../assets/images";
import {
  accentTextColor,
  addDaysStr,
  cardCls,
  clearCustomerPreferences,
  dayChipLabel,
  discountedPriceCentsClient,
  fullDateFmt,
  ghostBtn,
  inputCls,
  labelCls,
  loadCustomerPreferences,
  priceLabel,
  promoAppliesTo,
  saveCustomerPreferences,
  timeFmt,
  todayStr,
  WEEKDAYS,
  type CustomerPreferences,
} from "../lib";
import { formatReviewDate, Stars } from "./Stars";

type Booking = ApiResponse<typeof api, "myBookings">["bookings"][number];
type BizDetail = ApiResponse<typeof api, "getBusiness">;

const CATEGORY_IMAGES: Record<string, string> = {
  kapper: kapperImg,
  restaurant: restaurantImg,
  schoonheid: schoonheidImg,
};

function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : "Er ging iets mis. Probeer opnieuw.";
  return (
    <p role="alert" className="mt-2 text-sm font-medium text-danger">
      {msg}
    </p>
  );
}

/** Volledige zaakpagina: info, score + reviews, diensten, medewerkerkeuze en tijdsloten. */
export function BusinessPage({
  businessId,
  initialServiceId,
  customerName,
  customerPhone,
  onConfirmed,
  onBack,
  isFavorite,
  onToggleFavorite,
}: {
  businessId: number;
  initialServiceId?: number;
  customerName: string;
  customerPhone: string;
  onConfirmed: (b: Booking, noShowWarning?: string | null) => void;
  onBack: () => void;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
}) {
  const detail = useQuery({ queryKey: ["business", businessId], queryFn: () => api.getBusiness({ businessId }) });
  const [serviceId, setServiceId] = useState<number | undefined>(initialServiceId);
  /** Gekozen pakket (batch 6); een pakket sluit een losse dienst uit. */
  const [packageId, setPackageId] = useState<number | undefined>(undefined);
  const [staffId, setStaffId] = useState<number | undefined>(undefined);
  const [dayOffset, setDayOffset] = useState(0);
  const dateStr = addDaysStr(todayStr(), dayOffset);
  const [name, setName] = useState(customerName);
  const [phone, setPhone] = useState(customerPhone);
  /** Aantal personen (alleen restaurants): standaard 2. */
  const [partySize, setPartySize] = useState(2);
  /** Wens van de klant bij de boeking ("graag geen föhn", …). */
  const [wish, setWish] = useState("");
  /** Naam van de persoon voor wie deze boeking is (batch 6). */
  const [bookedFor, setBookedFor] = useState("");
  const [slotError, setSlotError] = useState<string | null>(null);
  const [waitlistSuccess, setWaitlistSuccess] = useState(false);
  /** Vaste voorkeuren van de klant (batch 7, uit localStorage). */
  const [prefs, setPrefs] = useState<CustomerPreferences | null>(() => loadCustomerPreferences());
  const [prefsSaved, setPrefsSaved] = useState(false);
  const prefsAppliedRef = useRef(false);

  const biz: BizDetail["business"] | undefined = detail.data?.business;
  const services = detail.data?.services ?? [];
  const packages = detail.data?.packages ?? [];
  const busyLevel = detail.data?.busyLevel;
  const staff = detail.data?.staff ?? [];
  const photos = detail.data?.photos ?? [];
  const promotions = detail.data?.promotions ?? [];
  const selectedPackage = packages.find((p) => p.id === packageId);
  const service = selectedPackage ? undefined : (services.find((s) => s.id === serviceId) ?? services[0]);
  // Prijs na korting voor de gekozen dag (bv. dinsdag −10% op knippen).
  const priceFor = (s: { id: number; priceCents: number | null }) =>
    discountedPriceCentsClient(s.priceCents, promotions, s.id, dateStr);
  const servicePrice = service ? priceFor(service) : null;

  useEffect(() => {
    if (service && serviceId !== service.id && initialServiceId === undefined) setServiceId(service.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services.length]);

  // Bij een andere zaak: voorkeuren opnieuw lezen (de pagina blijft
  // dezelfde component zonder key).
  useEffect(() => {
    setPrefs(loadCustomerPreferences());
    setPrefsSaved(false);
    prefsAppliedRef.current = false;
  }, [businessId]);

  // Vaste voorkeuren (batch 7): dienst en medewerker automatisch als
  // standaardkeuze invullen, één keer als de zaak geladen is. Een
  // deeplink naar een specifieke dienst wint van de voorkeuren; een
  // voorkeur voor een andere zaak of een verdwenen dienst/medewerker
  // wordt stil genegeerd. Loopt na het effect hierboven, zodat de
  // voorkeur wint van de eerste dienst in de lijst.
  useEffect(() => {
    if (prefsAppliedRef.current || !detail.data || initialServiceId !== undefined) return;
    const saved = prefs;
    if (!saved || saved.businessId !== businessId) return;
    prefsAppliedRef.current = true;
    if (saved.templateId) {
      const match = services.find((s) => s.templateId === saved.templateId);
      if (match) {
        setPackageId(undefined);
        setServiceId(match.id);
        if (saved.staffId !== null) {
          const staffOk =
            match.staffIds.length === 0 || match.staffIds.includes(saved.staffId);
          if (staffOk && staff.some((m) => m.id === saved.staffId)) setStaffId(saved.staffId);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data]);

  // Medewerkers die deze dienst uitvoeren (lege staffIds = iedereen).
  // Bij een pakket: alleen medewerkers die alle diensten van het pakket
  // uitvoeren (doorsnede).
  const packageEligibleStaff = selectedPackage
    ? staff.filter((m) =>
        selectedPackage.services.every((ps) => {
          const svc = services.find((s) => s.id === ps.id);
          return !svc || svc.staffIds.length === 0 || svc.staffIds.includes(m.id);
        }),
      )
    : null;
  const eligibleStaff =
    packageEligibleStaff ??
    (service && service.staffIds.length > 0 ? staff.filter((m) => service.staffIds.includes(m.id)) : staff);
  const chosenStaff = staffId !== undefined ? eligibleStaff.find((m) => m.id === staffId) : undefined;

  const slots = useQuery({
    queryKey: ["slots", businessId, service?.id ?? null, selectedPackage?.id ?? null, dateStr, staffId ?? null],
    queryFn: () =>
      selectedPackage
        ? api.getSlots({ businessId, packageId: selectedPackage.id, date: dateStr, staffId: staffId ?? undefined })
        : api.getSlots({ businessId, serviceId: service!.id, date: dateStr, staffId: staffId ?? undefined }),
    enabled: !!service || !!selectedPackage,
  });

  const bookSlot = useMutation({
    mutationFn: async (startsAtMs: number) => {
      if (!biz) throw new Error("Kies eerst een dienst.");
      if (selectedPackage) {
        return await api.bookSlot({
          businessId: biz.id,
          packageId: selectedPackage.id,
          startsAtMs,
          name: name.trim(),
          phone: phone.trim(),
          staffId: staffId ?? undefined,
          partySize: biz.category === "restaurant" ? partySize : undefined,
          wish: wish.trim() || undefined,
          bookedFor: bookedFor.trim() || undefined,
        });
      }
      if (!service) throw new Error("Kies eerst een dienst.");
      return await api.bookSlot({
        businessId: biz.id,
        serviceId: service.id,
        startsAtMs,
        name: name.trim(),
        phone: phone.trim(),
        staffId: staffId ?? undefined,
        partySize: biz.category === "restaurant" ? partySize : undefined,
        wish: wish.trim() || undefined,
        bookedFor: bookedFor.trim() || undefined,
      });
    },
    onSuccess: (r) => {
      setSlotError(null);
      onConfirmed(r.booking, r.noShowWarning);
    },
    onError: (e) => setSlotError(e instanceof Error ? e.message : "Boeken is niet gelukt."),
  });

  const addWaitlist = useMutation({
    mutationFn: async () => {
      if (!service || !biz) throw new Error("Kies eerst een dienst.");
      return await api.addWaitlistEntry({
        businessId: biz.id,
        serviceId: service.id,
        date: dateStr,
        name: name.trim(),
        phone: phone.trim(),
      });
    },
    onSuccess: () => setWaitlistSuccess(true),
  });

  if (detail.isLoading) return <p className="mt-4 text-dim">Zaak laden…</p>;
  if (detail.error || !detail.data || !biz) {
    return (
      <div className="mt-4">
        <ErrorText error={detail.error ?? new Error("Zaak niet gevonden.")} />
        <button className={`${ghostBtn} mt-3`} onClick={onBack}>
          <ChevronLeft size={16} aria-hidden /> Terug naar het overzicht
        </button>
      </div>
    );
  }

  const minPrice = services.reduce<number | null>((acc, s) => {
    if (s.priceCents === null) return acc;
    return acc === null ? s.priceCents : Math.min(acc, s.priceCents);
  }, null);
  const hoursByDay = new Map<number, BizDetail["hours"]>();
  for (const h of detail.data.hours) {
    const list = hoursByDay.get(h.weekday) ?? [];
    list.push(h);
    hoursByDay.set(h.weekday, list);
  }

  return (
    <article
      className={cardCls}
      // Eigen stijl van de zaak: de accentkleur overschrijft de
      // standaardkleur voor deze pagina; de tekstkleur wordt gekozen op
      // basis van de helderheid, zodat de pagina leesbaar blijft wat de
      // zaak ook kiest. Een ongeldige of lege kleur valt terug op de
      // standaardkleur (de server valideert bij het bewaren).
      style={
        biz.accentColor && /^#[0-9a-fA-F]{6}$/.test(biz.accentColor)
          ? ({ "--accent": biz.accentColor, "--on-accent": accentTextColor(biz.accentColor) } as CSSProperties)
          : undefined
      }
    >
      <button className={ghostBtn} onClick={onBack}>
        <ChevronLeft size={16} aria-hidden /> Alle zaken
      </button>

      {photos.length > 0 ? (
        <>
          <img
            src={photos[0]!.dataUri}
            alt=""
            className="mt-4 h-40 w-full rounded-panel object-cover sm:h-52"
          />
          {photos.length > 1 && (
            <div className="mt-2 grid grid-cols-4 gap-2">
              {photos.slice(1).map((p) => (
                <img key={p.id} src={p.dataUri} alt="" className="h-16 w-full rounded-control object-cover sm:h-20" />
              ))}
            </div>
          )}
        </>
      ) : (
        <img
          src={CATEGORY_IMAGES[biz.category]}
          alt=""
          className="mt-4 h-40 w-full rounded-panel object-cover sm:h-52"
        />
      )}
      <div className="mt-4 flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {biz.logoDataUri && (
            <img src={biz.logoDataUri} alt={`Logo van ${biz.name}`} className="h-12 w-12 shrink-0 rounded-control object-contain" />
          )}
          <h3 className="text-2xl font-extrabold tracking-tight text-text">{biz.name}</h3>
        </div>
        {onToggleFavorite && (
          <button
            onClick={onToggleFavorite}
            aria-pressed={isFavorite ?? false}
            aria-label={isFavorite ? "Verwijder uit favorieten" : "Bewaar als favoriet"}
            className="min-h-10 min-w-10 shrink-0 rounded-control border border-border p-2.5 text-text"
          >
            <Star size={20} aria-hidden className={isFavorite ? "fill-amber-400 text-amber-400" : ""} />
          </button>
        )}
      </div>
      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-dim">
        <span className="flex items-center gap-1">
          <MapPin size={14} aria-hidden /> {biz.address}
          {biz.postcode ? `, ${biz.postcode}` : ""} {biz.city}
        </span>
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-2">
        <Stars rating={biz.ratingAvg} />
        <span className="text-sm text-dim">
          {biz.reviewCount > 0 ? `${biz.reviewCount} ${biz.reviewCount === 1 ? "beoordeling" : "beoordelingen"}` : ""}
        </span>
        {minPrice !== null && (
          <span className="text-sm font-semibold text-text">Vanaf {priceLabel(minPrice)}</span>
        )}
      </p>
      {biz.blurb && <p className="mt-2 text-text">{biz.blurb}</p>}
      <p className="mt-2 flex items-center gap-1 text-sm text-dim">
        <Clock size={14} aria-hidden /> Gratis annuleren tot {biz.cancelHours} uur vooraf
      </p>
      {/* Hoe druk is het nu (batch 6): momentopname van vandaag, geen voorspelling. */}
      {busyLevel && (
        <p className="mt-2 flex items-center gap-2 text-sm" title="Momentopname van vandaag — geen voorspelling.">
          <span
            aria-hidden
            className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
              busyLevel.level === "druk"
                ? "bg-red-500"
                : busyLevel.level === "normaal"
                  ? "bg-amber-500"
                  : busyLevel.level === "rustig"
                    ? "bg-emerald-500"
                    : "bg-gray-400"
            }`}
          />
          <span className="font-semibold text-text">
            {busyLevel.level === "druk"
              ? "Nu druk"
              : busyLevel.level === "normaal"
                ? "Nu normaal druk"
                : busyLevel.level === "rustig"
                  ? "Nu rustig"
                  : "Vandaag gesloten"}
          </span>
          <span className="text-dim">
            {busyLevel.level === "druk"
              ? "— vandaag is al voor een groot deel vol"
              : busyLevel.level === "normaal"
                ? "— er is vandaag nog plaats"
                : busyLevel.level === "rustig"
                  ? "— er is vandaag nog ruim plaats"
                  : ""}
          </span>
        </p>
      )}

      {/* Acties */}
      {promotions.length > 0 && (
        <>
          <h4 className="mt-6 text-lg font-extrabold tracking-tight text-text">Acties</h4>
          <ul className="mt-2 grid gap-2">
            {promotions.map((p) => {
              const appliesSelectedDay = services.some((s) => promoAppliesTo(p, s.id, dateStr));
              return (
                <li
                  key={p.id}
                  className="rounded-panel border border-accent bg-bg p-3"
                >
                  <p className="font-bold text-text">
                    {p.title ? `${p.title} · ` : ""}
                    {p.label}
                  </p>
                  <p className="mt-0.5 text-sm text-dim">
                    Geldig t/m {fullDateFmt.format(new Date(`${p.endDate}T12:00:00`))}
                    {appliesSelectedDay ? " · geldt op de gekozen dag" : ""}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {/* Diensten */}
      <h4 className="mt-6 text-lg font-extrabold tracking-tight text-text">Diensten</h4>
      <div className="mt-2 grid gap-2">
        {services.map((s) => {
          const discounted = priceFor(s);
          const hasDiscount = discounted !== null && discounted !== s.priceCents;
          return (
            <button
              key={s.id}
              onClick={() => {
                setServiceId(s.id);
                setPackageId(undefined);
                setStaffId(undefined);
                setWaitlistSuccess(false);
              }}
              aria-pressed={service?.id === s.id}
              className={`flex items-center justify-between gap-3 rounded-panel border p-3 text-left ${
                service?.id === s.id
                  ? "border-accent bg-bg ring-1 ring-accent"
                  : "border-border"
              }`}
            >
              <span>
                <span className="block font-bold text-text">{s.label}</span>
                <span className="block text-sm text-dim">{s.durationMin} min</span>
              </span>
              <span className="font-bold text-text">
                {hasDiscount ? (
                  <>
                    {priceLabel(discounted)}{" "}
                    <span className="font-normal text-dim line-through">{priceLabel(s.priceCents)}</span>
                  </>
                ) : (
                  priceLabel(s.priceCents) ?? "Geen prijs"
                )}
              </span>
            </button>
          );
        })}
        {services.length === 0 && <p className="text-sm text-dim">Deze zaak biedt momenteel geen diensten aan.</p>}
      </div>

      {/* Pakketten (batch 6): meerdere diensten, één boeking, één prijs. */}
      {packages.length > 0 && (
        <>
          <h4 className="mt-6 text-lg font-extrabold tracking-tight text-text">Pakketten</h4>
          <div className="mt-2 grid gap-2">
            {packages.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  setPackageId(p.id);
                  setServiceId(undefined);
                  setStaffId(undefined);
                  setWaitlistSuccess(false);
                }}
                aria-pressed={selectedPackage?.id === p.id}
                className={`flex items-center justify-between gap-3 rounded-panel border p-3 text-left ${
                  selectedPackage?.id === p.id
                    ? "border-accent bg-bg ring-1 ring-accent"
                    : "border-border"
                }`}
              >
                <span>
                  <span className="block font-bold text-text">{p.label}</span>
                  <span className="block text-sm text-dim">
                    {p.services.map((s) => s.label).join(" + ")} · {p.durationMin} min
                  </span>
                </span>
                <span className="font-bold text-text">{priceLabel(p.priceCents) ?? "Geen prijs"}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {/* Medewerker */}
      {(service || selectedPackage) && staff.length > 0 && (
        <div className="mt-5">
          <label htmlFor="biz-staff" className={labelCls}>
            Medewerker
          </label>
          <select
            id="biz-staff"
            value={staffId ?? ""}
            onChange={(e) => setStaffId(e.target.value ? Number(e.target.value) : undefined)}
            className={inputCls}
          >
            <option value="">Om het even wie (eerst vrij)</option>
            {eligibleStaff.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.role ? ` — ${m.role}` : ""}
              </option>
            ))}
          </select>
          {eligibleStaff.length === 0 && (
            <p className="mt-1 text-sm text-dim">Geen medewerker gekoppeld aan deze dienst.</p>
          )}
          {chosenStaff && (
            <p className="mt-1 text-sm text-dim">
              Je boekt bij {chosenStaff.name}
              {chosenStaff.role ? ` (${chosenStaff.role})` : ""}.
            </p>
          )}
        </div>
      )}

      {/* Vaste voorkeuren (batch 7): huidige keuze bewaren of wissen.
          Een pakket heeft geen vaste voorkeur (alleen losse diensten). */}
      {service && !selectedPackage && (
        <div className="mt-5 rounded-panel border border-border p-3">
          <p className="font-semibold text-text">Mijn voorkeuren</p>
          {prefs?.businessId === businessId && prefs.templateId && (
            <p className="mt-1 text-sm text-dim">
              Je voorkeur hier: {prefs.templateLabel ?? "deze dienst"}
              {prefs.staffName ? ` bij ${prefs.staffName}` : ""}.
            </p>
          )}
          <p className="mt-1 text-sm text-dim">
            Bewaar je huidige keuze als voorkeur: die wordt dan automatisch ingevuld bij je volgende boeking, hier en
            in de chat.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              className={ghostBtn}
              onClick={() => {
                const chosen = staffId !== undefined ? staff.find((m) => m.id === staffId) : undefined;
                const next: CustomerPreferences = {
                  businessId,
                  staffId: chosen?.id ?? null,
                  staffName: chosen ? chosen.name.split(" ")[0]! : null,
                  category: biz.category,
                  templateId: service.templateId ?? null,
                  templateLabel: service.label,
                };
                saveCustomerPreferences(next);
                setPrefs(next);
                setPrefsSaved(true);
              }}
            >
              Bewaar als mijn voorkeur
            </button>
            {prefs && (
              <button
                className={ghostBtn}
                onClick={() => {
                  clearCustomerPreferences();
                  setPrefs(null);
                  setPrefsSaved(false);
                }}
              >
                Wis voorkeuren
              </button>
            )}
          </div>
          {prefsSaved && (
            <p className="mt-2 text-sm font-semibold text-accent" role="status">
              Opgeslagen als je voorkeur.
            </p>
          )}
        </div>
      )}

      {/* Aantal personen (alleen restaurants) */}
      {service && biz.category === "restaurant" && (
        <div className="mt-5">
          <label htmlFor="biz-party" className={labelCls}>
            Aantal personen
          </label>
          <input
            id="biz-party"
            type="number"
            min={1}
            max={biz.maxPartySize}
            value={partySize}
            onChange={(e) => setPartySize(Math.max(1, Math.min(biz.maxPartySize, Number(e.target.value) || 1)))}
            className={inputCls}
          />
          <p className="mt-1 text-xs text-dim">
            Meer dan {biz.maxPartySize} personen? Bel de zaak even op{biz.phone ? ` ${biz.phone}` : ""}.
          </p>
        </div>
      )}

      {/* Datum en tijdsloten */}
      {(service || selectedPackage) && (
        <div className="mt-5">
          <p className={labelCls}>Kies een dag</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Kies een dag">
            {Array.from({ length: 14 }, (_, i) => {
              const ds = addDaysStr(todayStr(), i);
              return (
                <button
                  key={ds}
                  onClick={() => {
                    setDayOffset(i);
                    setWaitlistSuccess(false);
                  }}
                  aria-pressed={dayOffset === i}
                  className={`rounded-full px-3 py-2 text-sm font-semibold min-h-9 ${
                    dayOffset === i
                      ? "bg-accent text-on-accent"
                      : "border border-border text-text"
                  }`}
                >
                  {dayChipLabel(ds, i)}
                </button>
              );
            })}
          </div>

          <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
            {slots.isLoading && <p className="col-span-full text-sm text-dim">Tijden laden…</p>}
            {!slots.isLoading && (slots.data?.slots ?? []).length === 0 && (
              <p className="col-span-full text-sm text-dim">
                Geen vrije plekken op deze dag{chosenStaff ? ` bij ${chosenStaff.name}` : ""}. Kies een andere dag.
              </p>
            )}
            {(slots.data?.slots ?? []).map((slot) => (
              <button
                key={`${slot.startsAtMs}-${slot.staffId ?? "any"}`}
                disabled={slot.freeSeats <= 0 || bookSlot.isPending || !name.trim() || phone.trim().length < 6}
                onClick={() => bookSlot.mutate(slot.startsAtMs)}
                className="rounded-control border border-border px-2 py-2.5 text-center disabled:opacity-40"
                aria-label={`Boek om ${timeFmt.format(new Date(slot.startsAtMs))}${slot.staffName ? ` bij ${slot.staffName}` : ""}${slot.freeSeats <= 0 ? " (volzet)" : ""}`}
              >
                <span className="block font-bold text-text">{timeFmt.format(new Date(slot.startsAtMs))}</span>
                <span className="block text-xs text-dim">
                  {slot.freeSeats <= 0
                    ? "Volzet"
                    : slot.freeSeats < slot.totalSeats
                      ? `Nog ${slot.freeSeats} vrij`
                      : "Vrij"}
                </span>
                {slot.staffName && staffId === undefined && (
                  <span className="block truncate text-xs text-dim">{slot.staffName}</span>
                )}
              </button>
            ))}
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <input
              aria-label="Jouw naam"
              placeholder="Jouw naam"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputCls}
            />
            <input
              aria-label="Jouw telefoonnummer"
              placeholder="Telefoonnummer"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className={inputCls}
            />
          </div>
          <input
            aria-label="Wens bij je boeking (optioneel)"
            placeholder="Wens? Bijvoorbeeld: graag geen föhn"
            maxLength={200}
            value={wish}
            onChange={(e) => setWish(e.target.value)}
            className={`${inputCls} mt-2`}
          />
          <input
            aria-label="Boek je voor iemand anders? (optioneel)"
            placeholder="Boek je voor iemand anders? Bijvoorbeeld: mijn moeder"
            maxLength={80}
            value={bookedFor}
            onChange={(e) => setBookedFor(e.target.value)}
            className={`${inputCls} mt-2`}
          />
          {service && !slots.isLoading && (slots.data?.slots ?? []).every((s) => s.freeSeats <= 0) && (
            <div className="mt-3 rounded-panel border border-dashed border-border p-3">
              <p className="font-bold text-text">Geen plek vrij op deze dag?</p>
              <p className="mt-1 text-sm text-dim">
                Zet je op de wachtlijst voor {service.label} op {dayChipLabel(dateStr, dayOffset)}. Zodra er een plek
                vrijkomt, neemt de zaak contact met je op.
              </p>
              {waitlistSuccess ? (
                <p className="mt-2 text-sm font-semibold text-accent">
                  Je staat op de wachtlijst. De zaak neemt contact met je op zodra er een plek vrijkomt.
                </p>
              ) : (
                <>
                  <button
                    className={`${ghostBtn} mt-2`}
                    disabled={addWaitlist.isPending || !name.trim() || phone.trim().length < 6}
                    onClick={() => addWaitlist.mutate()}
                  >
                    Zet me op de wachtlijst
                  </button>
                  <ErrorText error={addWaitlist.error} />
                </>
              )}
            </div>
          )}
          {(!name.trim() || phone.trim().length < 6) && (
            <p className="mt-1 text-xs text-dim">
              Vul je naam en telefoonnummer in, tik daarna op een vrij tijdstip om te boeken.
            </p>
          )}
          <ErrorText error={slotError ? new Error(slotError) : slots.error} />
          {service && (
            <p className="mt-2 flex items-center gap-1 text-sm text-dim">
              <CalendarCheck size={14} aria-hidden /> {service.label} · {service.durationMin} min
              {servicePrice !== null && servicePrice !== service.priceCents ? (
                <>
                  {" · "}
                  {priceLabel(servicePrice)}{" "}
                  <span className="line-through">{priceLabel(service.priceCents)}</span>
                </>
              ) : priceLabel(service.priceCents) ? (
                ` · ${priceLabel(service.priceCents)}`
              ) : (
                ""
              )}
            </p>
          )}
          {selectedPackage && (
            <p className="mt-2 flex items-center gap-1 text-sm text-dim">
              <CalendarCheck size={14} aria-hidden /> {selectedPackage.label} · {selectedPackage.durationMin} min
              {priceLabel(selectedPackage.priceCents) ? ` · ${priceLabel(selectedPackage.priceCents)}` : ""}
            </p>
          )}
        </div>
      )}

      {/* Openingsuren */}
      <h4 className="mt-6 text-lg font-extrabold tracking-tight text-text">Openingsuren</h4>
      <ul className="mt-2 grid gap-1 text-sm">
        {[1, 2, 3, 4, 5, 6, 0].map((wd) => {
          const rows = hoursByDay.get(wd) ?? [];
          return (
            <li key={wd} className="flex justify-between gap-3 border-b border-border pb-1 text-text">
              <span className="font-semibold">{WEEKDAYS[wd]}</span>
              <span className="text-right text-dim">
                {rows.length === 0
                  ? "Gesloten"
                  : rows
                      .map(
                        (h) =>
                          `${h.open}–${h.close}${h.breakStart && h.breakEnd ? ` (pauze ${h.breakStart}–${h.breakEnd})` : ""}`,
                      )
                      .join(" · ")}
              </span>
            </li>
          );
        })}
      </ul>

      {/* Reviews */}
      <h4 className="mt-6 flex items-center gap-2 text-lg font-extrabold tracking-tight text-text">
        <Star size={18} aria-hidden className="text-accent" /> Beoordelingen
        {biz.reviewCount > 0 && (
          <span className="text-sm font-semibold text-dim">
            ({biz.reviewCount} · gemiddeld {biz.ratingAvg?.toFixed(1) ?? "—"}/5)
          </span>
        )}
      </h4>
      {(detail.data?.reviews ?? []).length === 0 ? (
        <p className="mt-2 text-sm text-dim">Nog geen beoordelingen voor deze zaak.</p>
      ) : (
        <ul className="mt-2 grid gap-2">
          {detail.data?.reviews.map((r) => (
            <li key={r.id} className="rounded-panel border border-border p-3">
              <p className="flex items-center gap-2">
                <span className="flex" aria-label={`${r.rating} van 5 sterren`}>
                  {[1, 2, 3, 4, 5].map((i) => (
                    <Star
                      key={i}
                      size={14}
                      className={i <= r.rating ? "fill-amber-400 text-amber-400" : "fill-none text-border"}
                    />
                  ))}
                </span>
                <span className="text-sm font-semibold text-text">{r.customerName}</span>
                <span className="text-xs text-dim">{formatReviewDate(r.createdAtMs)}</span>
              </p>
              {r.text && <p className="mt-1 text-sm text-text">{r.text}</p>}
              {r.reply && (
                <p className="mt-2 rounded-control bg-bg p-2 text-sm text-text">
                  <span className="font-semibold">Reactie van {biz.name}: </span>
                  {r.reply.text}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs text-dim">
        Laatste update: {fullDateFmt.format(new Date(Date.now()))} · Annuleren kan gratis tot {biz.cancelHours} uur vooraf.
      </p>
    </article>
  );
}
