# Dashboard y Supabase Auth: fuentes verificadas el 31-oct-2026

| Fuente primaria | Consecuencia aplicada |
| :--- | :--- |
| [Supabase SSR](https://supabase.com/docs/guides/auth/server-side/creating-a-client) | Cliente por petición; Proxy renueva la sesión y conserva cookies/headers. `getClaims` valida JWT; no confiar en `getSession().user` para autorizar. |
| [Guía avanzada SSR](https://supabase.com/docs/guides/auth/server-side/advanced-guide) | Una firma vigente no acredita revocación. Las comprobaciones sensibles usan usuario y sesión actuales. HttpOnly aquí es viable porque no hay cliente Auth en el navegador; es una decisión explícita diferente del flujo universal navegador/servidor. |
| [MFA TOTP](https://supabase.com/docs/guides/auth/auth-mfa/totp) | Enroll, challenge y verify de Auth; JWT `aal2` tras verificar. La autorización en BD debe exigir ese nivel donde corresponde. |
| [Next.js CSP](https://nextjs.org/docs/app/guides/content-security-policy) | Nonce en request y response, renderizado dinámico; no atribuir a CDN/ISR las páginas con nonce e identidad. |
| [Seguridad de datos Next.js](https://nextjs.org/docs/app/guides/data-security) | Server Actions son entradas públicas: autenticar y autorizar cada acción, validar parámetros y origen. |
| [Plugin oficial ESLint Next.js](https://nextjs.org/docs/app/api-reference/config/eslint) | Configuración directa del plugin oficial, TypeScript y hooks. Accesibilidad verificada en navegador con axe. |
| [Aviso oficial minimatch GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) | La resolución inicial incluía versiones afectadas. Se elimina el árbol heredado del metapaquete ESLint y se fija minimatch 11.0.3 mediante override, sin omitir avisos. |

Versiones exactas verificadas en npm e instaladas: Node 24.15.0, Next.js 16.4.3,
React 19.3.1, Supabase JS 2.118.0, SSR 0.12.7, TypeScript 6.0.3. Se mantiene TypeScript
dentro del rango admitido por el parser ESLint; la última versión disponible no se adopta
si rompe esa compatibilidad. `package-lock.json` conserva integridad y `.npmrc` deshabilita
scripts de instalación de dependencias. La CI ejecuta `npm audit` incluyendo desarrollo.

## Verificado el 3-nov-2026

| Fuente primaria | Consecuencia aplicada |
| :--- | :--- |
| [Límites de Supabase Auth](https://supabase.com/docs/guides/auth/rate-limits) | Límites por IP: contraseña y renovación 150 cada 5 min (configurable, cupo compartido); MFA 15 por minuto (no configurable). `Sb-Forwarded-For` solo funciona con clave secreta (`sb_secret`); no con la publicable ni con `anon`/`service_role`. En SSR, todos los usuarios comparten la IP del servidor del panel. Decisión: [ADR-0023](../adr/0023-limite-de-intentos-auth-en-el-borde.md). |

No se infiere de estas fuentes capacidad concurrente, configuración del proyecto cloud,
cumplimiento operativo de recuperación MFA ni permiso para publicar en producción.
