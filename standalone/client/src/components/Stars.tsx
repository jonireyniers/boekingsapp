import { Star } from "lucide-react";

export function Stars({ rating, size = 16 }: { rating: number | null; size?: number }) {
  if (rating === null) return <span className="text-sm text-[var(--dim)]">Nog geen beoordelingen</span>;
  return (
    <span className="inline-flex items-center gap-1" aria-label={`Gemiddelde score ${rating} van 5`}>
      <span className="flex" aria-hidden>
        {[1, 2, 3, 4, 5].map((i) => (
          <Star
            key={i}
            size={size}
            className={i <= Math.round(rating) ? "fill-amber-400 text-amber-400" : "fill-none text-[var(--border)]"}
          />
        ))}
      </span>
      <span className="text-sm font-bold text-[var(--text)]">{rating.toFixed(1)}</span>
    </span>
  );
}

export function StarPicker({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div className="flex gap-1" role="radiogroup" aria-label="Aantal sterren">
      {[1, 2, 3, 4, 5].map((i) => (
        <button
          key={i}
          type="button"
          role="radio"
          aria-checked={value === i}
          aria-label={`${i} ${i === 1 ? "ster" : "sterren"}`}
          onClick={() => onChange(i)}
          className="rounded-lg p-1"
        >
          <Star
            size={28}
            className={i <= value ? "fill-amber-400 text-amber-400" : "fill-none text-[var(--border)]"}
          />
        </button>
      ))}
    </div>
  );
}

export function formatReviewDate(ms: number): string {
  return new Intl.DateTimeFormat("nl-BE", { timeZone: "Europe/Brussels", day: "numeric", month: "long", year: "numeric" }).format(
    new Date(ms),
  );
}
