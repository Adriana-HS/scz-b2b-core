import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SignedSession } from "@/lib/session";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/lib/supabase-server", () => ({ createClient: vi.fn() }));
import {
  dashboardSession,
  loadSession,
  readSession,
  signed,
} from "@/lib/session";
import { createClient } from "@/lib/supabase-server";

const organization = "a0000000-0000-4000-8000-000000000000";
const context = {
  aal: "aal1",
  memberships: [
    {
      organization_id: organization,
      organization_name: "Sintético",
      role: "STAFF",
    },
  ],
};
const getUser = vi.fn();
const rpc = vi.fn();
const client = { auth: { getUser }, rpc } as unknown as SupabaseClient;
beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({
    data: {
      user: { id: "synthetic", email: "staff@example.test", factors: [] },
    },
    error: null,
  });
  rpc.mockResolvedValue({ data: context, error: null });
  vi.mocked(createClient).mockResolvedValue(client);
});

describe("sesión actual del servidor", () => {
  it("consulta la identidad verificada y vuelve a leer membresías en cada petición", async () => {
    const first = await readSession(client);
    expect(first).toMatchObject({ kind: "signed", context });
    rpc.mockResolvedValue({
      data: { ...context, memberships: [] },
      error: null,
    });
    expect(await readSession(client)).toMatchObject({
      context: { memberships: [] },
    });
    expect(getUser).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("dashboard_context");
  });
  it.each([401, 403, undefined])(
    "no hay sesión con error de identidad %s",
    async (status) => {
      getUser.mockResolvedValue({ error: { status }, data: { user: null } });
      expect(await readSession(client)).toEqual({ kind: "anonymous" });
      expect(rpc).not.toHaveBeenCalled();
    },
  );
  it.each([429, 500, 503])(
    "una caída %s no se confunde con credenciales incorrectas",
    async (status) => {
      getUser.mockResolvedValue({ error: { status }, data: { user: null } });
      await expect(readSession(client)).rejects.toThrow(
        "Servicio de acceso no disponible",
      );
    },
  );
  it("usuario ausente y sesión revocada fallan cerrado", async () => {
    getUser.mockResolvedValueOnce({ error: null, data: { user: null } });
    expect(await readSession(client)).toEqual({ kind: "anonymous" });
    rpc.mockResolvedValue({ error: { hint: "AUTH_REQUIRED" }, data: null });
    expect(await readSession(client)).toEqual({ kind: "anonymous" });
  });
  it("contrato roto o error de BD no otorgan un rol por defecto", async () => {
    rpc.mockResolvedValueOnce({ error: { hint: "OTHER" }, data: null });
    await expect(readSession(client)).rejects.toThrow(
      "Servicio de acceso no disponible",
    );
    rpc.mockResolvedValueOnce({
      error: null,
      data: { ...context, memberships: [{ role: "ROOT" }] },
    });
    await expect(readSession(client)).rejects.toThrow("Contexto no válido");
  });
  it("solo presenta factores TOTP verificados y no devuelve tokens", async () => {
    getUser.mockResolvedValue({
      error: null,
      data: {
        user: {
          id: "synthetic",
          access_token: "never-expose",
          factors: [
            {
              id: "one",
              factor_type: "totp",
              status: "verified",
              friendly_name: "Mi aplicación",
            },
            { id: "two", factor_type: "totp", status: "verified" },
            { id: "three", factor_type: "totp", status: "unverified" },
            { id: "four", factor_type: "phone", status: "verified" },
          ],
        },
      },
    });
    const session = await readSession(client);
    expect(session).toMatchObject({
      email: "",
      factors: [
        { id: "one", label: "Mi aplicación" },
        { id: "two", label: "Aplicación autenticadora" },
      ],
    });
    expect(session).not.toHaveProperty("access_token");
  });
  it("un factor verificado no soportado tampoco permite saltarse MFA", async () => {
    getUser.mockResolvedValue({
      error: null,
      data: {
        user: {
          id: "synthetic",
          factors: [{ id: "phone", factor_type: "phone", status: "verified" }],
        },
      },
    });
    const session = await readSession(client);
    expect(session).toMatchObject({ hasVerifiedFactor: true, factors: [] });
    expect(() => dashboardSession(session)).toThrow("redirect:/mfa");
  });
  it("el loader pide su propio cliente", async () => {
    expect(await loadSession()).toMatchObject({ kind: "signed" });
    expect(createClient).toHaveBeenCalledOnce();
  });
});

describe("guardas de páginas y acciones", () => {
  const user: SignedSession = {
    kind: "signed",
    userId: "synthetic",
    email: "staff@example.test",
    context: {
      ...context,
      aal: "aal1",
      memberships: [{ ...context.memberships[0], role: "STAFF" }],
    },
    hasVerifiedFactor: false,
    factors: [],
  };
  it("sin identidad redirige al login", () => {
    expect(() => signed({ kind: "anonymous" })).toThrow("redirect:/login");
  });
  it("OWNER y factores configurados exigen MFA, sin membresía exige alta administrativa", () => {
    expect(() =>
      dashboardSession({
        ...user,
        context: {
          ...user.context,
          memberships: [{ ...user.context.memberships[0], role: "OWNER" }],
        },
      }),
    ).toThrow("redirect:/mfa");
    expect(() =>
      dashboardSession({
        ...user,
        hasVerifiedFactor: true,
        factors: [{ id: "synthetic", label: "App" }],
      }),
    ).toThrow("redirect:/mfa");
    expect(() =>
      dashboardSession({
        ...user,
        context: { ...user.context, memberships: [] },
      }),
    ).toThrow("redirect:/no-access");
    expect(dashboardSession(user)).toBe(user);
  });
});
