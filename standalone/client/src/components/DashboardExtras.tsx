import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, BarChart3, Bell, Copy, Download, ImagePlus, MessageSquare, Percent, Plus, QrCode, Trash2, Users } from "lucide-react";
import { api, type ApiResponse } from "../api";
import {
  addDaysStr,
  bookingLinkFor,
  brusselsToMs,
  dashTitleCls,
  downloadCsv,
  fullDateFmt,
  ghostBtn,
  inputCls,
  labelCls,
  parseHmClient,
  priceLabel,
  primaryBtn,
  todayStr,
  whenLabel,
  WEEKDAYS,
} from "../lib";
import { formatReviewDate, Stars } from "./Stars";

export type Session = { businessId: number; accessCode: string };
type Dashboard = ApiResponse<typeof api, "getBusinessDashboard">;
type StaffMember = Dashboard["staff"][number];
type StaffBlock = Dashboard["staffBlocks"][number];
type StaffVacation = Dashboard["staffVacations"][number];

function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : "Er ging iets mis. Probeer opnieuw.";
  return (
    <p role="alert" className="mt-2 text-sm font-medium text-danger">
      {msg}
    </p>
  );
}

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h4 className={dashTitleCls}>
      <span className="text-accent">{icon}</span> {children}
    </h4>
  );
}

// --- Medewerkers -----------------------------------------------------------------

export function StaffSection({
  auth,
  staff,
  staffBlocks,
  staffVacations,
}: {
  auth: Session;
  staff: StaffMember[];
  staffBlocks: StaffBlock[];
  staffVacations: StaffVacation[];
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
  const [vacForm, setVacForm] = useState<Record<number, { start: string; end: string; reason: string }>>({});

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
  // Vakantie per medewerker: de medewerker is dan niet boekbaar, zonder
  // dat de hele zaak hoeft te sluiten. De slotzoektocht, "Eerst vrij"
  // en de chat slaan hem automatisch over op die dagen.
  const addVacation = useMutation({
    mutationFn: async (args: { staffId: number; start: string; end: string; reason: string }) =>
      await api.addStaffVacation({
        ...auth,
        staffId: args.staffId,
        startDate: args.start,
        endDate: args.end,
        reason: args.reason.trim() || undefined,
      }),
    onSuccess: invalidate,
  });
  const removeVacation = useMutation({
    mutationFn: async (vacationId: number) => await api.removeStaffVacation({ ...auth, vacationId }),
    onSuccess: invalidate,
  });

  const formFor = (staffId: number) =>
    blockForm[staffId] ?? { date: todayStr(), start: "09:00", end: "17:00", reason: "" };
  const setForm = (staffId: number, patch: Partial<{ date: string; start: string; end: string; reason: string }>) =>
    setBlockForm((prev) => ({ ...prev, [staffId]: { ...formFor(staffId), ...patch } }));
  const vacFormFor = (staffId: number) =>
    vacForm[staffId] ?? { start: todayStr(), end: addDaysStr(todayStr(), 6), reason: "" };
  const updateVacForm = (staffId: number, patch: Partial<{ start: string; end: string; reason: string }>) =>
    setVacForm((prev) => ({ ...prev, [staffId]: { ...vacFormFor(staffId), ...patch } }));

  return (
    <section aria-label="Medewerkers beheren">
      <SectionTitle icon={<Users size={20} aria-hidden />}>Medewerkers</SectionTitle>
      <p className="mt-1 text-sm text-dim">
        Klanten kunnen een medewerker kiezen bij het boeken. Een verwijderde medewerker verdwijnt pas als er geen
        toekomstige boekingen meer op zijn of haar naam staan.
      </p>
      <div className="mt-3 grid gap-3">
        {staff.length === 0 && (
          <p className="rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
            Nog geen medewerkers. Voeg er hieronder één toe — zonder medewerkers boeken klanten gewoon op tijdslot.
          </p>
        )}
        {staff.map((m) => {
          const blocks = staffBlocks.filter((b) => b.staffId === m.id && b.endsAtMs >= Date.now());
          const vacations = staffVacations
            .filter((v) => v.staffId === m.id && v.endDate >= todayStr())
            .sort((a, b) => a.startDate.localeCompare(b.startDate));
          const form = formFor(m.id);
          const vac = vacFormFor(m.id);
          return (
            <div
              key={m.id}
              className={`rounded-panel border border-border bg-surface p-3 ${m.active ? "" : "opacity-60"}`}
            >
              {editingId === m.id ? (
                <div className="grid gap-2 sm:grid-cols-3">
                  <input aria-label="Naam van de medewerker" value={editName} onChange={(e) => setEditName(e.target.value)} className={inputCls} />
                  <input aria-label="Functie van de medewerker" value={editRole} onChange={(e) => setEditRole(e.target.value)} placeholder="Functie (optioneel)" className={inputCls} />
                  <label className="flex items-center gap-2 text-sm font-semibold text-text">
                    <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} className="h-5 w-5" />
                    Actief (boekbaar)
                  </label>
                  <div className="flex gap-2 sm:col-span-3">
                    <button className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-on-accent min-h-9" disabled={updateStaff.isPending || editName.trim().length < 2} onClick={() => updateStaff.mutate(m)}>
                      Bewaar
                    </button>
                    <button className={ghostBtn} onClick={() => setEditingId(null)}>
                      Annuleer
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-text">
                    {m.name}
                    {m.role ? <span className="ml-2 text-sm font-normal text-dim">{m.role}</span> : ""}
                    {!m.active && <span className="ml-2 text-sm font-semibold text-dim">(inactief)</span>}
                  </p>
                  <div className="flex gap-2">
                    <button
                      className="rounded-lg border border-border px-3 py-2 text-sm font-semibold text-text min-h-9"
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
                      className="rounded-lg p-2 text-danger min-h-9"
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
              <div className="mt-3 border-t border-border pt-3">
                <p className="text-sm font-bold text-text">Blokkades (verlof, afwezig)</p>
                {blocks.length === 0 && <p className="mt-1 text-sm text-dim">Geen komende blokkades.</p>}
                <div className="mt-1 grid gap-1">
                  {blocks.map((b) => (
                    <div key={b.id} className="flex items-center justify-between gap-2 text-sm text-text">
                      <span>
                        {whenLabel(b.startsAtMs)} tot {whenLabel(b.endsAtMs)}
                        {b.reason ? ` — ${b.reason}` : ""}
                      </span>
                      <button className="rounded-lg p-2 text-danger min-h-9" aria-label="Verwijder blokkade" onClick={() => removeBlock.mutate(b.id)} disabled={removeBlock.isPending}>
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

              {/* Vakantie van deze medewerker */}
              <div className="mt-3 border-t border-border pt-3">
                <p className="text-sm font-bold text-text">Vakantie (niet boekbaar)</p>
                <p className="mt-1 text-sm text-dim">
                  In deze periode is {m.name} niet boekbaar, zonder dat de hele zaak hoeft te sluiten.
                </p>
                {vacations.length === 0 && <p className="mt-1 text-sm text-dim">Geen komende vakantie.</p>}
                <div className="mt-1 grid gap-1">
                  {vacations.map((v) => (
                    <div key={v.id} className="flex items-center justify-between gap-2 text-sm text-text">
                      <span>
                        {v.startDate === v.endDate
                          ? fullDateFmt.format(new Date(brusselsToMs(v.startDate, 0)))
                          : `${fullDateFmt.format(new Date(brusselsToMs(v.startDate, 0)))} tot ${fullDateFmt.format(new Date(brusselsToMs(v.endDate, 0)))}`}
                        {v.reason ? ` — ${v.reason}` : ""}
                      </span>
                      <button className="rounded-lg p-2 text-danger min-h-9" aria-label="Verwijder vakantie" onClick={() => removeVacation.mutate(v.id)} disabled={removeVacation.isPending}>
                        <Trash2 size={14} aria-hidden />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-3">
                  <input type="date" aria-label="Startdatum van de vakantie" value={vac.start} min={todayStr()} onChange={(e) => updateVacForm(m.id, { start: e.target.value })} className={inputCls} />
                  <input type="date" aria-label="Einddatum van de vakantie" value={vac.end} min={vac.start} onChange={(e) => updateVacForm(m.id, { end: e.target.value })} className={inputCls} />
                  <input aria-label="Reden (optioneel)" placeholder="Reden (optioneel)" value={vac.reason} onChange={(e) => updateVacForm(m.id, { reason: e.target.value })} className={inputCls} />
                </div>
                <button
                  className={`${ghostBtn} mt-2`}
                  disabled={addVacation.isPending || !vac.start || !vac.end}
                  onClick={() => addVacation.mutate({ staffId: m.id, ...vac })}
                >
                  <Plus size={16} aria-hidden /> Voeg vakantie toe
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-panel border border-dashed border-border p-3">
        <input aria-label="Naam van de nieuwe medewerker" placeholder="Naam van de medewerker" value={newName} onChange={(e) => setNewName(e.target.value)} className="min-w-36 flex-1 rounded-lg border border-border px-2 py-2" />
        <input aria-label="Functie van de nieuwe medewerker" placeholder="Functie (optioneel)" value={newRole} onChange={(e) => setNewRole(e.target.value)} className="min-w-36 flex-1 rounded-lg border border-border px-2 py-2" />
        <button className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-on-accent disabled:opacity-50 min-h-9" disabled={addStaff.isPending || newName.trim().length < 2} onClick={() => addStaff.mutate()}>
          <Plus size={14} aria-hidden /> Voeg medewerker toe
        </button>
      </div>
      <ErrorText error={addStaff.error ?? updateStaff.error ?? deleteStaff.error ?? addBlock.error ?? removeBlock.error ?? addVacation.error ?? removeVacation.error} />
    </section>
  );
}

// --- Eigen boekingslink + QR -------------------------------------------------------
// Elke zaak krijgt een eigen deelbare boekingslink (`/?zaak=<slug>`) en
// een QR-code die ze kan downloaden of uitprinten. De QR-code wordt
// lokaal gegenereerd met de `qrcode`-bibliotheek (geen externe dienst):
// de browser maakt er een PNG-data-URL van, die de zaak direct kan
// downloaden. De link opent de bedrijfspagina rechtstreeks.

type ShareBusiness = Dashboard["business"];

export function ShareSection({ business }: { business: ShareBusiness }) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = bookingLinkFor(window.location.origin, business.slug);

  const makeQr = async () => {
    setError(null);
    try {
      const QRCode = (await import("qrcode")).default;
      const url = await QRCode.toDataURL(link, {
        errorCorrectionLevel: "M",
        margin: 2,
        width: 512,
        color: { dark: "#111827", light: "#ffffff" },
      });
      setQrDataUrl(url);
    } catch {
      setError("QR-code maken is niet gelukt. Probeer opnieuw.");
    }
  };

  const downloadQr = () => {
    if (!qrDataUrl) return;
    const a = document.createElement("a");
    a.href = qrDataUrl;
    a.download = `qr-boekingslink-${business.slug}.png`;
    a.click();
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Kopiëren is niet gelukt. Selecteer de link handmatig.");
    }
  };

  return (
    <section aria-label="Boekingslink en QR-code">
      <SectionTitle icon={<QrCode size={20} aria-hidden />}>Jouw boekingslink en QR-code</SectionTitle>
      <p className="mt-1 text-sm text-dim">
        Deel je eigen boekingslink op Instagram, een flyer of in de zaak. Klanten komen rechtstreeks op je
        bedrijfspagina terecht.
      </p>
      <div className="mt-3 grid gap-3 rounded-panel border border-border bg-surface p-4 sm:grid-cols-[1fr_auto]">
        <div>
          <label htmlFor="share-link" className={labelCls}>
            Jouw boekingslink
          </label>
          <input id="share-link" readOnly value={link} onFocus={(e) => e.target.select()} className={inputCls} />
          <div className="mt-2 flex flex-wrap gap-2">
            <button className={ghostBtn} onClick={copyLink}>
              <Copy size={16} aria-hidden /> {copied ? "Gekopieerd!" : "Kopieer link"}
            </button>
            {qrDataUrl ? (
              <button className={ghostBtn} onClick={downloadQr}>
                <Download size={16} aria-hidden /> Download QR-code (PNG)
              </button>
            ) : (
              <button className={ghostBtn} onClick={makeQr}>
                <QrCode size={16} aria-hidden /> Toon QR-code
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="mt-2 text-sm font-medium text-danger">
              {error}
            </p>
          )}
        </div>
        {qrDataUrl && (
          <div className="flex flex-col items-center gap-2">
            <img src={qrDataUrl} alt={`QR-code naar de boekingslink van ${business.name}`} className="h-40 w-40 rounded-control border border-border bg-white" />
            <p className="text-xs text-dim">Print of deel deze QR-code.</p>
          </div>
        )}
      </div>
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

  // No-show-markering (batch 5): pas na 2× niet komen opdagen kan de
  // zaak een klant markeren; de markering blokkeert niets, maar bij een
  // nieuwe boeking zegt de chat het netjes en ziet de zaak het hier.
  const setFlag = useMutation({
    mutationFn: async (args: { phone: string; flagged: boolean }) =>
      await api.setCustomerNoShowFlag({ ...auth, phone: args.phone, flagged: args.flagged }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["customers"] }),
  });

  return (
    <section aria-label="Klanten">
      <SectionTitle icon={<Users size={20} aria-hidden />}>Klanten</SectionTitle>
      <p className="mt-1 text-sm text-dim">
        Klanten die 2× niet kwamen opdagen, kan je markeren als no-show-klant. Bij een nieuwe boeking vraagt de chat
        hen dan netjes om zeker te komen of op tijd te annuleren. De markering blokkeert niets en kan weer weg.
      </p>
      {customers.isLoading && <p className="mt-2 text-sm text-dim">Klanten laden…</p>}
      <ErrorText error={customers.error ?? setFlag.error} />
      {(customers.data?.customers ?? []).length === 0 && !customers.isLoading && (
        <p className="mt-2 rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
          Nog geen klanten met boekingen.
        </p>
      )}
      <div className="mt-3 grid gap-2">
        {(customers.data?.customers ?? []).map((c) => (
          <div key={c.phone} className="rounded-panel border border-border bg-surface p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-bold text-text">{c.name || "Onbekende naam"}</p>
                <p className="text-sm text-dim">{c.phone}</p>
                <p className="text-sm text-dim">
                  {c.bookingCount} {c.bookingCount === 1 ? "boeking" : "boekingen"} · laatste:{" "}
                  {fullDateFmt.format(new Date(c.lastBookingMs))}
                  {c.noShowCount > 0 && (
                    <span className="ml-2 font-semibold text-danger">
                      {c.noShowCount}× niet komen opdagen
                    </span>
                  )}
                </p>
                {c.notes && editingPhone !== c.phone && <p className="mt-1 text-sm text-text">Notitie: {c.notes}</p>}
                {c.flagged && (
                  <p className="mt-1 inline-block rounded-full bg-warn-bg px-2 py-0.5 text-xs font-bold text-warn-text">
                    Gemarkeerd als no-show-klant
                  </p>
                )}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-2">
                {c.flagged ? (
                  <button
                    className={ghostBtn}
                    disabled={setFlag.isPending}
                    onClick={() => setFlag.mutate({ phone: c.phone, flagged: false })}
                    title="Haal de no-show-markering weg"
                  >
                    Markering weghalen
                  </button>
                ) : c.noShowCount >= 2 ? (
                  <button
                    className={ghostBtn}
                    disabled={setFlag.isPending}
                    onClick={() => setFlag.mutate({ phone: c.phone, flagged: true })}
                    title="Markeer deze klant als no-show-klant"
                  >
                    Markeer als no-show-klant
                  </button>
                ) : null}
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
                  className="w-full rounded-control border border-border bg-surface px-3 py-2 text-base text-text outline-none focus:border-accent"
                />
                <div className="flex gap-2">
                  <button
                    className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-on-accent disabled:opacity-50 min-h-9"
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

// --- Stille klanten ------------------------------------------------------------------

export function QuietCustomersSection({ auth }: { auth: Session }) {
  const quiet = useQuery({
    queryKey: ["quietCustomers", auth.businessId],
    queryFn: () => api.listQuietCustomers({ ...auth }),
  });
  const customers = quiet.data?.customers ?? [];
  const weeks = quiet.data?.quietWeeks ?? 6;
  return (
    <section aria-label="Stille klanten">
      <SectionTitle icon={<Users size={20} aria-hidden />}>Stille klanten</SectionTitle>
      <p className="mt-1 text-sm text-dim">
        Klanten zonder boeking in de afgelopen {weeks} weken en zonder komende boeking. Bel of bericht hen om ze terug
        te winnen — er worden geen berichten automatisch verstuurd.
      </p>
      {quiet.isLoading && <p className="mt-2 text-sm text-dim">Stille klanten laden…</p>}
      <ErrorText error={quiet.error} />
      {customers.length === 0 && !quiet.isLoading && (
        <p className="mt-2 rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
          Geen stille klanten: iedereen boekte in de afgelopen {weeks} weken of heeft een komende afspraak.
        </p>
      )}
      <div className="mt-3 grid gap-2">
        {customers.map((c) => (
          <div key={c.phone} className="rounded-panel border border-border bg-surface p-3">
            <p className="font-bold text-text">{c.name || "Onbekende naam"}</p>
            <p className="text-sm text-dim">{c.phone}</p>
            <p className="text-sm text-dim">
              {c.bookingCount} {c.bookingCount === 1 ? "boeking" : "boekingen"} · laatste:{" "}
              {fullDateFmt.format(new Date(c.lastBookingMs))}
              {c.noShowCount > 0 && (
                <span className="ml-2 font-semibold text-danger">
                  {c.noShowCount}× niet komen opdagen
                </span>
              )}
            </p>
            {c.notes && <p className="mt-1 text-sm text-text">Notitie: {c.notes}</p>}
            {c.flagged && (
              <p className="mt-1 inline-block rounded-full bg-warn-bg px-2 py-0.5 text-xs font-bold text-warn-text">
                Gemarkeerd als no-show-klant
              </p>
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
              period === p ? "bg-accent text-on-accent" : "border border-border text-text"
            }`}
          >
            {p === "week" ? "Afgelopen 7 dagen" : "Afgelopen 30 dagen"}
          </button>
        ))}
      </div>
      {stats.isLoading && <p className="mt-2 text-sm text-dim">Statistieken laden…</p>}
      <ErrorText error={stats.error} />
      {data && (
        <div className="mt-3 grid gap-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-panel border border-border bg-surface p-3">
              <p className="text-xs font-bold uppercase tracking-wide text-dim">Omzet</p>
              <p className="text-xl font-extrabold text-text">{priceLabel(data.revenueTotalCents)}</p>
            </div>
            <div className="rounded-panel border border-border bg-surface p-3">
              <p className="text-xs font-bold uppercase tracking-wide text-dim">Bezetting</p>
              <p className="text-xl font-extrabold text-text">{Math.round(data.occupancyRate * 100)}%</p>
            </div>
            <div className="rounded-panel border border-border bg-surface p-3">
              <p className="text-xs font-bold uppercase tracking-wide text-dim">Komende</p>
              <p className="text-xl font-extrabold text-text">{data.upcomingCount}</p>
            </div>
            <div className="rounded-panel border border-border bg-surface p-3">
              <p className="text-xs font-bold uppercase tracking-wide text-dim">Geannuleerd / no-show</p>
              <p className="text-xl font-extrabold text-text">
                {data.cancelledCount} / {data.noShowCount}
              </p>
            </div>
          </div>
          <div className="rounded-panel border border-border bg-surface p-3">
            <p className="font-bold text-text">Populairste diensten</p>
            {data.popularServices.length === 0 ? (
              <p className="mt-1 text-sm text-dim">Nog geen boekingen in deze periode.</p>
            ) : (
              <ul className="mt-1 grid gap-1 text-sm">
                {data.popularServices.map((s) => (
                  <li key={s.serviceLabel} className="flex justify-between gap-3 text-text">
                    <span>{s.serviceLabel}</span>
                    <span className="font-semibold">{s.count}×</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="rounded-panel border border-border bg-surface p-3">
            <p className="font-bold text-text">Omzet per medewerker</p>
            <p className="mt-0.5 text-xs text-dim">
              Alleen bevestigde boekingen die niet als no-show gemarkeerd zijn tellen mee, hoogste omzet eerst.
            </p>
            {data.revenueByStaff.length === 0 ? (
              <p className="mt-1 text-sm text-dim">Nog geen medewerkers of boekingen in deze periode.</p>
            ) : (
              <ul className="mt-2 grid gap-1.5 text-sm">
                {data.revenueByStaff.map((r) => (
                  <li key={r.staffId ?? "unassigned"} className="flex items-center gap-2 text-text">
                    <span className="w-32 shrink-0 font-semibold">{r.staffName}</span>
                    <span
                      className="h-3 rounded-full bg-accent"
                      style={{
                        width:
                          data.revenueByStaff[0]!.revenueCents === 0
                            ? "0%"
                            : `${Math.max(6, (r.revenueCents / data.revenueByStaff[0]!.revenueCents) * 100)}%`,
                      }}
                    />
                    <span className="font-semibold">{priceLabel(r.revenueCents)}</span>
                    <span className="text-dim">({r.bookingCount}×)</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="rounded-panel border border-border bg-surface p-3">
            <p className="font-bold text-text">Drukste uren</p>
            <p className="mt-0.5 text-xs text-dim">
              Bevestigde boekingen in deze periode, per startuur — zo zie je wanneer je extra volk moet inplannen.
            </p>
            {data.busyHours.length === 0 ? (
              <p className="mt-1 text-sm text-dim">Nog geen boekingen in deze periode.</p>
            ) : (
              <ul className="mt-2 grid gap-1.5 text-sm">
                {data.busyHours.slice(0, 8).map((h) => (
                  <li key={h.hour} className="flex items-center gap-2 text-text">
                    <span className="w-14 shrink-0 font-semibold">{String(h.hour).padStart(2, "0")}:00</span>
                    <span
                      className="h-3 rounded-full bg-accent"
                      style={{ width: `${Math.max(6, (h.count / data.busyHours[0]!.count) * 100)}%` }}
                    />
                    <span className="font-semibold">{h.count}×</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="rounded-panel border border-border bg-surface p-3">
            <p className="font-bold text-text">Drukste dagen</p>
            <p className="mt-0.5 text-xs text-dim">Bevestigde boekingen in deze periode, per weekdag.</p>
            {data.busyWeekdays.length === 0 ? (
              <p className="mt-1 text-sm text-dim">Nog geen boekingen in deze periode.</p>
            ) : (
              <ul className="mt-2 grid gap-1.5 text-sm">
                {data.busyWeekdays.map((d) => (
                  <li key={d.weekday} className="flex items-center gap-2 text-text">
                    <span className="w-24 shrink-0 font-semibold">{WEEKDAYS[d.weekday]}</span>
                    <span
                      className="h-3 rounded-full bg-accent"
                      style={{ width: `${Math.max(6, (d.count / data.busyWeekdays[0]!.count) * 100)}%` }}
                    />
                    <span className="font-semibold">{d.count}×</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <details className="rounded-panel border border-border bg-surface p-3">
            <summary className="cursor-pointer font-bold text-text">Omzet per dag</summary>
            <ul className="mt-2 grid gap-1 text-sm">
              {data.revenueByDay.map((d) => (
                <li key={d.date} className="flex justify-between gap-3 border-b border-border pb-1 text-text">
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

export function ReviewsSection({ businessId, auth }: { businessId: number; auth: Session }) {
  const queryClient = useQueryClient();
  const reviews = useQuery({ queryKey: ["reviews", businessId], queryFn: () => api.listReviews({ businessId }) });
  const [texts, setTexts] = useState<Record<number, string>>({});
  const saveReply = useMutation({
    mutationFn: async (r: { reviewId: number; text: string }) =>
      await api.addReviewReply({ ...auth, reviewId: r.reviewId, text: r.text }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["reviews", businessId] }),
  });
  const removeReply = useMutation({
    mutationFn: async (reviewId: number) => await api.removeReviewReply({ ...auth, reviewId }),
    onSuccess: (_data, reviewId) => {
      setTexts((prev) => {
        const next = { ...prev };
        delete next[reviewId];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: ["reviews", businessId] });
    },
  });
  return (
    <section aria-label="Reviews van klanten">
      <SectionTitle icon={<MessageSquare size={20} aria-hidden />}>Reviews</SectionTitle>
      {reviews.isLoading && <p className="mt-2 text-sm text-dim">Reviews laden…</p>}
      <ErrorText error={reviews.error ?? saveReply.error ?? removeReply.error} />
      {reviews.data && (
        <>
          <p className="mt-2 flex items-center gap-2">
            <Stars rating={reviews.data.ratingAvg} />
            <span className="text-sm text-dim">{reviews.data.reviewCount} beoordelingen</span>
          </p>
          {(reviews.data.reviews ?? []).length === 0 && (
            <p className="mt-2 text-sm text-dim">Nog geen beoordelingen.</p>
          )}
          <ul className="mt-3 grid gap-2">
            {reviews.data.reviews.map((r) => {
              const draft = texts[r.id] ?? r.reply?.text ?? "";
              return (
                <li key={r.id} className="rounded-panel border border-border bg-surface p-3">
                  <p className="flex items-center gap-2">
                    <Stars rating={r.rating} size={14} />
                    <span className="text-sm font-semibold text-text">{r.customerName}</span>
                    <span className="text-xs text-dim">{formatReviewDate(r.createdAtMs)}</span>
                  </p>
                  {r.text && <p className="mt-1 text-sm text-text">{r.text}</p>}
                  {r.reply && (
                    <p className="mt-2 rounded-control bg-bg p-2 text-sm text-text">
                      <span className="font-semibold">Jouw reactie: </span>
                      {r.reply.text}
                    </p>
                  )}
                  <div className="mt-2">
                    <textarea
                      aria-label={`Reactie op beoordeling van ${r.customerName}`}
                      placeholder="Reageer publiek op deze beoordeling…"
                      value={draft}
                      onChange={(e) => setTexts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                      maxLength={500}
                      rows={2}
                      className={inputCls}
                    />
                    <div className="mt-2 flex gap-2">
                      <button
                        className={ghostBtn}
                        disabled={saveReply.isPending || !draft.trim()}
                        onClick={() => saveReply.mutate({ reviewId: r.id, text: draft.trim() })}
                      >
                        {r.reply ? "Bewaar reactie" : "Plaats reactie"}
                      </button>
                      {r.reply && (
                        <button
                          className={ghostBtn}
                          disabled={removeReply.isPending}
                          onClick={() => removeReply.mutate(r.id)}
                        >
                          Verwijder reactie
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

// --- Kortingsacties -----------------------------------------------------------------

export function PromotionsSection({
  auth,
  services,
}: {
  auth: Session;
  services: Dashboard["services"];
}) {
  const queryClient = useQueryClient();
  const promos = useQuery({
    queryKey: ["promotions", auth.businessId],
    queryFn: () => api.listPromotions({ ...auth }),
  });
  const [serviceId, setServiceId] = useState("");
  const [title, setTitle] = useState("");
  const [percent, setPercent] = useState(10);
  const [weekday, setWeekday] = useState("");
  const [startDate, setStartDate] = useState(todayStr());
  const [endDate, setEndDate] = useState(addDaysStr(todayStr(), 30));
  const add = useMutation({
    mutationFn: async () =>
      await api.addPromotion({
        ...auth,
        serviceId: serviceId ? Number(serviceId) : null,
        title: title.trim() || undefined,
        percent,
        weekday: weekday === "" ? null : Number(weekday),
        startDate,
        endDate,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["promotions", auth.businessId] });
      setTitle("");
    },
  });
  const remove = useMutation({
    mutationFn: async (promotionId: number) => await api.removePromotion({ ...auth, promotionId }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["promotions", auth.businessId] }),
  });
  const today = todayStr();
  const entries = promos.data?.promotions ?? [];
  return (
    <section aria-label="Kortingsacties">
      <SectionTitle icon={<Percent size={20} aria-hidden />}>Kortingsacties</SectionTitle>
      <p className="mt-1 text-sm text-dim">
        Stel een actie in, bv. dinsdag −10% op knippen. De korting is zichtbaar in de finder en op je
        bedrijfspagina, en geldt automatisch bij het boeken. Een verlopen actie doet niets meer.
      </p>
      {promos.isLoading && <p className="mt-2 text-sm text-dim">Acties laden…</p>}
      <ErrorText error={promos.error ?? add.error ?? remove.error} />
      <div className="mt-3 grid gap-2 rounded-card border border-border bg-surface p-3 sm:grid-cols-2">
        <div>
          <label htmlFor="promo-service" className={labelCls}>
            Dienst
          </label>
          <select id="promo-service" value={serviceId} onChange={(e) => setServiceId(e.target.value)} className={inputCls}>
            <option value="">Alle diensten</option>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="promo-title" className={labelCls}>
            Naam van de actie (optioneel)
          </label>
          <input
            id="promo-title"
            placeholder="Bijv. Dinsdagvoordeel"
            maxLength={60}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="promo-percent" className={labelCls}>
            Korting (%)
          </label>
          <input
            id="promo-percent"
            type="number"
            min={1}
            max={90}
            value={percent}
            onChange={(e) => setPercent(Number(e.target.value))}
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="promo-weekday" className={labelCls}>
            Weekdag
          </label>
          <select id="promo-weekday" value={weekday} onChange={(e) => setWeekday(e.target.value)} className={inputCls}>
            <option value="">Elke dag</option>
            {[1, 2, 3, 4, 5, 6, 0].map((wd) => (
              <option key={wd} value={wd}>
                {WEEKDAYS[wd]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="promo-start" className={labelCls}>
            Geldig van
          </label>
          <input
            id="promo-start"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="promo-end" className={labelCls}>
            Geldig tot en met
          </label>
          <input
            id="promo-end"
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className={inputCls}
          />
        </div>
      </div>
      <button
        className={`${primaryBtn} mt-3`}
        disabled={add.isPending || percent < 1 || percent > 90 || !startDate || !endDate}
        onClick={() => add.mutate()}
      >
        {add.isPending ? "Toevoegen…" : "Voeg actie toe"}
      </button>
      {entries.length === 0 && !promos.isLoading ? (
        <p className="mt-3 rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
          Nog geen acties. Voeg hierboven je eerste kortingsactie toe.
        </p>
      ) : (
        <ul className="mt-3 grid gap-2">
          {entries.map((p) => {
            const expired = p.endDate < today;
            return (
              <li
                key={p.id}
                className="flex items-start justify-between gap-3 rounded-panel border border-border bg-surface p-3"
              >
                <div>
                  <p className="font-bold text-text">
                    {p.title ? `${p.title} · ` : ""}
                    {p.label}
                    {expired && <span className="ml-2 text-sm font-semibold text-danger">Verlopen</span>}
                  </p>
                  <p className="text-sm text-dim">
                    {fullDateFmt.format(new Date(`${p.startDate}T12:00:00`))} t/m{" "}
                    {fullDateFmt.format(new Date(`${p.endDate}T12:00:00`))}
                  </p>
                </div>
                <button
                  className="rounded-lg p-2 text-danger min-h-9"
                  aria-label="Verwijder actie"
                  onClick={() => remove.mutate(p.id)}
                  disabled={remove.isPending}
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// --- Pakketten (batch 6) ----------------------------------------------------------------

/** Pakketten beheren: diensten combineren tot één boeking met één prijs
 *  en één tijdslot. Kortingsacties gelden niet op pakketten: de korting
 *  zit in de pakketprijs zelf. Een pakket met boekingen kan niet
 *  verwijderd worden — schakel het dan uit, zodat bestaande boekingen
 *  blijven werken. */
export function PackagesSection({
  auth,
  services,
}: {
  auth: Session;
  services: Dashboard["services"];
}) {
  const queryClient = useQueryClient();
  const pkgs = useQuery({
    queryKey: ["packages", auth.businessId],
    queryFn: () => api.listPackages({ businessId: auth.businessId }),
  });
  const [label, setLabel] = useState("");
  const [priceStr, setPriceStr] = useState("");
  const [durationStr, setDurationStr] = useState("");
  const [selected, setSelected] = useState<number[]>([]);
  const toggleService = (id: number) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["packages", auth.businessId] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const add = useMutation({
    mutationFn: async () =>
      await api.addPackage({
        ...auth,
        label: label.trim(),
        priceCents: priceStr.trim() === "" ? null : Math.max(0, Math.round(Number(priceStr.replace(",", ".")) * 100) || 0),
        durationMin: durationStr.trim() === "" ? undefined : Math.max(15, Math.min(480, Number(durationStr) || 15)),
        serviceIds: selected,
      }),
    onSuccess: () => {
      setLabel("");
      setPriceStr("");
      setDurationStr("");
      setSelected([]);
      invalidate();
    },
  });
  const toggleActive = useMutation({
    mutationFn: async (p: { id: number; active: boolean }) =>
      await api.updatePackage({ ...auth, packageId: p.id, active: !p.active }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: async (packageId: number) => await api.deletePackage({ ...auth, packageId }),
    onSuccess: invalidate,
  });
  const entries = pkgs.data?.packages ?? [];
  return (
    <section aria-label="Pakketten">
      <SectionTitle icon={<Plus size={20} aria-hidden />}>Pakketten</SectionTitle>
      <p className="mt-1 text-sm text-dim">
        Combineer diensten tot één pakket (“Knippen + kleuren”) met één prijs en één boeking. De klant ziet welke
        diensten erin zitten. Laat de duur leeg om de som van de diensten te nemen. Kortingsacties gelden niet op
        pakketten: de korting zit in de pakketprijs zelf.
      </p>
      {pkgs.isLoading && <p className="mt-2 text-sm text-dim">Pakketten laden…</p>}
      <ErrorText error={pkgs.error ?? add.error ?? toggleActive.error ?? remove.error} />
      <div className="mt-3 grid gap-2 rounded-card border border-border bg-surface p-3">
        <div>
          <label htmlFor="pkg-label" className={labelCls}>
            Naam van het pakket
          </label>
          <input
            id="pkg-label"
            placeholder="Bijv. Knippen + kleuren"
            maxLength={80}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            className={inputCls}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="pkg-price" className={labelCls}>
              Prijs (€, leeg = geen prijs)
            </label>
            <input
              id="pkg-price"
              inputMode="decimal"
              placeholder="Bijv. 65"
              value={priceStr}
              onChange={(e) => setPriceStr(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="pkg-duration" className={labelCls}>
              Duur in minuten (leeg = som)
            </label>
            <input
              id="pkg-duration"
              type="number"
              min={15}
              max={480}
              placeholder="Bijv. 120"
              value={durationStr}
              onChange={(e) => setDurationStr(e.target.value)}
              className={inputCls}
            />
          </div>
        </div>
        <fieldset>
          <legend className={labelCls}>Diensten in het pakket (minstens 2)</legend>
          <div className="grid gap-1.5">
            {services
              .filter((s) => s.active)
              .map((s) => (
                <label key={s.id} className="flex items-center gap-2 text-sm text-text">
                  <input
                    type="checkbox"
                    checked={selected.includes(s.id)}
                    onChange={() => toggleService(s.id)}
                    className="h-4 w-4"
                  />
                  {s.label} · {s.durationMin} min
                  {s.priceCents !== null ? ` · ${priceLabel(s.priceCents)}` : ""}
                </label>
              ))}
            {services.filter((s) => s.active).length === 0 && (
              <p className="text-sm text-dim">Voeg eerst diensten toe.</p>
            )}
          </div>
        </fieldset>
      </div>
      <button
        className={`${primaryBtn} mt-3`}
        disabled={add.isPending || label.trim().length < 2 || selected.length < 2}
        onClick={() => add.mutate()}
      >
        {add.isPending ? "Toevoegen…" : "Voeg pakket toe"}
      </button>
      {entries.length === 0 && !pkgs.isLoading ? (
        <p className="mt-3 rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
          Nog geen pakketten. Voeg hierboven je eerste pakket toe.
        </p>
      ) : (
        <ul className="mt-3 grid gap-2">
          {entries.map((p) => (
            <li
              key={p.id}
              className="flex items-start justify-between gap-3 rounded-panel border border-border bg-surface p-3"
            >
              <div>
                <p className="font-bold text-text">
                  {p.label}
                  {!p.active && <span className="ml-2 text-sm font-semibold text-dim">Uitgeschakeld</span>}
                </p>
                <p className="text-sm text-dim">
                  {p.services.map((s) => s.label).join(" + ")} · {p.durationMin} min
                  {priceLabel(p.priceCents) ? ` · ${priceLabel(p.priceCents)}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 gap-1">
                <button
                  className={`${ghostBtn} !px-3 !py-2 text-sm`}
                  onClick={() => toggleActive.mutate(p)}
                  disabled={toggleActive.isPending}
                >
                  {p.active ? "Uitschakelen" : "Inschakelen"}
                </button>
                <button
                  className="rounded-lg p-2 text-danger min-h-9"
                  aria-label={`Verwijder pakket ${p.label}`}
                  onClick={() => remove.mutate(p.id)}
                  disabled={remove.isPending}
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// --- Vestigingen (batch 6) --------------------------------------------------------------

/** Tweede vestiging(en) beheren: elke vestiging heeft een eigen adres,
 *  gemeente, openingstijden en medewerkers, en deelt het e-mailadres en
 *  de toegangscode van de hoofdvestiging. Diensten en openingstijden
 *  worden bij het aanmaken meegekopieerd als startpunt; medewerkers
 *  zijn per vestiging. Klanten zien elke vestiging apart in de finder. */
export function BranchesSection({
  auth,
  business,
  rootBusiness,
  branches,
  parentBusinessId,
  onSwitchBusiness,
}: {
  auth: Session;
  business: Dashboard["business"];
  rootBusiness: Dashboard["rootBusiness"];
  branches: Dashboard["branches"];
  parentBusinessId: number | null;
  onSwitchBusiness: (businessId: number) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [postcode, setPostcode] = useState("");
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const add = useMutation({
    mutationFn: async () =>
      await api.addBranch({
        ...auth,
        name: name.trim(),
        address: address.trim(),
        city: city.trim(),
        postcode: postcode.trim() || undefined,
      }),
    onSuccess: () => {
      setName("");
      setAddress("");
      setCity("");
      setPostcode("");
      invalidate();
    },
  });
  const remove = useMutation({
    mutationFn: async (branchId: number) => await api.removeBranch({ ...auth, branchId }),
    onSuccess: invalidate,
  });
  const isBranch = parentBusinessId !== null;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  // Hoofdvestiging + vestigingen, met de vestiging die je nu beheert
  // gemarkeerd. De hoofdvestiging staat altijd bovenaan.
  const entries = [rootBusiness, ...branches.filter((b) => b.id !== rootBusiness.id)];
  return (
    <section aria-label="Vestigingen">
      <SectionTitle icon={<Users size={20} aria-hidden />}>Vestigingen</SectionTitle>
      <p className="mt-1 text-sm text-dim">
        {isBranch
          ? "Je beheert nu een vestiging. Wissel hieronder naar de hoofdvestiging of een andere vestiging."
          : "Beheer je hoofdvestiging en je andere locaties onder één account: elke vestiging deelt je e-mailadres en toegangscode, en heeft eigen openingstijden en medewerkers. Diensten en openingstijden worden bij het aanmaken meegekopieerd; medewerkers voeg je per vestiging toe."}
      </p>
      <ErrorText error={add.error ?? remove.error} />
      <ul className="mt-3 grid gap-2">
        {entries.map((b) => {
          const isCurrent = b.id === business.id;
          const isRoot = b.id === rootBusiness.id;
          return (
            <li
              key={b.id}
              className={`flex items-start justify-between gap-3 rounded-panel border bg-surface p-3 ${
                isCurrent ? "border-accent" : "border-border"
              }`}
            >
              <div>
                <p className="font-bold text-text">
                  {b.name}
                  <span className="ml-2 text-sm font-semibold text-dim">
                    {isCurrent ? "Deze vestiging" : isRoot ? "Hoofdvestiging" : "Vestiging"}
                  </span>
                </p>
                <p className="text-sm text-dim">
                  {b.address}
                  {b.postcode ? `, ${b.postcode}` : ""} {b.city}
                </p>
                <a
                  className="text-sm font-semibold text-accent underline"
                  href={bookingLinkFor(origin, b.slug)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open bedrijfspagina
                </a>
              </div>
              <div className="flex shrink-0 gap-1">
                {!isCurrent && (
                  <button className={`${ghostBtn} !px-3 !py-2 text-sm`} onClick={() => onSwitchBusiness(b.id)}>
                    Beheer
                  </button>
                )}
                {!isRoot && (
                  <button
                    className="rounded-lg p-2 text-danger min-h-9"
                    aria-label={`Verwijder vestiging ${b.name}`}
                    onClick={() => remove.mutate(b.id)}
                    disabled={remove.isPending}
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {!isBranch && (
        <>
          <div className="mt-3 grid gap-2 rounded-card border border-border bg-surface p-3 sm:grid-cols-2">
            <div>
              <label htmlFor="branch-name" className={labelCls}>
                Naam van de vestiging
              </label>
              <input
                id="branch-name"
                placeholder="Bijv. Kapsalon Voorbeeld — Gent"
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="branch-city" className={labelCls}>
                Gemeente
              </label>
              <input
                id="branch-city"
                placeholder="Bijv. Gent"
                maxLength={80}
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="branch-address" className={labelCls}>
                Adres
              </label>
              <input
                id="branch-address"
                placeholder="Bijv. Veldstraat 12"
                maxLength={120}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="branch-postcode" className={labelCls}>
                Postcode (optioneel)
              </label>
              <input
                id="branch-postcode"
                placeholder="Bijv. 9000"
                maxLength={10}
                value={postcode}
                onChange={(e) => setPostcode(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>
          <button
            className={`${primaryBtn} mt-3`}
            disabled={add.isPending || name.trim().length < 2 || address.trim().length < 4 || city.trim().length < 2}
            onClick={() => add.mutate()}
          >
            {add.isPending ? "Toevoegen…" : "Voeg vestiging toe"}
          </button>
        </>
      )}
    </section>
  );
}

// --- Bedrijfsfoto's ---------------------------------------------------------------------

export function PhotosSection({ auth, photos }: { auth: Session; photos: Dashboard["photos"] }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: async (dataUri: string) => await api.addBusinessPhoto({ ...auth, dataUri }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Uploaden is niet gelukt."),
  });
  const remove = useMutation({
    mutationFn: async (photoId: number) => await api.removeBusinessPhoto({ ...auth, photoId }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
  });
  const onFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 1_000_000) {
      setError("Deze foto is te groot (maximaal ongeveer 1 MB). Kies een kleinere foto.");
      return;
    }
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
      setError("Kies een foto in JPG-, PNG-, WEBP- of GIF-formaat.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUri = String(reader.result ?? "");
      if (dataUri) add.mutate(dataUri);
    };
    reader.onerror = () => setError("De foto kon niet gelezen worden. Probeer het opnieuw.");
    reader.readAsDataURL(file);
  };
  return (
    <section aria-label="Foto's van je zaak">
      <SectionTitle icon={<ImagePlus size={20} aria-hidden />}>Foto's van je zaak</SectionTitle>
      <p className="mt-1 text-sm text-dim">
        Laat zien hoe je zaak eruitziet. De eerste foto staat groot bovenaan je bedrijfspagina. Maximaal 6 foto's,
        elk ongeveer 1 MB of kleiner.
      </p>
      {(error || add.error || remove.error) && <ErrorText error={error ? new Error(error) : (add.error ?? remove.error)} />}
      <div className="mt-3">
        <label htmlFor="photo-upload" className={ghostBtn}>
          <ImagePlus size={16} aria-hidden /> {add.isPending ? "Uploaden…" : "Voeg een foto toe"}
        </label>
        <input
          id="photo-upload"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          className="hidden"
          onChange={(e) => {
            onFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      {photos.length === 0 ? (
        <p className="mt-3 rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
          Nog geen eigen foto's. Klanten zien nu de standaardfoto van je categorie.
        </p>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {photos.map((p) => (
            <div key={p.id} className="relative">
              <img src={p.dataUri} alt="" className="h-24 w-full rounded-control object-cover sm:h-32" />
              <button
                className="absolute right-1 top-1 rounded-lg bg-black/60 p-1.5 text-white min-h-9"
                aria-label="Verwijder foto"
                onClick={() => remove.mutate(p.id)}
                disabled={remove.isPending}
              >
                <Trash2 size={14} aria-hidden />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// --- CSV-export ---------------------------------------------------------------------------

export function ExportSection({ auth }: { auth: Session }) {
  const [from, setFrom] = useState(todayStr().slice(0, 8) + "01");
  const [to, setTo] = useState(todayStr());
  const [summary, setSummary] = useState<{ rowCount: number; revenueTotalCents: number } | null>(null);
  const exportCsv = useMutation({
    mutationFn: async () => await api.exportBookingsCsv({ ...auth, from, to }),
    onSuccess: (data) => {
      downloadCsv(`boekingen-${data.from}-tot-${data.to}.csv`, data.csv);
      setSummary({ rowCount: data.rowCount, revenueTotalCents: data.revenueTotalCents });
    },
  });
  return (
    <section aria-label="Boekingen exporteren">
      <SectionTitle icon={<Download size={20} aria-hidden />}>Boekingen exporteren (CSV)</SectionTitle>
      <p className="mt-1 text-sm text-dim">
        Download je boekingen als CSV voor de boekhouding: datum, tijd, klant, dienst, medewerker, prijs en status.
        Geannuleerde boekingen staan er ook in; de omzet telt alleen bevestigde boekingen (geen no-shows).
      </p>
      <ErrorText error={exportCsv.error} />
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor="export-from" className={labelCls}>
            Van
          </label>
          <input id="export-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
        </div>
        <div>
          <label htmlFor="export-to" className={labelCls}>
            Tot en met
          </label>
          <input id="export-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} />
        </div>
      </div>
      <button
        className={`${primaryBtn} mt-3`}
        disabled={exportCsv.isPending || !from || !to || from > to}
        onClick={() => exportCsv.mutate()}
      >
        {exportCsv.isPending ? "Bezig…" : "Download CSV"}
      </button>
      {summary && (
        <p className="mt-2 text-sm text-dim">
          {summary.rowCount} {summary.rowCount === 1 ? "boeking" : "boekingen"} in de periode · omzet{" "}
          {priceLabel(summary.revenueTotalCents) ?? "€ 0,00"}.
        </p>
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
      <p className="mt-1 text-sm text-dim">
        Klanten die geen plek vonden, kunnen zich hier aanmelden. Zodra er een plek vrijkomt die past, zie je dat hier
        meteen — bel de klant om de plek aan te bieden.
      </p>
      {waitlist.isLoading && <p className="mt-2 text-sm text-dim">Wachtlijst laden…</p>}
      <ErrorText error={waitlist.error ?? removeEntry.error} />
      {withFreeSlot.length > 0 && (
        <div className="mt-3 rounded-panel border-2 border-accent bg-surface p-3">
          <p className="font-bold text-text">Er is een plek vrijgekomen!</p>
          {withFreeSlot.map((e) => (
            <p key={e.id} className="mt-1 text-sm text-text">
              {e.customerName} ({e.customerPhone}) wacht op {e.serviceLabel} — {waitlistWindowLabel(e)}. Vrij:{" "}
              <strong>{whenLabel(e.freeSlotMs!)}</strong>. Bel de klant om de plek aan te bieden.
            </p>
          ))}
        </div>
      )}
      {entries.length === 0 && !waitlist.isLoading ? (
        <p className="mt-3 rounded-panel border border-dashed border-border p-4 text-center text-sm text-dim">
          Niemand op de wachtlijst.
        </p>
      ) : (
        <div className="mt-3 grid gap-2">
          {entries.map((e) => (
            <div
              key={e.id}
              className="flex items-start justify-between gap-3 rounded-panel border border-border bg-surface p-3"
            >
              <div>
                <p className="font-bold text-text">
                  {e.customerName} · {e.customerPhone}
                </p>
                <p className="text-sm text-dim">
                  {e.serviceLabel} — {waitlistWindowLabel(e)}
                </p>
                {e.freeSlotMs !== null && (
                  <p className="mt-1 text-sm font-semibold text-accent">
                    Plek vrij: {whenLabel(e.freeSlotMs)}
                  </p>
                )}
              </div>
              <button
                className="rounded-lg p-2 text-danger min-h-9"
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
