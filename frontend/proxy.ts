import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { readConfig } from "@/lib/config";
import {
  cookieWriteOptions,
  sameOrigin,
  securityHeaders,
  sessionCookieOptions,
} from "@/lib/security";

export async function proxy(request: NextRequest) {
  const config = readConfig(process.env);
  const nonce = Buffer.from(
    crypto.getRandomValues(new Uint8Array(16)),
  ).toString("base64");
  const headers = securityHeaders(
    nonce,
    process.env.NODE_ENV === "development",
    config.origin.startsWith("https:"),
  );
  if (
    request.method === "POST" &&
    !sameOrigin(request.headers.get("origin"), config.origin)
  ) {
    return new NextResponse("Solicitud no permitida", { status: 403, headers });
  }
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set(
    "Content-Security-Policy",
    headers["Content-Security-Policy"],
  );
  let response = NextResponse.next({ request: { headers: requestHeaders } });
  const pending = new Map<string, { value: string; options: CookieOptions }>();
  const client = createServerClient(config.url, config.key, {
    cookieOptions: sessionCookieOptions(config.origin),
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (changes, cacheHeaders) => {
        for (const cookie of changes) {
          request.cookies.set(cookie.name, cookie.value);
          pending.set(cookie.name, {
            value: cookie.value,
            options: cookieWriteOptions(config.origin, cookie.value),
          });
        }
        requestHeaders.set("cookie", request.headers.get("cookie") ?? "");
        response = NextResponse.next({ request: { headers: requestHeaders } });
        for (const [name, cookie] of pending)
          response.cookies.set(name, cookie.value, cookie.options);
        for (const [name, value] of Object.entries(cacheHeaders ?? {}))
          response.headers.set(name, value);
      },
    },
    global: {
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          cache: "no-store",
          redirect: "error",
          signal: init?.signal ?? AbortSignal.timeout(8000),
        }),
    },
  });
  // Verifica/renueva el JWT. Cada página/acción consulta además usuario y sesión vigentes.
  await client.auth.getClaims();
  for (const [name, value] of Object.entries(headers))
    response.headers.set(name, value);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
