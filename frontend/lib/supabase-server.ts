import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { readConfig } from "./config";
import { cookieWriteOptions, sessionCookieOptions } from "./security";

export async function createClient(writable = false) {
  const config = readConfig(process.env);
  const jar = await cookies();
  return createServerClient(config.url, config.key, {
    cookieOptions: sessionCookieOptions(config.origin),
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (pending) => {
        // Proxy renueva antes de renderizar; los Server Components solo leen.
        // Las acciones escriben y propagan cualquier fallo de persistencia.
        if (writable)
          for (const cookie of pending)
            jar.set(
              cookie.name,
              cookie.value,
              cookieWriteOptions(config.origin, cookie.value),
            );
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
}
