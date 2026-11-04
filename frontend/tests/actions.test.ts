import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SignedSession } from "@/lib/session";
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  set: vi.fn(),
  getAll: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  list: vi.fn(),
  enroll: vi.fn(),
  unenroll: vi.fn(),
  verify: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: mocks.getAll, set: mocks.set }),
}));
vi.mock("@/lib/supabase-server", () => ({
  createClient: async () => ({
    auth: {
      signInWithPassword: mocks.login,
      signOut: mocks.logout,
      mfa: {
        listFactors: mocks.list,
        enroll: mocks.enroll,
        unenroll: mocks.unenroll,
        challengeAndVerify: mocks.verify,
      },
    },
  }),
}));
vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session")>()),
  readSession: mocks.session,
}));
import {
  enrollFactor,
  selectOrganization,
  signIn,
  signOut,
  verifyFactor,
} from "@/app/actions";

const org = "a0000000-0000-4000-8000-000000000000";
const factorId = "fa000000-0000-4000-8000-000000000001";
const user: SignedSession = {
  kind: "signed",
  userId: "synthetic",
  email: "staff@example.test",
  context: {
    aal: "aal1",
    memberships: [
      { organization_id: org, organization_name: "Sintético", role: "STAFF" },
    ],
  },
  hasVerifiedFactor: false,
  factors: [],
};
const state = { error: "" };
function form(fields: Record<string, string | undefined> = {}) {
  const result = new FormData();
  for (const [key, value] of Object.entries(fields))
    if (value !== undefined) result.set(key, value);
  return result;
}
const credentials = () =>
  form({ email: "staff@example.test", password: "Synthetic-test-only" });
const otp = () => form({ factorId, code: "123 456" });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_ORIGIN", "https://panel.example.test");
  vi.stubEnv("SUPABASE_URL", "https://synthetic.supabase.co");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_synthetic");
  vi.spyOn(console, "info").mockImplementation(() => {});
  mocks.session.mockResolvedValue(user);
  mocks.login.mockResolvedValue({ error: null });
  mocks.logout.mockResolvedValue({ error: null });
  mocks.list.mockResolvedValue({
    data: {
      all: [{ id: factorId, factor_type: "totp", status: "unverified" }],
      totp: [],
    },
    error: null,
  });
  mocks.enroll.mockResolvedValue({
    data: {
      id: factorId,
      type: "totp",
      totp: {
        qr_code: "data:image/svg+xml;utf-8,<svg/>",
        secret: "A".repeat(32),
      },
    },
    error: null,
  });
  mocks.unenroll.mockResolvedValue({ error: null });
  mocks.verify.mockResolvedValue({ error: null });
  mocks.getAll.mockReturnValue([]);
});

describe("acciones de acceso", () => {
  it("valida longitudes/tipos y no envía entradas inválidas a Auth", async () => {
    for (const fields of [
      {},
      { email: "invalid", password: "x" },
      { email: "x".repeat(255), password: "x" },
      { email: "a@example.test", password: "x".repeat(513) },
    ]) {
      expect((await signIn(state, form(fields))).error).toBe(
        "Revisa tus datos de acceso.",
      );
    }
    const blob = form({ password: "x" });
    blob.set("email", new Blob(["synthetic"]));
    await signIn(state, blob);
    expect(mocks.login).not.toHaveBeenCalled();
  });
  it.each([400, 429])(
    "fallo %s mantiene mensajes genéricos sin PII",
    async (status) => {
      mocks.login.mockResolvedValue({
        error: { status, message: "never-display-provider-detail" },
      });
      const result = await signIn(state, credentials());
      expect(result.error).not.toContain("provider-detail");
      expect(result.error).toContain(
        status === 429 ? "Demasiados intentos" : "No pudimos ingresar",
      );
      // 429 = cupo de Auth agotado (ADR-0023): se distingue para poder alertar.
      expect(console.info).toHaveBeenCalledWith(
        `{"event":"auth.login","outcome":"${status === 429 ? "rate_limited" : "denied"}"}`,
      );
    },
  );
  it("caída de Auth/BD no permite entrar", async () => {
    mocks.login.mockRejectedValue(new Error("private provider diagnostic"));
    expect((await signIn(state, credentials())).error).toContain(
      "No se pudo completar",
    );
  });
  it("la membresía actual decide el destino; metadatos del formulario no elevan roles", async () => {
    await expect(signIn(state, credentials())).rejects.toThrow("redirect:/");
    mocks.session.mockResolvedValue({
      ...user,
      context: {
        ...user.context,
        memberships: [{ ...user.context.memberships[0], role: "OWNER" }],
      },
    });
    await expect(signIn(state, credentials())).rejects.toThrow("redirect:/mfa");
    mocks.session.mockResolvedValue({
      ...user,
      context: { ...user.context, memberships: [] },
    });
    await expect(signIn(state, credentials())).rejects.toThrow(
      "redirect:/no-access",
    );
  });
  it("logout fallido no promete revocación; el exitoso revoca solo esta sesión", async () => {
    mocks.logout.mockResolvedValueOnce({ error: { status: 503 } });
    expect((await signOut(state, form())).error).toContain(
      "No se pudo completar",
    );
    expect(mocks.set).not.toHaveBeenCalled();
    mocks.getAll.mockReturnValue(
      [
        "__Host-scz-session",
        "__Host-scz-session.0",
        "__Host-scz-session-code-verifier",
        "__Host-scz-session-user",
        "__Host-scz-org",
        // Sin prefijo en HTTPS no es del panel: nunca se lee ni se toca.
        "scz-org",
        "other",
      ].map((name) => ({ name, value: "synthetic" })),
    );
    await expect(signOut(state, form())).rejects.toThrow("redirect:/login");
    expect(mocks.logout).toHaveBeenLastCalledWith({ scope: "local" });
    expect(mocks.set).toHaveBeenCalledTimes(5);
    expect(mocks.set).toHaveBeenCalledWith(
      "__Host-scz-org",
      "",
      expect.objectContaining({ secure: true, maxAge: 0 }),
    );
    expect(mocks.set).not.toHaveBeenCalledWith(
      "scz-org",
      expect.anything(),
      expect.anything(),
    );
    expect(mocks.set).toHaveBeenCalledWith(
      "__Host-scz-session.0",
      "",
      expect.objectContaining({ httpOnly: true, secure: true, maxAge: 0 }),
    );
  });
  it("la preferencia de negocio solo acepta una membresía actual", async () => {
    await expect(
      selectOrganization(
        form({ organizationId: "ffffffff-ffff-4fff-8fff-ffffffffffff" }),
      ),
    ).rejects.toThrow("redirect:/");
    expect(mocks.set).not.toHaveBeenCalled();
    await expect(
      selectOrganization(form({ organizationId: org })),
    ).rejects.toThrow("redirect:/");
    expect(mocks.set).toHaveBeenCalledWith(
      "__Host-scz-org",
      org,
      expect.objectContaining({ httpOnly: true, secure: true }),
    );
  });
});

describe("acciones MFA", () => {
  it("rechaza factor ajeno, código malformado y ausencia de membresía", async () => {
    expect(
      (await verifyFactor(state, form({ factorId: "invalid", code: "123456" })))
        .error,
    ).toContain("seis dígitos");
    expect(
      (await verifyFactor(state, form({ factorId, code: "1".repeat(17) })))
        .error,
    ).toContain("seis dígitos");
    mocks.list.mockResolvedValueOnce({
      data: { all: [], totp: [] },
      error: null,
    });
    expect((await verifyFactor(state, otp())).error).toContain(
      "No se pudo verificar",
    );
    expect(mocks.verify).not.toHaveBeenCalled();
    mocks.session.mockResolvedValue({
      ...user,
      context: { ...user.context, memberships: [] },
    });
    await expect(verifyFactor(state, otp())).rejects.toThrow(
      "redirect:/no-access",
    );
    await expect(enrollFactor(state, form())).rejects.toThrow(
      "redirect:/no-access",
    );
  });
  it("MFA con cupo agotado no culpa al código y queda medido (ADR-0023)", async () => {
    mocks.verify.mockResolvedValueOnce({ error: { status: 429 } });
    expect((await verifyFactor(state, otp())).error).toContain(
      "Demasiados intentos",
    );
    expect(console.info).toHaveBeenCalledWith(
      '{"event":"auth.mfa","outcome":"rate_limited"}',
    );
  });
  it("verificar exige confirmación del proveedor y un nuevo contexto aal2", async () => {
    mocks.verify.mockResolvedValueOnce({ error: { status: 422 } });
    expect((await verifyFactor(state, otp())).error).toContain(
      "código no es válido",
    );
    expect((await verifyFactor(state, otp())).error).toContain(
      "No se pudo completar",
    );
    mocks.session.mockResolvedValueOnce(user).mockResolvedValueOnce({
      ...user,
      context: { ...user.context, aal: "aal2" },
    });
    await expect(verifyFactor(state, otp())).rejects.toThrow("redirect:/");
    expect(mocks.verify).toHaveBeenLastCalledWith({ factorId, code: "123456" });
  });
  it("fallo al listar factores no permite verificación ni alta", async () => {
    mocks.list.mockResolvedValue({ error: { status: 503 } });
    expect((await verifyFactor(state, otp())).error).toContain(
      "No se pudo completar",
    );
    expect((await enrollFactor(state, form())).error).toContain(
      "No se pudo completar",
    );
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.enroll).not.toHaveBeenCalled();
  });
  it("nunca borra un factor verificado ni uno de otra aplicación", async () => {
    mocks.list.mockResolvedValue({
      error: null,
      data: {
        all: [
          { id: "own", status: "unverified", friendly_name: "SCZ B2B · Panel" },
          {
            id: "other",
            status: "unverified",
            friendly_name: "Otra aplicación",
          },
          {
            id: "verified",
            status: "verified",
            friendly_name: "SCZ B2B · Panel",
          },
        ],
        totp: [],
      },
    });
    expect((await enrollFactor(state, form())).error).toContain("otro método");
    expect(mocks.unenroll).not.toHaveBeenCalled();
    expect(mocks.enroll).not.toHaveBeenCalled();
    mocks.list.mockResolvedValue({
      error: null,
      data: {
        all: [
          { id: "own", status: "unverified", friendly_name: "SCZ B2B · Panel" },
          {
            id: "other",
            status: "unverified",
            friendly_name: "Otra aplicación",
          },
        ],
        totp: [],
      },
    });
    expect((await enrollFactor(state, form())).enrollment?.factorId).toBe(
      factorId,
    );
    expect(mocks.unenroll).toHaveBeenCalledExactlyOnceWith({ factorId: "own" });
    mocks.unenroll.mockResolvedValue({ error: { status: 503 } });
    expect((await enrollFactor(state, form())).error).toContain(
      "No se pudo completar",
    );
  });
  it("con factor verificado se ofrece challenge; con aal2 no reconfigura", async () => {
    mocks.list.mockResolvedValueOnce({
      error: null,
      data: { all: [], totp: [{ status: "verified" }] },
    });
    await expect(enrollFactor(state, form())).rejects.toThrow("redirect:/mfa");
    mocks.session.mockResolvedValue({
      ...user,
      context: { ...user.context, aal: "aal2" },
    });
    await expect(enrollFactor(state, form())).rejects.toThrow("redirect:/");
    expect(mocks.enroll).not.toHaveBeenCalled();
  });
  it("alta fallida o respuesta inesperada no muestran un QR inseguro", async () => {
    for (const response of [
      { error: { status: 503 }, data: null },
      { error: null, data: { type: "phone" } },
      {
        error: null,
        data: {
          type: "totp",
          totp: {
            qr_code: "https://other.example.test/qr",
            secret: "A".repeat(32),
          },
        },
      },
    ]) {
      mocks.enroll.mockResolvedValueOnce(response);
      expect((await enrollFactor(state, form())).enrollment).toBeUndefined();
    }
  });
});
