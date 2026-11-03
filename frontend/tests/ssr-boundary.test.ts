import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  getAll: vi.fn(),
  set: vi.fn(),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: mocks.create }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: mocks.getAll, set: mocks.set }),
}));
import { createClient } from "@/lib/supabase-server";
import { proxy } from "@/proxy";
import type { CookieOptions } from "@supabase/ssr";

interface Options {
  cookies: {
    getAll: () => { name: string; value: string }[];
    setAll: (
      changes: { name: string; value: string; options?: CookieOptions }[],
      headers?: Record<string, string>,
    ) => void;
  };
  global: { fetch: typeof fetch };
}
const options = () => mocks.create.mock.calls.at(-1)![2] as Options;
const getClaims = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_ORIGIN", "https://panel.example.test");
  vi.stubEnv("SUPABASE_URL", "https://synthetic.supabase.co");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_synthetic");
  mocks.getAll.mockReturnValue([
    { name: "__Host-scz-session.0", value: "old" },
  ]);
  mocks.create.mockReturnValue({ auth: { getClaims } });
});

describe("cliente SSR aislado por petición", () => {
  it("los componentes leen; solo las acciones persisten con flags seguros", async () => {
    await createClient();
    expect(options().cookies.getAll()).toEqual([
      { name: "__Host-scz-session.0", value: "old" },
    ]);
    options().cookies.setAll([
      {
        name: "__Host-scz-session.0",
        value: "new",
        options: { httpOnly: false, domain: ".example.test" },
      },
    ]);
    expect(mocks.set).not.toHaveBeenCalled();
    await createClient(true);
    options().cookies.setAll([
      {
        name: "__Host-scz-session.1",
        value: "new",
        options: { httpOnly: false },
      },
    ]);
    expect(mocks.set).toHaveBeenCalledWith(
      "__Host-scz-session.1",
      "new",
      expect.objectContaining({ httpOnly: true, secure: true, path: "/" }),
    );
    mocks.set.mockImplementation(() => {
      throw new Error("persistence failed");
    });
    expect(() =>
      options().cookies.setAll([
        { name: "__Host-scz-session.1", value: "new" },
      ]),
    ).toThrow("persistence failed");
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });
  it("el fetch no cachea ni sigue redirects; conserva una señal de cancelación externa", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetcher);
    await createClient();
    await options().global.fetch("https://synthetic.supabase.co/auth/v1/user");
    expect(fetcher).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        cache: "no-store",
        redirect: "error",
        signal: expect.any(AbortSignal),
      }),
    );
    const signal = AbortSignal.timeout(100);
    await options().global.fetch("https://synthetic.supabase.co/auth/v1/user", {
      signal,
    });
    expect(fetcher).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ signal }),
    );
    vi.unstubAllGlobals();
  });
});

describe("Proxy: renovación y frontera HTTP", () => {
  it("rechaza Origin ausente/ajeno antes de acceder a Auth", async () => {
    for (const origin of [undefined, "https://evil.example.test"]) {
      const request = new NextRequest("https://panel.example.test/login", {
        method: "POST",
        headers: origin ? { origin } : {},
      });
      expect((await proxy(request)).status).toBe(403);
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("nonce nuevo y no-store sin confiar en headers suministrados", async () => {
    const first = await proxy(
      new NextRequest("https://panel.example.test/login", {
        headers: {
          "x-nonce": "evil",
          "Content-Security-Policy": "unsafe-inline",
        },
      }),
    );
    const second = await proxy(
      new NextRequest("https://panel.example.test/login"),
    );
    const csp = first.headers.get("content-security-policy")!;
    expect(csp).toContain("'nonce-");
    expect(csp).not.toContain("evil");
    expect(csp).not.toBe(second.headers.get("content-security-policy"));
    expect(first.headers.get("cache-control")).toContain("no-store");
    expect(getClaims).toHaveBeenCalledTimes(2);
  });
  it("conserva todos los fragmentos renovados y el request ve el token nuevo", async () => {
    getClaims.mockImplementation(async () => {
      expect(options().cookies.getAll()).toEqual([
        { name: "__Host-scz-session.0", value: "old" },
      ]);
      options().cookies.setAll(
        [{ name: "__Host-scz-session.0", value: "new" }],
        { "Cache-Control": "public, max-age=999", "X-SDK": "present" },
      );
      options().cookies.setAll([
        { name: "__Host-scz-session.1", value: "chunk" },
      ]);
    });
    const request = new NextRequest("https://panel.example.test/", {
      method: "POST",
      headers: {
        origin: "https://panel.example.test",
        cookie: "__Host-scz-session.0=old",
      },
    });
    const response = await proxy(request);
    expect(response.cookies.getAll().map((c) => c.value)).toEqual([
      "new",
      "chunk",
    ]);
    expect(response.cookies.getAll().every((c) => c.httpOnly && c.secure)).toBe(
      true,
    );
    expect(response.headers.get("x-middleware-request-cookie")).toContain(
      "new",
    );
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(request.cookies.get("__Host-scz-session.1")?.value).toBe("chunk");
  });
  it("el fetch del proxy tiene timeout y no sigue redirects ni guarda respuestas", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetcher);
    await proxy(new NextRequest("https://panel.example.test/"));
    await options().global.fetch("https://synthetic.supabase.co/auth/v1/user");
    const signal = AbortSignal.timeout(100);
    await options().global.fetch("https://synthetic.supabase.co/auth/v1/user", {
      signal,
    });
    expect(fetcher).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ signal, cache: "no-store", redirect: "error" }),
    );
    vi.unstubAllGlobals();
  });
});
