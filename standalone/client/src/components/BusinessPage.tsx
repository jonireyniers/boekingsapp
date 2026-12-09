import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarCheck, ChevronLeft, Clock, MapPin, Star } from "lucide-react";
import { api, type ApiResponse } from "../api";
import { kapperImg, restaurantImg, schoonheidImg } from "../assets/images";
import {
  addDaysStr,
  dayChipLabel,
  fullDateFmt,
  ghostBtn,
  inputCls,
  labelCls,
  priceLabel,
  timeFmt,
  todayStr,
  WEEKDAYS,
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
    <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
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
}: {
  businessId: number;
  initialServiceId?: number;
  customerName: string;
  customerPhone: string;
  onConfirmed: (b: Booking) => void;
  onBack: () => void;
}) {
  const detail = useQuery({ queryKey: ["business", businessId], queryFn: () => api.getBusiness({ businessId }) });
  const [serviceId, setServiceId] = useState<number | undefined>(initialServiceId);
  const [staffId, setStaffId] = useState<number | undefined>(undefined);
  const [dayOffset, setDayOffset] = useState(0);
  const dateStr = addDaysStr(todayStr(), dayOffset);
  const [name, setName] = useState(customerName);
  const [phone, setPhone] = useState(customerPhone);
  const [slotError, setSlotError] = useState<string | null>(null);
  const [waitlistSuccess, setWaitlistSuccess] = useState(false);

  const biz: BizDetail["business"] | undefined = detail.data?.business;
  const services = detail.data?.services ?? [];
  const staff = detail.data?.staff ?? [];
  const service = services.find((s) => s.id === serviceId) ?? services[0];

  useEffect(() => {
    if (service && serviceId !== service.id && initialServiceId === undefined) setServiceId(service.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services.length]);

  // Medewerkers die deze dienst uitvoeren (lege staffIds = iedereen).
  const eligibleStaff =
    service && service.staffIds.length > 0 ? staff.filter((m) => service.staffIds.includes(m.id)) : staff;
  const chosenStaff = staffId !== undefined ? eligibleStaff.find((m) => m.id === staffId) : undefined;

  const slots = useQuery({
    queryKey: ["slots", businessId, service?.id, dateStr, staffId ?? null],
    queryFn: () =>
      api.getSlots({ businessId, serviceId: service!.id, date: dateStr, staffId: staffId ?? undefined }),
    enabled: !!service,
  });

  const bookSlot = useMutation({
    mutationFn: async (startsAtMs: number) => {
      if (!service || !biz) throw new Error("Kies eerst een dienst.");
      return await api.bookSlot({
        businessId: biz.id,
        serviceId: service.id,
        startsAtMs,
        name: name.trim(),
        phone: phone.trim(),
        staffId: staffId ?? undefined,
      });
    },
    onSuccess: (r) => {
      setSlotError(null);
      onConfirmed(r.booking);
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

  if (detail.isLoading) return <p className="mt-4 text-[var(--dim)]">Zaak laden…</p>;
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
    <article className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
      <button className={ghostBtn} onClick={onBack}>
        <ChevronLeft size={16} aria-hidden /> Alle zaken
      </button>

      <img
        src={CATEGORY_IMAGES[biz.category]}
        alt=""
        className="mt-4 h-40 w-full rounded-2xl object-cover sm:h-52"
      />
      <h3 className="mt-4 text-2xl font-extrabold tracking-tight text-[var(--text)]">{biz.name}</h3>
      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[var(--dim)]">
        <span className="flex items-center gap-1">
          <MapPin size={14} aria-hidden /> {biz.address}
          {biz.postcode ? `, ${biz.postcode}` : ""} {biz.city}
        </span>
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-2">
        <Stars rating={biz.ratingAvg} />
        <span className="text-sm text-[var(--dim)]">
          {biz.reviewCount > 0 ? `${biz.reviewCount} ${biz.reviewCount === 1 ? "beoordeling" : "beoordelingen"}` : ""}
        </span>
        {minPrice !== null && (
          <span className="text-sm font-semibold text-[var(--text)]">Vanaf {priceLabel(minPrice)}</span>
        )}
      </p>
      {biz.blurb && <p className="mt-2 text-[var(--text)]">{biz.blurb}</p>}
      <p className="mt-2 flex items-center gap-1 text-sm text-[var(--dim)]">
        <Clock size={14} aria-hidden /> Gratis annuleren tot {biz.cancelHours} uur vooraf
      </p>

      {/* Diensten */}
      <h4 className="mt-6 text-lg font-extrabold text-[var(--text)]">Diensten</h4>
      <div className="mt-2 grid gap-2">
        {services.map((s) => (
          <button
            key={s.id}
            onClick={() => {
              setServiceId(s.id);
              setStaffId(undefined);
              setWaitlistSuccess(false);
            }}
            aria-pressed={service?.id === s.id}
            className={`flex items-center justify-between gap-3 rounded-2xl border p-3 text-left ${
              service?.id === s.id
                ? "border-[var(--accent)] bg-[var(--bg)] ring-1 ring-[var(--accent)]"
                : "border-[var(--border)]"
            }`}
          >
            <span>
              <span className="block font-bold text-[var(--text)]">{s.label}</span>
              <span className="block text-sm text-[var(--dim)]">{s.durationMin} min</span>
            </span>
            <span className="font-bold text-[var(--text)]">{priceLabel(s.priceCents) ?? "Geen prijs"}</span>
          </button>
        ))}
        {services.length === 0 && <p className="text-sm text-[var(--dim)]">Deze zaak biedt momenteel geen diensten aan.</p>}
      </div>

      {/* Medewerker */}
      {service && staff.length > 0 && (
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
            <p className="mt-1 text-sm text-[var(--dim)]">Geen medewerker gekoppeld aan deze dienst.</p>
          )}
          {chosenStaff && (
            <p className="mt-1 text-sm text-[var(--dim)]">
              Je boekt bij {chosenStaff.name}
              {chosenStaff.role ? ` (${chosenStaff.role})` : ""}.
            </p>
          )}
        </div>
      )}

      {/* Datum en tijdsloten */}
      {service && (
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
              <p className="col-span-full text-sm text-[var(--dim)]">
                Geen vrije plekken op deze dag{chosenStaff ? ` bij ${chosenStaff.name}` : ""}. Kies een andere dag.
              </p>
            )}
            {(slots.data?.slots ?? []).map((slot) => (
              <button
                key={`${slot.startsAtMs}-${slot.staffId ?? "any"}`}
                disabled={slot.freeSeats <= 0 || bookSlot.isPending || !name.trim() || phone.trim().length < 6}
                onClick={() => bookSlot.mutate(slot.startsAtMs)}
                className="rounded-xl border border-[var(--border)] px-2 py-2.5 text-center disabled:opacity-40"
                aria-label={`Boek om ${timeFmt.format(new Date(slot.startsAtMs))}${slot.staffName ? ` bij ${slot.staffName}` : ""}${slot.freeSeats <= 0 ? " (volzet)" : ""}`}
              >
                <span className="block font-bold text-[var(--text)]">{timeFmt.format(new Date(slot.startsAtMs))}</span>
                <span className="block text-xs text-[var(--dim)]">
                  {slot.freeSeats <= 0
                    ? "Volzet"
                    : slot.freeSeats < slot.totalSeats
                      ? `Nog ${slot.freeSeats} vrij`
                      : "Vrij"}
                </span>
                {slot.staffName && staffId === undefined && (
                  <span className="block truncate text-xs text-[var(--dim)]">{slot.staffName}</span>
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
          {service && !slots.isLoading && (slots.data?.slots ?? []).every((s) => s.freeSeats <= 0) && (
            <div className="mt-3 rounded-2xl border border-dashed border-[var(--border)] p-3">
              <p className="font-bold text-[var(--text)]">Geen plek vrij op deze dag?</p>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Zet je op de wachtlijst voor {service.label} op {dayChipLabel(dateStr, dayOffset)}. Zodra er een plek
                vrijkomt, neemt de zaak contact met je op.
              </p>
              {waitlistSuccess ? (
                <p className="mt-2 text-sm font-semibold text-[var(--accent)]">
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
            <p className="mt-1 text-xs text-[var(--dim)]">
              Vul je naam en telefoonnummer in, tik daarna op een vrij tijdstip om te boeken.
            </p>
          )}
          <ErrorText error={slotError ? new Error(slotError) : slots.error} />
          {service && (
            <p className="mt-2 flex items-center gap-1 text-sm text-[var(--dim)]">
              <CalendarCheck size={14} aria-hidden /> {service.label} · {service.durationMin} min
              {priceLabel(service.priceCents) ? ` · ${priceLabel(service.priceCents)}` : ""}
            </p>
          )}
        </div>
      )}

      {/* Openingsuren */}
      <h4 className="mt-6 text-lg font-extrabold text-[var(--text)]">Openingsuren</h4>
      <ul className="mt-2 grid gap-1 text-sm">
        {[1, 2, 3, 4, 5, 6, 0].map((wd) => {
          const rows = hoursByDay.get(wd) ?? [];
          return (
            <li key={wd} className="flex justify-between gap-3 border-b border-[var(--border)] pb-1 text-[var(--text)]">
              <span className="font-semibold">{WEEKDAYS[wd]}</span>
              <span className="text-right text-[var(--dim)]">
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
      <h4 className="mt-6 flex items-center gap-2 text-lg font-extrabold text-[var(--text)]">
        <Star size={18} aria-hidden className="text-[var(--accent)]" /> Beoordelingen
        {biz.reviewCount > 0 && (
          <span className="text-sm font-semibold text-[var(--dim)]">
            ({biz.reviewCount} · gemiddeld {biz.ratingAvg?.toFixed(1) ?? "—"}/5)
          </span>
        )}
      </h4>
      {(detail.data?.reviews ?? []).length === 0 ? (
        <p className="mt-2 text-sm text-[var(--dim)]">Nog geen beoordelingen voor deze zaak.</p>
      ) : (
        <ul className="mt-2 grid gap-2">
          {detail.data?.reviews.map((r) => (
            <li key={r.id} className="rounded-2xl border border-[var(--border)] p-3">
              <p className="flex items-center gap-2">
                <span className="flex" aria-label={`${r.rating} van 5 sterren`}>
                  {[1, 2, 3, 4, 5].map((i) => (
                    <Star
                      key={i}
                      size={14}
                      className={i <= r.rating ? "fill-amber-400 text-amber-400" : "fill-none text-[var(--border)]"}
                    />
                  ))}
                </span>
                <span className="text-sm font-semibold text-[var(--text)]">{r.customerName}</span>
                <span className="text-xs text-[var(--dim)]">{formatReviewDate(r.createdAtMs)}</span>
              </p>
              {r.text && <p className="mt-1 text-sm text-[var(--text)]">{r.text}</p>}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs text-[var(--dim)]">
        Laatste update: {fullDateFmt.format(new Date(Date.now()))} · Annuleren kan gratis tot {biz.cancelHours} uur vooraf.
      </p>
    </article>
  );
}
