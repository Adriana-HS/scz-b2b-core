export function sameOrigin(origin: string | null, expected: string): boolean {
  return origin === expected;
}

export function sessionCookieOptions(origin: string) {
  const secure = origin.startsWith("https://");
  return {
    name: secure ? "__Host-scz-session" : "scz-session",
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  };
}

// Preferencia de negocio activo. En HTTPS usa `__Host-` como la sesión: un subdominio
// hermano no puede fijarla ni sobrescribirla. Igual se valida contra las membresías.
export function organizationCookieName(origin: string): string {
  return origin.startsWith("https://") ? "__Host-scz-org" : "scz-org";
}

export function cookieWriteOptions(origin: string, value: string) {
  const { name: _name, ...options } = sessionCookieOptions(origin);
  return { ...options, maxAge: value === "" ? 0 : options.maxAge };
}

export function securityHeaders(
  nonce: string,
  dev: boolean,
  https: boolean,
): Record<string, string> {
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${dev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
  return {
    "Content-Security-Policy": csp,
    "Cache-Control": "private, no-store, max-age=0",
    Pragma: "no-cache",
    Expires: "0",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    ...(https ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
  };
}
