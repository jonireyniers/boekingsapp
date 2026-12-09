import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarPlus, Check, Copy, MapPin, RotateCcw } from "lucide-react";
import { api, type ApiResponse } from "../api";
import { downloadIcs, ghostBtn, priceLabel, primaryBtn, whenLabel } from "../lib";

type Booking = ApiResponse<typeof api, "myBookings">["bookings"][number];

/** Bevestigingsscherm na een geslaagde boeking, met referentiecode en ICS-download. */
export function BookingConfirmation({
  booking,
  onBookMore,
  onMyBookings,
}: {
  booking: Booking;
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
    <div className="mt-5 rounded-3xl border-2 border-[var(--accent)] bg-[var(--surface)] p-5" role="status">
      <p className="flex items-center gap-2 text-lg font-extrabold text-[var(--text)]">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]">
          <Check size={18} aria-hidden />
        </span>
        Je boeking staat genoteerd, {booking.customerName}!
      </p>

      <div className="mt-4 rounded-2xl bg-[var(--bg)] p-4 text-center">
        <p className="text-xs font-bold uppercase tracking-wide text-[var(--dim)]">Referentiecode</p>
        <p className="mt-1 text-3xl font-extrabold tracking-[0.2em] text-[var(--text)]" aria-label={`Referentiecode ${booking.referenceCode ?? "onbekend"}`}>
          {booking.referenceCode ?? "—"}
        </p>
        <p className="mt-1 text-xs text-[var(--dim)]">Bewaar deze code: ermee vind je je boeking terug en kan je een beoordeling achterlaten.</p>
        <button className={`${ghostBtn} mt-2`} onClick={copyRef} disabled={!booking.referenceCode}>
          <Copy size={16} aria-hidden /> {copied ? "Gekopieerd!" : "Kopieer code"}
        </button>
      </div>

      <dl className="mt-4 grid gap-1 text-[var(--text)]">
        <div className="flex justify-between gap-3">
          <dt className="text-[var(--dim)]">Dienst</dt>
          <dd className="font-semibold text-right">{booking.serviceLabel}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-[var(--dim)]">Zaak</dt>
          <dd className="font-semibold text-right">{booking.businessName}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-[var(--dim)]">Wanneer</dt>
          <dd className="font-semibold text-right">{whenLabel(booking.startsAtMs)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-[var(--dim)]">Duur</dt>
          <dd className="font-semibold text-right">{booking.durationMin} min</dd>
        </div>
        {booking.staffName && (
          <div className="flex justify-between gap-3">
            <dt className="text-[var(--dim)]">Medewerker</dt>
            <dd className="font-semibold text-right">{booking.staffName}</dd>
          </div>
        )}
        <div className="flex justify-between gap-3">
          <dt className="text-[var(--dim)]">Prijs</dt>
          <dd className="font-semibold text-right">{priceLabel(booking.priceCents) ?? "Geen prijs"}</dd>
        </div>
      </dl>
      <p className="mt-2 flex items-center gap-1 text-sm text-[var(--dim)]">
        <MapPin size={14} aria-hidden /> {booking.businessAddress}
        {postcode ? `, ${postcode}` : ""} {city ?? ""}
      </p>
      <p className="mt-2 rounded-xl border border-[var(--border)] p-3 text-sm text-[var(--text)]">
        Gratis annuleren tot {cancelHours} uur vooraf. Annuleren kan bij “Mijn boekingen” met je telefoonnummer of met
        je referentiecode.
      </p>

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
