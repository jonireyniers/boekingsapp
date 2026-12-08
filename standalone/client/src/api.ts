// Typed fetch-client voor de standalone API. Zelfde aanroepen als de
// Spaces-versie (`api.getCatalog({})`, enz.): elke actie is een
// POST naar `/api/<actienaam>` met de request-args als JSON-body.
// Antwoord is de response-JSON, of `{ "error": "<NL-melding>" }` bij een fout.
//
// `import type { Actions }` is type-only by design: de clientbundle trekt
// nooit server-runtime binnen. Met `verbatimModuleSyntax: true` is het
// weglaten van `type` een compile-fout.

import type { z } from "zod";
import type { Actions } from "../../server/src/actions";

// Leidt per actie de client-signatuur af uit de servervorm in
// server/src/actions.ts:
// - `{ request, response }`-zod-schema's -> `(args: z.infer<Req>) => Promise<z.infer<Res>>`
// - plain handler `(db, args) => Promise<Res>` (de standalone-vorm) ->
//   `(args) => Promise<Res>` (de `db`-parameter valt weg: de client
//   stuurt alleen de args naar `POST /api/<actienaam>`).
// Valt terug op een ongetypeerde aanroep als een actie een andere vorm
// heeft, zodat de client blijft compileren.
type ActionFn<A> = A extends { request: infer Req; response: infer Res }
  ? Req extends z.ZodTypeAny
    ? Res extends z.ZodTypeAny
      ? (args: z.infer<Req>) => Promise<z.infer<Res>>
      : (args: never) => Promise<unknown>
    : (args: never) => Promise<unknown>
  : A extends (db: never, args: infer Args) => infer R
    ? (args: Args) => Promise<Awaited<R>>
    : A extends (...args: infer P) => infer R
      ? (...args: P) => Promise<Awaited<R>>
      : // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (args: any) => Promise<any>;

export type ClientApi = { [K in keyof Actions]: ActionFn<Actions[K]> };

// Re-exported for convenience so client code can do
//
//     import { api, type ApiResponse } from "./api";
//     type Catalog = ApiResponse<typeof api, "getCatalog">;
export type ApiRequest<T, K extends keyof T> = T[K] extends (...args: infer P) => unknown ? P[0] : never;
export type ApiResponse<T, K extends keyof T> = T[K] extends (...args: never[]) => infer R ? Awaited<R> : never;

function errorMessage(data: unknown): string | null {
  if (data !== null && typeof data === "object" && "error" in data) {
    const err = (data as { error?: unknown }).error;
    if (typeof err === "string" && err) return err;
  }
  return null;
}

async function callAction(action: string, args: unknown): Promise<unknown> {
  const res = await fetch(`/api/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // Lege of ongeldige JSON-body; onderstaande foutafhandeling geldt dan.
  }
  if (!res.ok) {
    throw new Error(errorMessage(data) ?? `Aanroep ${action} mislukt (${res.status}).`);
  }
  const err = errorMessage(data);
  if (err) throw new Error(err);
  return data;
}

export const api = new Proxy({} as ClientApi, {
  get(_target, prop: string | symbol) {
    if (typeof prop !== "string") return undefined;
    return (args: unknown) => callAction(prop, args);
  },
});
