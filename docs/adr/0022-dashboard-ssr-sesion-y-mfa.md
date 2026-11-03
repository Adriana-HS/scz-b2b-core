# ADR-0022: Centralizar la sesión del dashboard en el servidor y exigir MFA en PostgreSQL

* **Estado:** Aceptado
* **Fecha:** 2026-10-31
* **Relacionado:** RF-40, ADR-0002, ADR-0011, ADR-0016, SYSTEM_DESIGN.md §8.2, issue #38, migración `20261031132412_contexto_dashboard.sql`

## Contexto

El panel Next.js necesita reflejar el rol de cada membresía y exigir MFA a OWNER/ADMIN.
Un redirect en la UI no impide usar el JWT `aal1` directamente contra PostgREST. Además,
verificar la firma de un JWT no prueba que su sesión siga vigente: la sesión puede haberse
revocado mientras el token aún no venció. No debemos introducir service role ni emitir
tokens propios para resolverlo. Las políticas anteriores permitían algunas operaciones
de OWNER/ADMIN con primer factor; RF-40 exige completar primero el acceso al panel.

La documentación oficial consultada y sus límites están en
[la investigación del dashboard](../research/2026-10-31-dashboard-auth.md).

## Decisión

Usar Supabase Auth desde el servidor Next.js, con cookies HttpOnly, JWT original del
usuario y RLS; exigir una sesión vigente y MFA cuando corresponda también en PostgreSQL.
Exponer antes de MFA únicamente un contexto mínimo de las propias membresías activas.

1. Cliente SSR por petición, sin cliente Auth en el navegador ni tokens en localStorage,
   props o logs. Cookies Secure con prefijo `__Host-` en HTTPS, SameSite Lax y path `/`.
   El entorno HTTP loopback usa un nombre separado para pruebas. No existe caché global
   de clientes, usuarios ni roles. Las páginas son dinámicas y llevan `private, no-store`.
2. Proxy verifica/renueva tokens y conserva todos los fragmentos y encabezados del SDK.
   Páginas y acciones consultan `getUser()` y la RPC de contexto: se comprueban usuario,
   sesión viva y membresías actuales. Logout revoca solo la sesión actual explícitamente.
3. Política restrictiva `dashboard_session`, solo `TO authenticated`, sobre tablas de
   negocio actuales, organizaciones, perfiles y objetos Storage. Comprueba sesión viva;
   OWNER/ADMIN de algún negocio activo, o cualquier usuario con factor verificado, debe
   presentar `aal2`. STAFF/AUDITOR sin factor conservan `aal1`. Una membresía OWNER en A
   exige completar MFA aunque se seleccione el rol STAFF en B. El rol efectivo de B sigue
   siendo STAFF. Las políticas permisivas, grants y ruta `app_backend` no se amplían.
   El panel verifica TOTP. Si Auth tiene únicamente otro tipo de factor verificado,
   falla cerrado y solicita recuperación administrativa; no ofrece un alta que omita el factor existente.
4. `public.dashboard_context()` es INVOKER y delega en el bootstrap privado DEFINER de
   `search_path=''`: devuelve solo AAL, IDs/nombres acotados de negocios activos y rol
   donde `user_id=auth.uid()`. La lectura privilegiada evita la circularidad de exigir
   MFA para averiguar que se debe configurar MFA. No acepta tenant/actor ni devuelve
   clientes, pagos, email o credenciales. Es una excepción explícita y probada al acceso
   ordinario bajo RLS; no autoriza datos operativos.
5. La RPC DEFINER de rechazo aplica el mismo requisito antes de leer/bloquear evidencias.
   La aprobación ya requiere `aal2` incondicional. Las lecturas INVOKER heredan la política
   restrictiva. El rechazo de STAFF sin factor no exige un nuevo segundo factor; el acceso
   completo de OWNER/ADMIN sí. Precios y FSM conservan sus controles sensibles propios.
6. Acciones POST con Origin exacto de `APP_ORIGIN`, CSP con nonce por respuesta, sin
   scripts inline libres ni frames; errores públicos genéricos y eventos sin PII.

## Alternativas consideradas

| Alternativa | A favor | En contra |
| :--- | :--- | :--- |
| SDK Auth en navegador y cookies accesibles por JavaScript | Flujo estándar para cliente y Realtime | Expone tokens a JavaScript; añade otra frontera de autenticación que #38 no necesita |
| MFA solo en layout/página | Poca implementación | Un JWT de primer factor permite saltarse la UI usando la API de datos |
| Todas las llamadas mediante service role | Facilita bootstrap | Omite RLS y contradice las garantías de ADR-0002 |
| Obligar MFA a todos los roles desde el primer acceso | Regla uniforme | Amplía el requisito RF-40; se conserva como opción voluntaria para STAFF/AUDITOR |

## Consecuencias

* (+) El acceso directo y las sesiones revocadas tienen controles verificables en BD.
* (+) El monolito modular y las transacciones financieras siguen intactos. El panel es
  su frontera de presentación; no se crea un microservicio de identidad propio.
* (−) Cada petición protegida requiere Auth y una RPC adicional. La condición RLS usa
  subquery escalar para evaluarse por sentencia, no por fila. Aún no se mide capacidad
  concurrente del panel ni se afirma que los SLO del webhook acrediten esa capacidad.
* (−) Sin renderizado estático/ISR ni CDN compartida en páginas con identidad. El cómputo
  deberá quedar próximo a la BD cuando se configure el despliegue.
* (−) Recuperación/pérdida del autenticador requiere un procedimiento operativo verificado
  antes del piloto (#44); no se ofrece un bypass de MFA ni una recuperación improvisada.
* (−) Futuras tablas de negocio deben incorporar también la política restrictiva; la
  prueba de estructura lo exige, también para tablas particionadas (`relkind 'p'`).
  Futuras RPC DEFINER humanas deben aplicar el requisito.
* (−) **Abierto, antes del piloto:** Supabase Auth limita los intentos por IP y, en esta
  frontera SSR, todas las llamadas salen de la IP del servidor del panel. El cupo compartido
  es de 150 logins/renovaciones cada 5 min y 15 verificaciones MFA por minuto: un atacante
  puede agotarlo para todos los negocios, y el límite no distingue al atacante. Reenviar la
  IP real (`Sb-Forwarded-For`) exige una clave secreta en el servidor del panel, lo que
  contradice esta decisión. La alternativa es limitar en el borde del despliegue (#11).
  Requiere decisión de la dueña y un ADR nuevo; no se despliega el panel sin resolverlo.
* (−) No se habilita Realtime Auth en navegador en esta entrega. Si una pantalla futura
  lo necesita, se revisará esta frontera con un ADR y su modelo de amenazas.

## Verificación

`24_dashboard_context` comprueba bootstrap mínimo, roles mixtos, organizaciones inactivas,
revocación y suspensión. `25_dashboard_mfa_boundary` comprueba RLS directa, Storage,
MFA voluntario, excepción de bootstrap y ausencia de efecto en backend. La matriz de
roles anterior se conserva tras el requisito de acceso completo. Playwright usa GoTrue,
PostgREST y TOTP reales locales, con usuarios y negocios sintéticos. Las pruebas unitarias
cubren configuración, privilegios, cookies, CSP y selección de membresía.
