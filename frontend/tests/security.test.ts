import { describe, expect, it } from "vitest";
import {
  cookieWriteOptions,
  organizationCookieName,
  securityHeaders,
  sameOrigin,
  sessionCookieOptions,
} from "@/lib/security";
import { readConfig } from "@/lib/config";

const valid = {
  APP_ORIGIN: "https://panel.example.test",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_only",
};
describe("configuración y frontera HTTP", () => {
  it("solo acepta HTTPS o loopback local", () => {
    expect(readConfig(valid).origin).toBe(valid.APP_ORIGIN);
    expect(
      readConfig({
        ...valid,
        APP_ORIGIN: "http://127.0.0.1:3100",
        SUPABASE_URL: "http://localhost:55441",
      }).origin,
    ).toContain("3100");
    for (const origin of [
      "http://example.test",
      "https://a.test/path",
      "https://u:p@a.test",
      "https://a.test/?x=1",
      "invalid",
    ]) {
      expect(() => readConfig({ ...valid, APP_ORIGIN: origin })).toThrow();
    }
    expect(() =>
      readConfig({ ...valid, SUPABASE_URL: "http://remote.test" }),
    ).toThrow();
  });
  it("configuración incompleta y claves privilegiadas se rechazan sin repetir valores", () => {
    expect(() => readConfig({})).toThrow("Configuración del panel no válida");
    for (const key of [
      "sb_secret_never_use",
      "invalid",
      `e30.${Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url")}.synthetic`,
    ]) {
      expect(() =>
        readConfig({ ...valid, SUPABASE_PUBLISHABLE_KEY: key }),
      ).toThrow("Configuración del panel no válida");
    }
    const anon = `e30.${Buffer.from('{"role":"anon"}').toString("base64url")}.synthetic`;
    expect(readConfig({ ...valid, SUPABASE_PUBLISHABLE_KEY: anon }).key).toBe(
      anon,
    );
  });
  it("POST exige origen exacto, aunque se falsifique Host", () => {
    expect(sameOrigin("https://panel.example.test", valid.APP_ORIGIN)).toBe(
      true,
    );
    for (const origin of [
      null,
      "null",
      "https://attacker.test",
      "https://panel.example.test.attacker.test",
      "http://panel.example.test",
      "https://panel.example.test/path",
    ]) {
      expect(sameOrigin(origin, valid.APP_ORIGIN)).toBe(false);
    }
  });
  it("cookies solo accesibles por HTTP y seguras bajo HTTPS", () => {
    expect(sessionCookieOptions(valid.APP_ORIGIN)).toMatchObject({
      name: "__Host-scz-session",
      httpOnly: true,
      secure: true,
      path: "/",
      sameSite: "lax",
    });
    expect(sessionCookieOptions("http://127.0.0.1:3100")).toMatchObject({
      name: "scz-session",
      httpOnly: true,
      secure: false,
    });
    expect(sessionCookieOptions(valid.APP_ORIGIN)).not.toHaveProperty("domain");
  });
  it("la preferencia de negocio usa __Host- en HTTPS (sin cookie tossing)", () => {
    expect(organizationCookieName(valid.APP_ORIGIN)).toBe("__Host-scz-org");
    expect(organizationCookieName("http://127.0.0.1:3100")).toBe("scz-org");
    // Requisitos del prefijo: Secure, Path=/ y sin Domain.
    expect(cookieWriteOptions(valid.APP_ORIGIN, "org")).toMatchObject({
      secure: true,
      path: "/",
    });
    expect(cookieWriteOptions(valid.APP_ORIGIN, "org")).not.toHaveProperty(
      "domain",
    );
  });
  it("logout expira las cookies; los fragmentos conservan su nombre", () => {
    expect(cookieWriteOptions(valid.APP_ORIGIN, "")).toMatchObject({
      maxAge: 0,
      httpOnly: true,
      secure: true,
    });
    expect(
      cookieWriteOptions(valid.APP_ORIGIN, "session").maxAge,
    ).toBeGreaterThan(0);
    expect(cookieWriteOptions(valid.APP_ORIGIN, "session")).not.toHaveProperty(
      "name",
    );
  });
  it("CSP en producción bloquea scripts sin nonce, frames y objetos", () => {
    const headers = securityHeaders("nonce-synthetic", false, true);
    expect(headers["Content-Security-Policy"]).toContain(
      "'nonce-nonce-synthetic'",
    );
    expect(headers["Content-Security-Policy"]).not.toContain("unsafe-");
    expect(headers["Content-Security-Policy"]).toContain(
      "frame-ancestors 'none'",
    );
    expect(headers["Content-Security-Policy"]).toContain("object-src 'none'");
    expect(headers["Content-Security-Policy"]).toContain(
      "upgrade-insecure-requests",
    );
    expect(headers["Cache-Control"]).toContain("no-store");
    expect(headers["Strict-Transport-Security"]).toContain("max-age=");
    expect(
      securityHeaders("another", true, false)["Content-Security-Policy"],
    ).toContain("unsafe-eval");
    expect(securityHeaders("another", true, false)).not.toHaveProperty(
      "Strict-Transport-Security",
    );
  });
});
