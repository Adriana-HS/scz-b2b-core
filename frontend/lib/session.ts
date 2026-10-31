import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "./supabase-server";
import {
  accessState,
  parseContext,
  type DashboardContext,
} from "./auth-policy";

export interface SignedSession {
  kind: "signed";
  userId: string;
  email: string;
  context: DashboardContext;
  hasVerifiedFactor: boolean;
  factors: { id: string; label: string }[];
}
export type Session = SignedSession | { kind: "anonymous" };

export async function readSession(client: SupabaseClient): Promise<Session> {
  const { data, error } = await client.auth.getUser();
  if (error) {
    if ((error.status && error.status >= 500) || error.status === 429)
      throw new Error("Servicio de acceso no disponible");
    return { kind: "anonymous" };
  }
  if (!data.user) return { kind: "anonymous" };
  const result = await client.rpc("dashboard_context");
  if (result.error) {
    if (result.error.hint === "AUTH_REQUIRED") return { kind: "anonymous" };
    throw new Error("Servicio de acceso no disponible");
  }
  const context = parseContext(result.data as unknown);
  return {
    kind: "signed",
    userId: data.user.id,
    email: data.user.email ?? "",
    context,
    hasVerifiedFactor: (data.user.factors ?? []).some(
      (f) => f.status === "verified",
    ),
    factors: (data.user.factors ?? [])
      .filter((f) => f.factor_type === "totp" && f.status === "verified")
      .map((f) => ({
        id: f.id,
        label: f.friendly_name ?? "Aplicación autenticadora",
      })),
  };
}

// React invalida esta caché entre peticiones; no existe una caché global de usuarios.
export const loadSession = cache(async () => readSession(await createClient()));

export function signed(session: Session): SignedSession {
  if (session.kind === "anonymous") redirect("/login");
  return session;
}

export function dashboardSession(session: Session): SignedSession {
  const user = signed(session);
  const state = accessState(user.context, user.hasVerifiedFactor);
  if (state === "mfa") redirect("/mfa");
  if (state === "no-access") redirect("/no-access");
  return user;
}
