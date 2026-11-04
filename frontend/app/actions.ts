"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { accessState } from "@/lib/auth-policy";
import { totpQr } from "@/lib/mfa-enrollment";
import { readConfig } from "@/lib/config";
import {
  cookieWriteOptions,
  organizationCookieName,
  sessionCookieOptions,
} from "@/lib/security";
import { dashboardSession, readSession, signed } from "@/lib/session";
import { createClient } from "@/lib/supabase-server";

export interface FormState {
  error: string;
}
export interface EnrollmentState extends FormState {
  enrollment?: { factorId: string; qr: string; secret: string };
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNAVAILABLE =
  "No se pudo completar la solicitud. Intenta nuevamente en unos momentos.";
const TOO_MANY =
  "Demasiados intentos. Espera unos minutos antes de volver a intentar.";
const FACTOR_NAME = "SCZ B2B · Panel";
const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};
const event = (name: string, outcome: string) =>
  console.info(JSON.stringify({ event: name, outcome }));

export async function signIn(
  _state: FormState,
  form: FormData,
): Promise<FormState> {
  const email = field(form, "email").trim().toLowerCase();
  const password = field(form, "password");
  if (
    !email ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !password ||
    password.length > 512
  )
    return { error: "Revisa tus datos de acceso." };
  const client = await createClient(true);
  let user;
  try {
    const { error } = await client.auth.signInWithPassword({ email, password });
    if (error) {
      // 429: cupo de Auth agotado. Se registra aparte para alertar (ADR-0023).
      event("auth.login", error.status === 429 ? "rate_limited" : "denied");
      return {
        error:
          error.status === 429
            ? TOO_MANY
            : "No pudimos ingresar con esos datos. Revisa el correo y la contraseña.",
      };
    }
    user = await readSession(client);
  } catch {
    event("auth.login", "unavailable");
    return { error: UNAVAILABLE };
  }
  const session = signed(user);
  const state = accessState(session.context, session.hasVerifiedFactor);
  event("auth.login", state);
  redirect(
    state === "mfa" ? "/mfa" : state === "no-access" ? "/no-access" : "/",
  );
}

export async function enrollFactor(
  _state: EnrollmentState,
  _form: FormData,
): Promise<EnrollmentState> {
  const client = await createClient(true);
  const user = signed(await readSession(client));
  if (!user.context.memberships.length) redirect("/no-access");
  if (user.context.aal === "aal2") redirect("/");
  const factors = await client.auth.mfa.listFactors();
  if (factors.error) return { error: UNAVAILABLE };
  if (factors.data.totp.some((f) => f.status === "verified")) redirect("/mfa");
  if (factors.data.all.some((f) => f.status === "verified"))
    return {
      error:
        "Tu cuenta usa otro método de verificación. Contacta a la administración para recuperar el acceso.",
    };
  // Solo limpia altas inconclusas de esta aplicación, tras este POST explícito.
  for (const factor of factors.data.all) {
    if (
      factor.status === "unverified" &&
      factor.friendly_name === FACTOR_NAME
    ) {
      const result = await client.auth.mfa.unenroll({ factorId: factor.id });
      if (result.error) return { error: UNAVAILABLE };
    }
  }
  const { data, error } = await client.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: FACTOR_NAME,
  });
  if (error || !data || data.type !== "totp") return { error: UNAVAILABLE };
  const qr = totpQr(data.totp.qr_code, data.totp.secret);
  if (!qr) return { error: UNAVAILABLE };
  event("auth.mfa", "enrollment_started");
  return {
    error: "",
    enrollment: {
      factorId: data.id,
      qr,
      secret: data.totp.secret,
    },
  };
}

export async function verifyFactor(
  _state: FormState,
  form: FormData,
): Promise<FormState> {
  const factorId = field(form, "factorId");
  const rawCode = field(form, "code");
  const code = rawCode.replace(/\s/g, "");
  if (!UUID.test(factorId) || rawCode.length > 16 || !/^\d{6}$/.test(code))
    return { error: "Ingresa el código de seis dígitos de tu aplicación." };
  const client = await createClient(true);
  const user = signed(await readSession(client));
  if (!user.context.memberships.length) redirect("/no-access");
  const factors = await client.auth.mfa.listFactors();
  if (factors.error) return { error: UNAVAILABLE };
  if (
    !factors.data.all.some((f) => f.id === factorId && f.factor_type === "totp")
  )
    return { error: "No se pudo verificar el código. Vuelve a intentarlo." };
  const { error } = await client.auth.mfa.challengeAndVerify({
    factorId,
    code,
  });
  if (error) {
    if (error.status === 429) {
      event("auth.mfa", "rate_limited");
      return { error: TOO_MANY };
    }
    event("auth.mfa", "denied");
    return { error: "El código no es válido o ya venció. Ingresa uno nuevo." };
  }
  const verified = signed(await readSession(client));
  if (verified.context.aal !== "aal2") return { error: UNAVAILABLE };
  event("auth.mfa", "verified");
  redirect(
    accessState(verified.context, true) === "no-access" ? "/no-access" : "/",
  );
}

export async function signOut(
  _state: FormState,
  _form: FormData,
): Promise<FormState> {
  const client = await createClient(true);
  const { error } = await client.auth.signOut({ scope: "local" });
  if (error && ![401, 403, 404].includes(error.status ?? 0))
    return { error: UNAVAILABLE };
  const config = readConfig(process.env);
  const base = sessionCookieOptions(config.origin).name;
  const organization = organizationCookieName(config.origin);
  const jar = await cookies();
  for (const cookie of jar.getAll()) {
    if (
      cookie.name === base ||
      cookie.name.startsWith(`${base}.`) ||
      cookie.name === `${base}-code-verifier` ||
      cookie.name === `${base}-user` ||
      cookie.name === organization
    ) {
      jar.set(cookie.name, "", cookieWriteOptions(config.origin, ""));
    }
  }
  event("auth.logout", "completed");
  redirect("/login");
}

export async function selectOrganization(form: FormData): Promise<void> {
  const client = await createClient(true);
  const user = dashboardSession(await readSession(client));
  const id = field(form, "organizationId");
  if (user.context.memberships.some((m) => m.organization_id === id)) {
    const config = readConfig(process.env);
    (await cookies()).set(
      organizationCookieName(config.origin),
      id,
      cookieWriteOptions(config.origin, id),
    );
  }
  redirect("/");
}
