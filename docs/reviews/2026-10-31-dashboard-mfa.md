# Revisión de dashboard, sesión y MFA (#38)

Fecha: 31-oct-2026. Base: `main` tras #115. Alcance: RF-40, nueva migración 26,
frontera SSR, acciones de login/TOTP/logout, UI de roles y CI del panel.

## Resultado y arquitectura

El panel conserva Next.js App Router/Tailwind y usa Supabase JS desde el servidor,
con el JWT original del usuario. El dominio Python, UoW, dinero, FSM y agente no se
modifican. No se introduce un servicio propio de identidad ni service role en runtime.
La decisión está en [ADR-0022](../adr/0022-dashboard-ssr-sesion-y-mfa.md).

MFA se exige también en PostgreSQL: una política restrictiva añade sesión viva y
segundo factor cuando el usuario tiene un rol alto activo o un factor verificado.
Se combina mediante AND con los permisos existentes; no reemplaza aislamiento ni
grants. Antes de MFA, el único bootstrap devuelve nombres/IDs de negocios activos y
roles de la propia cuenta. Nunca datos operativos ni credenciales. Un rol OWNER en A
no se convierte en OWNER de B al seleccionar otro negocio.

## Hallazgos resueltos

| ID | Severidad | Escenario reproducido | Corrección y evidencia |
| :--- | :--- | :--- | :--- |
| D-01 | Alta | Redirigir a MFA en Next.js no impedía que OWNER `aal1` leyera catálogo, membresías y Storage directamente | Migración 26, `dashboard_session`; pruebas 25 fallaron antes y pasan después |
| D-02 | Alta | JWT de AUDITOR seguía leyendo tablas tras revocar su sesión | `private.require_human_session()` dentro de la guarda restrictiva; pgTAP 25 y logout + petición REST con JWT anterior en E2E |
| D-03 | Media | Una RPC DEFINER puede omitir la nueva RLS | Rechazo comprueba la guarda antes de leer/bloquear; aprobación ya exige MFA/sesión. Prueba estructural permite solo estas dos RPC humanas DEFINER revisadas |
| D-04 | Media | Una cuenta con factor verificado de otro tipo podía parecer lista en la UI aunque la BD la bloqueara | `hasVerifiedFactor` considera todos los factores verificados; solo se presenta challenge TOTP. Otro método falla cerrado y solicita recuperación administrativa; no elimina factores verificados |

No se identificaron hallazgos altos/críticos pendientes dentro de este diff revisado.
Esto no acredita las integraciones y verificaciones operativas aún pendientes del piloto.

## Segunda revisión (3-nov-2026)

Revisión independiente con la skill `scz-revision-seguridad` sobre el commit `5d750d6`.
Se fusionó #116 antes de integrar estas correcciones, que llegan con #124.

| ID | Severidad | Escenario | Estado y evidencia |
| :--- | :--- | :--- | :--- |
| D-05 | Media | Supabase Auth limita por IP ([límites oficiales](https://supabase.com/docs/guides/auth/rate-limits)). En SSR, todas las llamadas usan la IP del servidor del panel: 150 logins/renovaciones cada 5 min y 15 verificaciones MFA/min compartidas. Un atacante agota el cupo y bloquea el acceso de todos los negocios; el límite no distingue al atacante | **Decidido (4-nov): [ADR-0023](../adr/0023-limite-de-intentos-auth-en-el-borde.md).** Límite por IP en el borde del despliegue, sin clave secreta en el panel (se descarta `Sb-Forwarded-For`). El panel ya registra `rate_limited` ante un 429 de Auth (pruebas unitarias). La configuración del borde se verifica en #11 y bloquea la publicación del panel |
| D-06 | Baja | La política restrictiva y su guarda estructural solo cubrían `relkind 'r'`. Una tabla particionada futura (`'p'`) aplica solo las políticas del padre y habría quedado sin el requisito de sesión/MFA sin que la prueba lo detectara. Lo mismo ocurría con la guarda de finitud de `numeric` (prueba 21) | Corregido en #124: las pruebas 21 y 25 incluyen `'p'` y crean una tabla particionada sintética dentro de su transacción para comprobar que la guarda la detecta. La migración 26 ya estaba en `main` y no se edita; hoy no hay tablas particionadas, y las pruebas obligan a que toda tabla futura traiga su política y sus CHECK |
| D-07 | Baja | La preferencia de negocio `scz-org` no usaba `__Host-` en HTTPS: un subdominio hermano podía fijarla (*cookie tossing*). Impacto acotado porque se valida siempre contra las membresías | Corregido: `__Host-scz-org` en HTTPS mediante `organizationCookieName`. Pruebas unitarias fallan con el código anterior y pasan después; el logout ignora la variante sin prefijo |
| D-08 | Baja (residual) | Quien conozca la contraseña de un OWNER que nunca configuró MFA puede registrar primero su propio TOTP (confianza en el primer uso) | Aceptado para #38. Se mitiga con altas por invitación y recuperación verificada en #44; no se crea un bypass |

Verificación local de la segunda revisión: 26 migraciones reaplicadas desde cero
(`db reset`), **644 pgTAP** aprobadas, `db lint` sin errores y `check_repo.py` en orden;
frontend con **57 unitarias**, lint, formato, tipos y build de producción en orden. Las E2E
no corrieron en local porque Windows reservó el rango de puertos 55368–55467 (WinNAT); se
acreditan con la CI del PR.

## Revisión de los 15 controles del proyecto

| # | Control | Evidencia / resultado |
| ---: | :--- | :--- |
| 1 | Acceso de datos / service role | `frontend/lib/supabase-server.ts`: cliente por petición con clave pública y JWT original. Python sigue bajo UoW/app_backend; 845 regresiones backend. Clave privilegiada local solo en fixture Auth sintética, no datos de negocio |
| 2 | Tenant externo | Contexto sin parámetros. `selectOrganization` valida contra membresías recién leídas; una cookie falsificada no concede roles (unit/E2E) |
| 3 | RLS/FK/aislamiento | No se agregan tablas ni cambian FK. Restricción humana sobre tablas actuales, organizaciones/perfiles y Storage; pruebas 01, 23–25 y guarda estructural para tablas futuras |
| 4 | Montos | No hay cálculo monetario ni UI financiera nueva; regresiones de finitud y pagos pasan |
| 5 | Poder del LLM | Ninguna herramienta, prompt o capacidad del agente cambia |
| 6 | FSM/actor | Rechazo conserva algoritmo, locks, roles y FSM; únicamente añade requisito de acceso. Backend no gana capacidad HUMAN ni pagos |
| 7 | Evidencia vs fondos | No hay confirmación de comprobantes ni pantalla de pagos en esta entrega; aprobación sigue siendo RPC humana con `aal2` |
| 8 | Custodia | Sin cobros, transferencias, pasarela ni comisiones |
| 9 | Callbacks bancarios | No se agregan; siguen fuera del MVP |
| 10 | Webhooks | No cambian; CI existente conserva carga/caos cuando corresponde. Nueva frontera HTTP: Origin exacto en POST, tamaño acotado, autorización en cada acción y CSP nonce |
| 11 | Media | Única imagen nueva: QR TOTP de Auth, tratado como imagen codificada, nunca HTML; SVG acotado a 1 MiB. Prueba con tamaño real observado (≈406 KB). Comprobantes/OCR no se modifican |
| 12 | Prompt injection | No hay entrada nueva al LLM ni concatenación de prompts |
| 13 | Secretos/PII | HttpOnly; Secure/`__Host-` en HTTPS; no tokens en props/localStorage/logs. Eventos categóricos `auth.login/mfa/logout`. Errores genéricos; tests sintéticos y dependencias exactas sin scripts de terceros |
| 14 | Rutas Storage | Se conservan políticas por primer segmento del tenant y se añade requisito MFA/sesión. No se crean URLs firmadas ni públicas |
| 15 | SQL DEFINER | Dos helpers nuevos privados con `SET search_path=''`, acceso ligado a `auth.uid()` y grants mínimos. Bootstrap no acepta tenant/actor; se prueba la lista de RPC humanas DEFINER |

## Verificación

| Área | Comando / resultado local |
| :--- | :--- |
| Esquema | 26 migraciones reproducidas desde cero en stack local exclusivo; **642 pgTAP**, 25 archivos, aprobadas; `db lint --level error --fail-on error` sin errores |
| Backend | **845 aprobadas, 2 omitidas** (evals con IA real por decisión de AHS), cobertura **96,42 %**; ruff, formato, mypy 144 fuentes e import-linter 5/5 contratos |
| Núcleo frontend | **56 unitarias**, cobertura de líneas **100 %**, ramas **96,9 %**, declaraciones **99,53 %**, en `lib/**/*.ts`, `proxy.ts` y `app/actions.ts`. No representa cobertura TSX |
| Tipos/build | TypeScript estricto y build Next.js de producción; rutas dinámicas, sin identidad cacheada en CDN/ISR |
| Seguridad de dependencias | `npm audit --audit-level=low` sin avisos incluyendo desarrollo; `pip-audit --skip-editable` sin vulnerabilidades conocidas |
| Navegador | 9 escenarios sobre Auth/PostgREST/TOTP reales locales, sin mocks del proveedor. Edge instalado en Windows con perfil efímero; repetir en Chromium fijado mediante la CI del PR |
| Accesibilidad/visual | axe sin violaciones en login/panel/MFA revisados; capturas sintéticas de login y panel en escritorio/celular, sin desbordamiento horizontal |

La descarga de Chromium Windows completó su navegador, pero el ejecutable no inició por
un error SideBySide de su ensamblado. La verificación local usó explícitamente Edge,
sin cambiar perfiles personales. La CI usa el canal Chromium fijado por Playwright;
su resultado se consulta en el PR, separado de las pruebas locales.

Los resultados de consistencia del repositorio, gitleaks y todos los checks del commit
actual deben confirmarse en el PR antes de la revisión final de AHS. No se autoriza ni
ejecuta auto-merge.

## Escalabilidad y límites

* Clientes, roles y caché de React se limitan a cada petición; no hay estado de identidad
  compartido entre usuarios. La guarda SQL usa subquery no correlacionada para evitar
  consultar sesión/factores por cada fila. Los índices existentes cubren búsquedas por usuario.
* El acceso protegido añade una consulta actual de Auth y una RPC de contexto. El panel
  todavía **no tiene capacidad concurrente medida**; los SLO del webhook no se extrapolan.
  El despliegue deberá medir latencia/costo y ubicar cómputo cerca de São Paulo.
* Antes del piloto: #11 (staging/configuración), #44 (recuperación MFA y operación,
  límites y observabilidad de Auth). Los eventos de acceso permiten conteos por resultado;
  no se afirma disponer ya de un tablero de métricas del panel en producción.
* #40: visor de evidencias e interacción humana con importes de BD; #43: cinco flujos
  operativos completos. #31/#33: media/OCR y calibración; Meta y evals reales siguen pendientes.
* No se migra el proyecto cloud, no se usan clientes reales, no se envía WhatsApp y no
  se despliega a producción como parte de #38.
