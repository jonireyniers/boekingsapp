import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, BarChart3, Bell, MessageSquare, Plus, Trash2, Users } from "lucide-react";
import { api, type ApiResponse } from "../api";
import {
  brusselsToMs,
  fullDateFmt,
  ghostBtn,
  inputCls,
  parseHmClient,
  priceLabel,
  todayStr,
  whenLabel,
} from "../lib";
import { formatReviewDate, Stars } from "./Stars";

export type Session = { businessId: number; accessCode: string };
type Dashboard = ApiResponse<typeof api, "getBusinessDashboard">;
type StaffMember = Dashboard["staff"][number];
type StaffBlock = Dashboard["staffBlocks"][number];

function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : "Er ging iets mis. Probeer opnieuw.";
  return (
    <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
      {msg}
    </p>
  );
}

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h4 className="flex items-center gap-2 text-lg font-extrabold text-[var(--text)]">
      <span className="text-[var(--accent)]">{icon}</span> {children}
    </h4>
  );
}

// --- Medewerkers -----------------------------------------------------------------

export function StaffSection({
  auth,
  staff,
  staffBlocks,
}: {
  auth: Session;
  staff: StaffMember[];
  staffBlocks: StaffBlock[];
}) {
  const queryClient = useQueryClient();
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState("");
  const [editActive, setEditActive] = useState(true);
  const [blockForm, setBlockForm] = useState<Record<number, { date: string; start: string; end: string; reason: string }>>({});

  const addStaff = useMutation({
    mutationFn: async () => await api.addStaff({ ...auth, name: newName.trim(), role: newRole.trim() || undefined }),
    onSuccess: () => {
      setNewName("");
      setNewRole("");
      invalidate();
    },
  });
  const updateStaff = useMutation({
    mutationFn: async (m: StaffMember) =>
      await api.updateStaff({ ...auth, staffId: m.id, name: editName.trim(), role: editRole.trim(), active: editActive }),
    onSuccess: () => {
      setEditingId(null);
      invalidate();
    },
  });
  const deleteStaff = useMutation({
    mutationFn: async (staffId: number) => await api.deleteStaff({ ...auth, staffId }),
    onSuccess: invalidate,
  });
  const addBlock = useMutation({
    mutationFn: async (args: { staffId: number; date: string; start: string; end: string; reason: string }) =>
      await api.addStaffBlock({
        ...auth,
        staffId: args.staffId,
        startsAtMs: brusselsToMs(args.date, parseHmClient(args.start)),
        endsAtMs: brusselsToMs(args.date, parseHmClient(args.end)),
        reason: args.reason.trim() || undefined,
      }),
    onSuccess: invalidate,
  });
  const removeBlock = useMutation({
    mutationFn: async (staffBlockId: number) => await api.removeStaffBlock({ ...auth, staffBlockId }),
    onSuccess: invalidate,
  });

  const formFor = (staffId: number) =>
    blockForm[staffId] ?? { date: todayStr(), start: "09:00", end: "17:00", reason: "" };
  const setForm = (staffId: number, patch: Partial<{ date: string; start: string; end: string; reason: string }>) =>
    setBlockForm((prev) => ({ ...prev, [staffId]: { ...formFor(staffId), ...patch } }));

  return (
    <section aria-label="Medewerkers beheren">
      <SectionTitle icon={<Users size={20} aria-hidden />}>Medewerkers</SectionTitle>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Klanten kunnen een medewerker kiezen bij het boeken. Een verwijderde medewerker verdwijnt pas als er geen
        toekomstige boekingen meer op zijn of haar naam staan.
      </p>
      <div className="mt-3 grid gap-3">
        {staff.length === 0 && (
          <p className="rounded-2xl border border-dashed border-[var(--border)] p-4 text-center text-sm text-[var(--dim)]">
            Nog geen medewerkers. Voeg er hieronder één toe — zonder medewerkers boeken klanten gewoon op tijdslot.
          </p>
        )}
        {staff.map((m) => {
          const blocks = staffBlocks.filter((b) => b.staffId === m.id && b.endsAtMs >= Date.now());
          const form = formFor(m.id);
          return (
            <div
              key={m.id}
              className={`rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 ${m.active ? "" : "opacity-60"}`}
            >
              {editingId === m.id ? (
                <div className="grid gap-2 sm:grid-cols-3">
                  <input aria-label="Naam van de medewerker" value={editName} onChange={(e) => setEditName(e.target.value)} className={inputCls} />
                  <input aria-label="Functie van de medewerker" value={editRole} onChange={(e) => setEditRole(e.target.value)} placeholder="Functie (optioneel)" className={inputCls} />
                  <label className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
                    <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} className="h-5 w-5" />
                    Actief (boekbaar)
                  </label>
                  <div className="flex gap-2 sm:col-span-3">
                    <button className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] min-h-9" disabled={updateStaff.isPending || editName.trim().length < 2} onClick={() => updateStaff.mutate(m)}>
                      Bewaar
                    </button>
                    <button className={ghostBtn} onClick={() => setEditingId(null)}>
                      Annuleer
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-[var(--text)]">
                    {m.name}
                    {m.role ? <span className="ml-2 text-sm font-normal text-[var(--dim)]">{m.role}</span> : ""}
                    {!m.active && <span className="ml-2 text-sm font-semibold text-[var(--dim)]">(inactief)</span>}
                  </p>
                  <div className="flex gap-2">
                    <button
                      className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold text-[var(--text)] min-h-9"
                      onClick={() => {
                        setEditingId(m.id);
                        setEditName(m.name);
                        setEditRole(m.role);
                        setEditActive(m.active);
                      }}
                    >
                      Bewerk
                    </button>
                    <button
                      className="rounded-lg p-2 text-red-600 min-h-9"
                      aria-label={`Verwijder medewerker ${m.name}`}
                      onClick={() => deleteStaff.mutate(m.id)}
                      disabled={deleteStaff.isPending}
                    >
                      <Trash2 size={16} aria-hidden />
                    </button>
                  </div>
                </div>
              )}

              {/* Blokkades van deze medewerker */}
              <div className="mt-3 border-t border-[var(--border)] pt-3">
                <p className="text-sm font-bold text-[var(--text)]">Blokkades (verlof, afwezig)</p>
                {blocks.length === 0 && <p className="mt-1 text-sm text-[var(--dim)]">Geen komende blokkades.</p>}
                <div className="mt-1 grid gap-1">
                  {blocks.map((b) => (
                    <div key={b.id} className="flex items-center justify-between gap-2 text-sm text-[var(--text)]">
                      <span>
                        {whenLabel(b.startsAtMs)} tot {whenLabel(b.endsAtMs)}
                        {b.reason ? ` — ${b.reason}` : ""}
                      </span>
                      <button className="rounded-lg p-2 text-red-600 min-h-9" aria-label="Verwijder blokkade" onClick={() => removeBlock.mutate(b.id)} disabled={removeBlock.isPending}>
                        <Trash2 size={14} aria-hidden />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-4">
                  <input type="date" aria-label="Datum van de blokkade" value={form.date} min={todayStr()} onChange={(e) => setForm(m.id, { date: e.target.value })} className={inputCls} />
                  <input type="time" aria-label="Begin van de blokkade" value={form.start} onChange={(e) => setForm(m.id, { start: e.target.value })} className={inputCls} />
                  <input type="time" aria-label="Einde van de blokkade" value={form.end} onChange={(e) => setForm(m.id, { end: e.target.value })} className={inputCls} />
                  <input aria-label="Reden (optioneel)" placeholder="Reden (optioneel)" value={form.reason} onChange={(e) => setForm(m.id, { reason: e.target.value })} className={inputCls} />
                </div>
                <button
                  className={`${ghostBtn} mt-2`}
                  disabled={addBlock.isPending || !form.date}
                  onClick={() => addBlock.mutate({ staffId: m.id, ...form })}
                >
                  <Ban size={16} aria-hidden /> Blokkeer {m.name}
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl border border-dashed border-[var(--border)] p-3">
        <input aria-label="Naam van de nieuwe medewerker" placeholder="Naam van de medewerker" value={newName} onChange={(e) => setNewName(e.target.value)} className="min-w-36 flex-1 rounded-lg border border-[var(--border)] px-2 py-2" />
        <input aria-label="Functie van de nieuwe medewerker" placeholder="Functie (optioneel)" value={newRole} onChange={(e) => setNewRole(e.target.value)} className="min-w-36 flex-1 rounded-lg border border-[var(--border)] px-2 py-2" />
        <button className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50 min-h-9" disabled={addStaff.isPending || newName.trim().length < 2} onClick={() => addStaff.mutate()}>
          <Plus size={14} aria-hidden /> Voeg medewerker toe
        </button>
      </div>
      <ErrorText error={addStaff.error ?? updateStaff.error ?? deleteStaff.error ?? addBlock.error ?? removeBlock.error} />
    </section>
  );
}

// --- Klanten ---------------------------------------------------------------------

export function CustomersSection({ auth }: { auth: Session }) {
  const queryClient = useQueryClient();
  const customers = useQuery({ queryKey: ["customers", auth.businessId], queryFn: () => api.getCustomers({ ...auth }) });
  const [editingPhone, setEditingPhone] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftNotes, setDraftNotes] = useState("");

  const saveNote = useMutation({
    mutationFn: async (args: { phone: string; notes: string; name: string }) =>
      await api.updateCustomerNote({ ...auth, phone: args.phone, notes: args.notes, name: args.name.trim() || undefined }),
    onSuccess: () => {
      setEditingPhone(null);
      void queryClient.invalidateQueries({ queryKey: ["customers"] });
    },
  });

  return (
    <section aria-label="Klanten">
      <SectionTitle icon={<Users size={20} aria-hidden />}>Klanten</SectionTitle>
      {customers.isLoading && <p className="mt-2 text-sm text-[var(--dim)]">Klanten laden…</p>}
      <ErrorText error={customers.error} />
      {(customers.data?.customers ?? []).length === 0 && !customers.isLoading && (
        <p className="mt-2 rounded-2xl border border-dashed border-[var(--border)] p-4 text-center text-sm text-[var(--dim)]">
          Nog geen klanten met boekingen.
        </p>
      )}
      <div className="mt-3 grid gap-2">
        {(customers.data?.customers ?? []).map((c) => (
          <div key={c.phone} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-bold text-[var(--text)]">{c.name || "Onbekende naam"}</p>
                <p className="text-sm text-[var(--dim)]">{c.phone}</p>
                <p className="text-sm text-[var(--dim)]">
                  {c.bookingCount} {c.bookingCount === 1 ? "boeking" : "boekingen"} · laatste:{" "}
                  {fullDateFmt.format(new Date(c.lastBookingMs))}
                  {c.noShowCount > 0 && (
                    <span className="ml-2 font-semibold text-red-700 dark:text-red-400">
                      {c.noShowCount}× niet komen opdagen
                    </span>
                  )}
                </p>
                {c.notes && editingPhone !== c.phone && <p className="mt-1 text-sm text-[var(--text)]">Notitie: {c.notes}</p>}
              </div>
              <button
                className={ghostBtn}
                onClick={() => {
                  setEditingPhone(c.phone);
                  setDraftName(c.name);
                  setDraftNotes(c.notes);
                }}
              >
                Notitie bewerken
              </button>
            </div>
            {editingPhone === c.phone && (
              <div className="mt-2 grid gap-2">
                <input aria-label="Naam van de klant" value={draftName} onChange={(e) => setDraftName(e.target.value)} className={inputCls} placeholder="Naam" />
                <textarea
                  aria-label="Notities over de klant"
                  value={draftNotes}
                  maxLength={1000}
                  rows={2}
                  onChange={(e) => setDraftNotes(e.target.value)}
                  placeholder="Notities, bijv. allergieën, voorkeuren…"
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]"
                />
                <div className="flex gap-2">
                  <button
                    className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50 min-h-9"
                    disabled={saveNote.isPending}
                    onClick={() => saveNote.mutate({ phone: c.phone, notes: draftNotes.trim(), name: draftName })}
                  >
                    Bewaar notitie
                  </button>
                  <button className={ghostBtn} onClick={() => setEditingPhone(null)}>
                    Annuleer
                  </button>
                </div>
                <ErrorText error={saveNote.error} />
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

// --- Statistieken ------------------------------------------------------------------

export function StatsSection({ auth }: { auth: Session }) {
  const [period, setPeriod] = useState<"week" | "month">("week");
  const stats = useQuery({
    queryKey: ["stats", auth.businessId, period],
    queryFn: () => api.getStats({ ...auth, period }),
  });
  const data = stats.data;
  return (
    <section aria-label="Statistieken">
      <SectionTitle icon={<BarChart3 size={20} aria-hidden />}>Statistieken</SectionTitle>
      <div className="mt-3 flex gap-2" role="group" aria-label="Periode">
        {(["week", "month"] as const).map((p) => (
          <button
            key={p}
            aria-pressed={period === p}
            onClick={() => setPeriod(p)}
            className={`rounded-full px-3 py-2 text-sm font-semibold min-h-9 ${
              period === p ? "bg-[var(--accent)] text-[var(--on-accent)]" : "border border-[var(--border)] text-[var(--text)]"
            }`}
          >
            {p === "week" ? "Afgelopen 7 dagen" : "Afgelopen 30 dagen"}
          </button>
        ))}
      </div>
      {stats.isLoading && <p className="mt-2 text-sm text-[var(--dim)]">Statistieken laden…</p>}
      <ErrorText error={stats.error} />
      {data && (
        <div className="mt-3 grid gap-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <p className="text-xs font-bold uppercase tracking-wide text-[var(--dim)]">Omzet</p>
              <p className="text-xl font-extrabold text-[var(--text)]">{priceLabel(data.revenueTotalCents)}</p>
            </div>
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <p className="text-xs font-bold uppercase tracking-wide text-[var(--dim)]">Bezetting</p>
              <p className="text-xl font-extrabold text-[var(--text)]">{Math.round(data.occupancyRate * 100)}%</p>
            </div>
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <p className="text-xs font-bold uppercase tracking-wide text-[var(--dim)]">Komende</p>
              <p className="text-xl font-extrabold text-[var(--text)]">{data.upcomingCount}</p>
            </div>
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <p className="text-xs font-bold uppercase tracking-wide text-[var(--dim)]">Geannuleerd / no-show</p>
              <p className="text-xl font-extrabold text-[var(--text)]">
                {data.cancelledCount} / {data.noShowCount}
              </p>
            </div>
          </div>
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <p className="font-bold text-[var(--text)]">Populairste diensten</p>
            {data.popularServices.length === 0 ? (
              <p className="mt-1 text-sm text-[var(--dim)]">Nog geen boekingen in deze periode.</p>
            ) : (
              <ul className="mt-1 grid gap-1 text-sm">
                {data.popularServices.map((s) => (
                  <li key={s.serviceLabel} className="flex justify-between gap-3 text-[var(--text)]">
                    <span>{s.serviceLabel}</span>
                    <span className="font-semibold">{s.count}×</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <details className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <summary className="cursor-pointer font-bold text-[var(--text)]">Omzet per dag</summary>
            <ul className="mt-2 grid gap-1 text-sm">
              {data.revenueByDay.map((d) => (
                <li key={d.date} className="flex justify-between gap-3 border-b border-[var(--border)] pb-1 text-[var(--text)]">
                  <span>{fullDateFmt.format(new Date(`${d.date}T12:00:00`))}</span>
                  <span className="font-semibold">{priceLabel(d.cents)}</span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </section>
  );
}

// --- Reviews -----------------------------------------------------------------------

export function ReviewsSection({ businessId }: { businessId: number }) {
  const reviews = useQuery({ queryKey: ["reviews", businessId], queryFn: () => api.listReviews({ businessId }) });
  return (
    <section aria-label="Reviews van klanten">
      <SectionTitle icon={<MessageSquare size={20} aria-hidden />}>Reviews</SectionTitle>
      {reviews.isLoading && <p className="mt-2 text-sm text-[var(--dim)]">Reviews laden…</p>}
      <ErrorText error={reviews.error} />
      {reviews.data && (
        <>
          <p className="mt-2 flex items-center gap-2">
            <Stars rating={reviews.data.ratingAvg} />
            <span className="text-sm text-[var(--dim)]">{reviews.data.reviewCount} beoordelingen</span>
          </p>
          {(reviews.data.reviews ?? []).length === 0 && (
            <p className="mt-2 text-sm text-[var(--dim)]">Nog geen beoordelingen.</p>
          )}
          <ul className="mt-3 grid gap-2">
            {reviews.data.reviews.map((r) => (
              <li key={r.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <p className="flex items-center gap-2">
                  <Stars rating={r.rating} size={14} />
                  <span className="text-sm font-semibold text-[var(--text)]">{r.customerName}</span>
                  <span className="text-xs text-[var(--dim)]">{formatReviewDate(r.createdAtMs)}</span>
                </p>
                {r.text && <p className="mt-1 text-sm text-[var(--text)]">{r.text}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// --- Wachtlijst --------------------------------------------------------------------

function hmLabel(minutes: number): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(minutes / 60))}:${p(minutes % 60)}`;
}

function waitlistWindowLabel(e: { date: string | null; afterMin: number | null; beforeMin: number | null }): string {
  const day = e.date ? fullDateFmt.format(new Date(`${e.date}T12:00:00`)) : "elke dag";
  const win =
    e.afterMin !== null && e.beforeMin !== null
      ? ` tussen ${hmLabel(e.afterMin)} en ${hmLabel(e.beforeMin)}`
      : e.afterMin !== null
        ? ` vanaf ${hmLabel(e.afterMin)}`
        : e.beforeMin !== null
          ? ` vóór ${hmLabel(e.beforeMin)}`
          : "";
  return `${day}${win}`;
}

export function WaitlistSection({ auth }: { auth: Session }) {
  const queryClient = useQueryClient();
  const waitlist = useQuery({
    queryKey: ["waitlist", auth.businessId],
    queryFn: () => api.listWaitlist({ ...auth }),
  });
  const removeEntry = useMutation({
    mutationFn: async (waitlistId: number) => await api.removeWaitlistEntry({ ...auth, waitlistId }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["waitlist", auth.businessId] }),
  });
  const entries = waitlist.data?.entries ?? [];
  const withFreeSlot = entries.filter((e) => e.freeSlotMs !== null);
  return (
    <section aria-label="Wachtlijst">
      <SectionTitle icon={<Bell size={20} aria-hidden />}>Wachtlijst</SectionTitle>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Klanten die geen plek vonden, kunnen zich hier aanmelden. Zodra er een plek vrijkomt die past, zie je dat hier
        meteen — bel de klant om de plek aan te bieden.
      </p>
      {waitlist.isLoading && <p className="mt-2 text-sm text-[var(--dim)]">Wachtlijst laden…</p>}
      <ErrorText error={waitlist.error ?? removeEntry.error} />
      {withFreeSlot.length > 0 && (
        <div className="mt-3 rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-3">
          <p className="font-bold text-[var(--text)]">Er is een plek vrijgekomen!</p>
          {withFreeSlot.map((e) => (
            <p key={e.id} className="mt-1 text-sm text-[var(--text)]">
              {e.customerName} ({e.customerPhone}) wacht op {e.serviceLabel} — {waitlistWindowLabel(e)}. Vrij:{" "}
              <strong>{whenLabel(e.freeSlotMs!)}</strong>. Bel de klant om de plek aan te bieden.
            </p>
          ))}
        </div>
      )}
      {entries.length === 0 && !waitlist.isLoading ? (
        <p className="mt-3 rounded-2xl border border-dashed border-[var(--border)] p-4 text-center text-sm text-[var(--dim)]">
          Niemand op de wachtlijst.
        </p>
      ) : (
        <div className="mt-3 grid gap-2">
          {entries.map((e) => (
            <div
              key={e.id}
              className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3"
            >
              <div>
                <p className="font-bold text-[var(--text)]">
                  {e.customerName} · {e.customerPhone}
                </p>
                <p className="text-sm text-[var(--dim)]">
                  {e.serviceLabel} — {waitlistWindowLabel(e)}
                </p>
                {e.freeSlotMs !== null && (
                  <p className="mt-1 text-sm font-semibold text-[var(--accent)]">
                    Plek vrij: {whenLabel(e.freeSlotMs)}
                  </p>
                )}
              </div>
              <button
                className="rounded-lg p-2 text-red-600 min-h-9"
                aria-label="Verwijder wachtlijst-item"
                onClick={() => removeEntry.mutate(e.id)}
                disabled={removeEntry.isPending}
              >
                <Trash2 size={16} aria-hidden />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
