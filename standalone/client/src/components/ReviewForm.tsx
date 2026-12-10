import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api } from "../api";
import { ghostBtn, primaryBtn } from "../lib";
import { StarPicker } from "./Stars";

function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : "Er ging iets mis. Probeer opnieuw.";
  return (
    <p role="alert" className="mt-2 text-sm font-medium text-danger">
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
  if (done) return <p className="mt-2 text-sm font-semibold text-accent">Bedankt voor je beoordeling!</p>;
  if (!referenceCode) return null;
  return (
    <form
      className="mt-3 rounded-panel border border-border bg-bg p-3"
      onSubmit={(e) => {
        e.preventDefault();
        addReview.mutate();
      }}
    >
      <p className="text-sm font-bold text-text">Hoe was je afspraak?</p>
      <div className="mt-1">
        <StarPicker value={rating} onChange={setRating} />
      </div>
      <label htmlFor={`review-${referenceCode}`} className="mt-1 block text-sm font-semibold text-text">
        Vertel er iets over (optioneel)
      </label>
      <textarea
        id={`review-${referenceCode}`}
        value={text}
        maxLength={500}
        rows={3}
        onChange={(e) => setText(e.target.value)}
        placeholder="Bijv. Vriendelijk geholpen en mooi resultaat."
        className="mt-1 w-full rounded-control border border-border bg-surface px-3 py-2 text-base text-text outline-none focus:border-accent"
      />
      <p className="text-right text-xs text-dim">{text.length}/500</p>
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
