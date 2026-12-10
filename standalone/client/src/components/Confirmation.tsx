import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarPlus, Check, Copy, MapPin, Repeat, RotateCcw } from "lucide-react";
import { api, type ApiResponse } from "../api";
import { downloadIcs, ghostBtn, priceLabel, primaryBtn, routeUrlFor, whenLabel } from "../lib";

type Booking = ApiResponse<typeof api, "myBookings">["bookings"][number];

/** Bevestigingsscherm na een geslaagde boeking, met referentiecode en ICS-download. */
export function BookingConfirmation({
  booking,
  noShowWarning,
  onBookMore,
  onMyBookings,
}: {
  booking: Booking;
  /** Waarschuwing als de klant gemarkeerd staat als no-show-klant. */
  noShowWarning?: string | null;
  onBookMore: () => void;
  onMyBookings: () => void;
}) {
  const [copied, setCopied] = useState(false);
  // Annuleringsbeleid en gemeente komen van de zaak zelf.
  const biz = useQuery({
    queryKey: ["business", booking.businessId],
    queryFn: () => api.getBusiness({ businessId: booking.businessId }),
  });
  const cancelHours = biz.data?.business.cancelHours ?? 24;
  const city = biz.data?.business.city;
  const postcode = biz.data?.business.postcode;
  // Routebeschrijving (batch 7): alleen als de zaak een adres heeft.
  const routeUrl = routeUrlFor(booking.businessAddress, postcode ?? null, city ?? null);

  // Terugkerende afspraak: dezelfde dienst (en medewerker) om de zoveel
  // weken herhalen, tot de klant de reeks stopt bij "Mijn boekingen".
  const [intervalWeeks, setIntervalWeeks] = useState(4);
  const [recurringDone, setRecurringDone] = useState(false);
  const createRecurring = useMutation({
    mutationFn: async () =>
      await api.createRecurringBooking({
        bookingId: booking.id,
        phone: booking.customerPhone,
        intervalWeeks,
      }),
    onSuccess: () => setRecurringDone(true),
  });

  const copyRef = async () => {
    if (!booking.referenceCode) return;
    try {
      await navigator.clipboard.writeText(booking.referenceCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="mt-5 rounded-card border-2 border-accent bg-surface p-5 shadow-card" role="status">
      <p className="flex items-center gap-2 text-lg font-extrabold text-text">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-on-accent">
          <Check size={18} aria-hidden />
        </span>
        Je boeking staat genoteerd, {booking.customerName}!
      </p>

      <div className="mt-4 rounded-panel bg-bg p-4 text-center">
        <p className="text-xs font-bold uppercase tracking-wide text-dim">Referentiecode</p>
        <p className="mt-1 text-3xl font-extrabold tracking-[0.2em] text-text" aria-label={`Referentiecode ${booking.referenceCode ?? "onbekend"}`}>
          {booking.referenceCode ?? "—"}
        </p>
        <p className="mt-1 text-xs text-dim">Bewaar deze code: ermee vind je je boeking terug en kan je een beoordeling achterlaten.</p>
        <button className={`${ghostBtn} mt-2`} onClick={copyRef} disabled={!booking.referenceCode}>
          <Copy size={16} aria-hidden /> {copied ? "Gekopieerd!" : "Kopieer code"}
        </button>
      </div>

      <dl className="mt-4 grid gap-1 text-text">
        <div className="flex justify-between gap-3">
          <dt className="text-dim">Dienst</dt>
          <dd className="font-semibold text-right">{booking.serviceLabel}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-dim">Zaak</dt>
          <dd className="font-semibold text-right">{booking.businessName}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-dim">Wanneer</dt>
          <dd className="font-semibold text-right">{whenLabel(booking.startsAtMs)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-dim">Duur</dt>
          <dd className="font-semibold text-right">{booking.durationMin} min</dd>
        </div>
        {booking.staffName && (
          <div className="flex justify-between gap-3">
            <dt className="text-dim">Medewerker</dt>
            <dd className="font-semibold text-right">{booking.staffName}</dd>
          </div>
        )}
        {booking.bookedForName && (
          <div className="flex justify-between gap-3">
            <dt className="text-dim">Voor wie</dt>
            <dd className="font-semibold text-right">{booking.bookedForName}</dd>
          </div>
        )}
        {booking.partySize && (
          <div className="flex justify-between gap-3">
            <dt className="text-dim">Personen</dt>
            <dd className="font-semibold text-right">{booking.partySize}</dd>
          </div>
        )}
        {booking.wish && (
          <div className="flex justify-between gap-3">
            <dt className="text-dim">Wens</dt>
            <dd className="font-semibold text-right">{booking.wish}</dd>
          </div>
        )}
        <div className="flex justify-between gap-3">
          <dt className="text-dim">Prijs</dt>
          <dd className="font-semibold text-right">{priceLabel(booking.priceCents) ?? "Geen prijs"}</dd>
        </div>
      </dl>
      {noShowWarning && (
        <p className="mt-2 rounded-control border border-warn-border bg-warn-bg p-3 text-sm text-warn-text">
          {noShowWarning}
        </p>
      )}
      <p className="mt-2 flex items-center gap-1 text-sm text-dim">
        <MapPin size={14} aria-hidden /> {booking.businessAddress}
        {postcode ? `, ${postcode}` : ""} {city ?? ""}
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
      <p className="mt-2 rounded-control border border-border p-3 text-sm text-text">
        Gratis annuleren tot {cancelHours} uur vooraf. Annuleren kan bij “Mijn boekingen” met je telefoonnummer of met
        je referentiecode.
      </p>

      {/* Een pakket herhaalt zich niet: terugkerende afspraken gelden
          alleen voor losse diensten. */}
      {booking.packageId === null && (
        <div className="mt-4 rounded-panel border border-border bg-bg p-4">
        <p className="flex items-center gap-2 font-bold text-text">
          <Repeat size={18} aria-hidden className="text-accent" /> Maak er een terugkerende afspraak van
        </p>
        <p className="mt-1 text-sm text-dim">
          Dezelfde dienst{booking.staffName ? ` bij ${booking.staffName}` : ""} om de zoveel weken, tot je de reeks
          stopt bij “Mijn boekingen”. Herhalingen ontstaan zodra ze binnen de komende twee weken vallen.
        </p>
        {recurringDone ? (
          <p className="mt-2 text-sm font-semibold text-accent" role="status">
            Je afspraak herhaalt zich nu elke {intervalWeeks} {intervalWeeks === 1 ? "week" : "weken"}. Je vindt de
            reeks terug bij “Mijn boekingen”.
          </p>
        ) : (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label htmlFor="recurring-interval" className="text-sm font-semibold text-text">
              Herhaal elke
            </label>
            <select
              id="recurring-interval"
              value={intervalWeeks}
              onChange={(e) => setIntervalWeeks(Number(e.target.value))}
              className="rounded-control border border-border bg-surface px-3 py-2 text-base text-text"
            >
              {[2, 3, 4, 6, 8].map((w) => (
                <option key={w} value={w}>
                  {w} weken
                </option>
              ))}
            </select>
            <button
              className={ghostBtn}
              disabled={createRecurring.isPending}
              onClick={() => createRecurring.mutate()}
            >
              <Repeat size={16} aria-hidden /> {createRecurring.isPending ? "Bezig…" : "Herhaal deze afspraak"}
            </button>
            {createRecurring.error && (
              <p role="alert" className="w-full text-sm font-medium text-danger">
                {createRecurring.error instanceof Error
                  ? createRecurring.error.message
                  : "Herhalen is niet gelukt."}
              </p>
            )}
          </div>
        )}
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button className={primaryBtn} onClick={() => downloadIcs(booking)}>
          <CalendarPlus size={18} aria-hidden /> Voeg toe aan agenda (.ics)
        </button>
        <button className={ghostBtn} onClick={onMyBookings}>
          Mijn boekingen
        </button>
        <button className={ghostBtn} onClick={onBookMore}>
          <RotateCcw size={16} aria-hidden /> Boek nog iets
        </button>
      </div>
    </div>
  );
}
