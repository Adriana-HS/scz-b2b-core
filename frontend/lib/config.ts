export interface DashboardConfig {
  origin: string;
  url: string;
  key: string;
}

function safeUrl(value: string | undefined): string {
  if (!value) throw new Error();
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && local)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Error();
  return url.origin;
}

// Clasifica la clave del proyecto, no verifica ni autoriza JWTs de usuarios.
function publicKey(value: string | undefined): string {
  if (!value || value.length > 4096) throw new Error();
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return value;
  const parts = value.split(".");
  if (parts.length !== 3) throw new Error();
  const payload: unknown = JSON.parse(
    Buffer.from(parts[1], "base64url").toString("utf8"),
  );
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("role" in payload) ||
    payload.role !== "anon"
  )
    throw new Error();
  return value;
}

export function readConfig(
  env: Record<string, string | undefined>,
): DashboardConfig {
  try {
    return {
      origin: safeUrl(env.APP_ORIGIN),
      url: safeUrl(env.SUPABASE_URL),
      key: publicKey(env.SUPABASE_PUBLISHABLE_KEY),
    };
  } catch {
    // Un error nunca repite URLs con credenciales ni claves configuradas.
    throw new Error("Configuración del panel no válida");
  }
}
