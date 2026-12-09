import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api } from "../api";
import { ghostBtn, primaryBtn } from "../lib";
import { StarPicker } from "./Stars";

function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : "Er ging iets mis. Probeer opnieuw.";
  return (
    <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
      {msg}
    </p>
  );
}

/** Reviewformulier voor een afgelopen boeking (via referentiecode). */
export function ReviewForm({ referenceCode, onDone }: { referenceCode: string | null; onDone?: () => void }) {
  const [rating, setRating] = useState(5);
  const [text, setText] = useState("");
  const [done, setDone] = useState(false);
  const addReview = useMutation({
    mutationFn: async () => {
      if (!referenceCode) throw new Error("Geen referentiecode voor deze boeking.");
      return await api.addReview({ referenceCode, rating, text: text.trim() || undefined });
    },
    onSuccess: () => {
      setDone(true);
      onDone?.();
    },
  });
  if (done) return <p className="mt-2 text-sm font-semibold text-[var(--accent)]">Bedankt voor je beoordeling!</p>;
  if (!referenceCode) return null;
  return (
    <form
      className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3"
      onSubmit={(e) => {
        e.preventDefault();
        addReview.mutate();
      }}
    >
      <p className="text-sm font-bold text-[var(--text)]">Hoe was je afspraak?</p>
      <div className="mt-1">
        <StarPicker value={rating} onChange={setRating} />
      </div>
      <label htmlFor={`review-${referenceCode}`} className="mt-1 block text-sm font-semibold text-[var(--text)]">
        Vertel er iets over (optioneel)
      </label>
      <textarea
        id={`review-${referenceCode}`}
        value={text}
        maxLength={500}
        rows={3}
        onChange={(e) => setText(e.target.value)}
        placeholder="Bijv. Vriendelijk geholpen en mooi resultaat."
        className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]"
      />
      <p className="text-right text-xs text-[var(--dim)]">{text.length}/500</p>
      <ErrorText error={addReview.error} />
      <button type="submit" className={`${primaryBtn} mt-2 w-full sm:w-auto`} disabled={addReview.isPending}>
        {addReview.isPending ? "Versturen…" : "Verstuur beoordeling"}
      </button>
      <button
        type="button"
        className={`${ghostBtn} ml-2 mt-2`}
        onClick={() => {
          setRating(5);
          setText("");
        }}
      >
        Wis
      </button>
    </form>
  );
}
