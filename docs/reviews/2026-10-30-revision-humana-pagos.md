# Revisión de seguridad de la API humana de pagos (#34)

Fecha local: 30-oct-2026. Base del diff: `c89ebb40703feb836271e95f480bf0a868537bc9`,
flujo simulado de #31 integrado en `main` mediante #113. Riesgo alto por autorización humana,
dinero, sesiones y PII. Se revisaron las dos migraciones nuevas, sus llamadores directos,
las RPC anteriores, FSM, triggers de totales/auditoría y grants. Las 22 migraciones previas
permanecen intactas. Ninguna se aplicó a un entorno remoto en esta entrega.

Evaluación: dos hallazgos altos corregidos, cero críticos encontrados. Recomendación:
revisión final condicionada a CI del commit actual y a AHS; no autoriza desplegar ni fusionar.
Alcance directo: cuatro RPC (dos reemplazadas y dos nuevas), dos helpers y una vista privada.
La búsqueda en `backend/app` encuentra cero llamadores de estas RPC humanas: su consumidor
previsto es el dashboard, todavía pendiente. Se preserva el antecedente SEC-01 del commit
`03b01963` (MFA siempre); no se reintroduce la excepción configurable eliminada entonces.

Modelo de ataque: REV-01 requiere identidad OWNER/ADMIN con aal2 y una evidencia pendiente;
enviar `p_amount_bs="NaN"` a la RPC alteraba la integridad del libro. REV-02 requiere poseer
un JWT humano aal2 aún no vencido cuya sesión ya fue revocada; repetir la aprobación seguía
teniendo efecto. Son escenarios autenticados, no una capacidad de aprobar desde `anon`.
Los tests de JWT falso, otros roles, otro tenant y concurrencia cubren esas fronteras.

## Hallazgos reproducidos y corregidos

| ID | Severidad | Ubicación y escenario | Corrección y prueba |
| :--- | :--- | :--- | :--- |
| REV-01 | Alta | `approve_payment_evidence`, migración 09: OWNER/ADMIN con aal2 envía `NaN`. En PostgreSQL pasa `> 0`, entra al libro y puede confirmar una orden con un valor no monetario. La prueba roja observó un pago donde esperaba cero. | Migración `20261031004203_revision_humana_pagos.sql:3`: helper y CHECK de finitud en todos los numeric públicos actuales; la RPC valida antes de asignar numeric(12,2), sin redondear silenciosamente. pgTAP 21 y HTTP `test_importes_hostiles_sin_efectos` cubren NaN, infinitos, exceso de escala/rango y ausencia de efectos. |
| REV-02 | Alta | RPC de aprobación anterior: un JWT firmado y no vencido seguía aprobando después de eliminar su sesión. La regresión roja no recibió la excepción esperada. | `20261031004203_revision_humana_pagos.sql:27`: sesión vigente, titular y usuario habilitado en Auth, además del JWT/MFA; aplicada a las cuatro RPC de revisión. pgTAP 21/22 y HTTP `test_sesion_revocada_y_usuario_suspendido`, `test_tokens_invalidos_no_aprueban`. |

No se identificaron otros hallazgos altos/críticos sin tratamiento dentro de estas RPC.
La sesión vigente se comprueba en estas operaciones; no se asegura revocación inmediata
en cualquier endpoint previo de la Data API ni en una URL de Storage ya firmada.

## Quince controles obligatorios

| # | Evaluación y evidencia |
| :--- | :--- |
| 1 | Acceso: no se agrega consulta del backend. El usuario humano usa JWT original + PostgREST/RLS según ADR-0011; exigir app_backend/UoW en ese camino eliminaría su identidad humana. Backend automático y sus UoW no cambian. `test_tokens_invalidos_no_aprueban[role]` y pgTAP 21 verifican ausencia de privilegio automático. |
| 2 | Tenant: las firmas solo reciben IDs de evidencia y argumentos de revisión/página. Membresías se filtran antes del lock en `approve/reject_payment_evidence`; lectura usa RLS invoker. `test_campos_de_autoridad_no_forman_parte_de_las_rpc` rechaza parámetros tenant/actor/aal inyectados. |
| 3 | Esquema: no hay tabla de negocio nueva ni cambio de FK/RLS. La vista privada es security_invoker/security_barrier, join compuesto por tenant y orden; grants mínimos. pgTAP 01/05/22 y `test_otro_negocio_no_lee_ni_aprueba` verifican aislamiento y respuesta opaca. |
| 4 | Dinero: `private.payment_due` y triggers existentes calculan; la vista devuelve texto exacto. La corrección humana del importe se valida en SQL, sin cálculos Python/JS/LLM. pgTAP 21/22 y HTTP verifican importes "30.00" y valores hostiles. |
| 5 | LLM: no se añade herramienta de aprobación ni acceso a estas RPC para app_backend. Las lecturas no incluyen OCR libre/glosa; checks booleanos con lista cerrada. El LLM no recibe JWT humano. `test_bandeja_y_detalle_seguros`, pgTAP 21/22. |
| 6 | FSM/actor: se conserva algoritmo de migraciones 09/06 y transiciones existentes; solo OWNER/ADMIN aal2 aprueba, STAFF puede rechazar sin dinero, AUDITOR solo lee. HTTP `test_mfa_roles_y_rechazo_staff` y suites pgTAP 02/06/08/09 comprueban la compatibilidad. |
| 7 | Confirmación: solo la inserción atómica en payments puede registrar fondos y actualizar totales. La evidencia previa sigue siendo evidencia. Dos aprobaciones concurrentes generan un pago, identidad del dueño y una entrada auditada: `test_dos_aprobaciones_concurrentes_un_solo_pago`. |
| 8 | Custodia: no se agrega cuenta, comisión, cobro ni API bancaria. La persona verifica la cuenta del negocio; los contratos de QR estático de ADR-0013/0014 permanecen. `API_REVISION_PAGOS.md`, sección aprobar. |
| 9 | Callback bancario: no existe integración nueva; fuera del MVP. No se simula una confirmación bancaria ni se atribuye autenticación de callback no implementado. |
| 10 | Entradas: las RPC reciben JWT original y argumentos acotados, sin proxy externo. Webhook HMAC/idempotencia existente intacto. El lock y estado final impiden pago duplicado; no se promete reintento transparente tras timeout. HTTP de concurrencia y contrato de reintentos. |
| 11 | Media: sin descarga/decoder nuevo. Se conservan límites, firma, re-codificación y hashes de #31; la RPC de detalle solo entrega ruta privada del tenant. `test_bandeja_y_detalle_seguros`, suites existentes de media/comprobantes. No se implementa aquí el visor. |
| 12 | Inyección: las notas/textos acotados son datos, no prompts ni HTML. OCR libre queda fuera de la proyección. Las herramientas estrictas existentes no cambian. El futuro visor debe renderizar texto escapado, sin HTML libre (#40, sobre dashboard/login #38). |
| 13 | Datos/secretos: no hay logs nuevos de JWT, notas o imágenes. Pruebas solo con usuarios/correos sintéticos y claves de firma aleatorias locales; helper con secretos fuera de argv literal y repr. Auditoría financiera privada conserva quién/cuándo/antes/después. HTTP y checker del repo; gitleaks también es check obligatorio de CI. |
| 14 | Storage: ninguna ruta externa de entrada en estas RPC. `payment_review` valida prefijo del organization_id de la fila y excluye traversal/barra inversa; listado omite ruta y hashes. No genera enlaces públicos ni firma con service role. El acceso de usuario sigue sujeto a políticas del bucket. |
| 15 | DEFINER: `require_human_session`, approve y reject tienen search_path vacío y nombres calificados. Lecturas/helper numérico son INVOKER; vista invoker. pgTAP 01/05, revisión de migraciones y lint public/private sin errores. |

## Arquitectura y escalabilidad

Se conserva el monolito modular hexagonal, UoW para procesos automáticos y Data API/RLS
para dashboard, tal como deciden ADR-0002/0011. No se necesita ADR nuevo porque no se elige
otro proveedor ni se cambia ese límite. Ningún SDK ni servicio de runtime añadido; cinco
contratos de import-linter pasan. Cambio Python de producción: código de error `INVALID_PAGE`.

La bandeja usa keyset por `(created_at, id)`, límite máximo 100, `limit+1` sin COUNT total y
un índice parcial `(organization_id, created_at DESC, id DESC)` para los cuatro estados
pendientes. Estado sigue siendo enum en la vista, compatible con el predicado del índice.
Importes como texto evitan pérdida por float. Lectura invoker respeta membresías y revocación;
la función estable de sesión se consulta como subquery en la vista para evitar una consulta
por cada fila. No se hace I/O de red dentro de una transacción de revisión.

El bloqueo por evidencia serializa aprobaciones; pertenencia se filtra antes de tomarlo.
Esto no acredita capacidad de tenants simultáneos ni p99 de bandeja a volumen alto. Esos
ensayos, el impacto de más membresías y la contención en órdenes requieren carga propia.
Advisors local conserva **9 advertencias preexistentes de rendimiento** (6 auth_rls_initplan,
3 multiple_permissive_policies), en seguimiento #112; no se presentan como resueltas.

La migración valida CHECK sobre las tablas numeric públicas actuales; con volumen puede
recorrerlas y bloquear escrituras. Antes de staging/producción: revisar datos, respaldo,
ventana y estrategia de validación. Si hay NaN histórico aborta; no lo convierte ni borra
automáticamente. El helper no protege por esta migración los numeric privados de costos.

## Verificación y pendientes

Sobre PostgreSQL 17 de Supabase local aislado, 24 migraciones: **357 pgTAP**, lint SQL
public/private sin errores. Backend: **845 aprobadas, 2 evals reales omitidas por decisión
de AHS, 96,42 % de cobertura**; ruff/formato, mypy (144 archivos), cinco contratos de imports
y pip-audit sin vulnerabilidades conocidas. Dentro de esa suite corren **20 pruebas HTTP**
contra PostgREST real v16.3 fijado por digest, con firmas/JWTs y sesiones sintéticas.

La repetición HTTP posterior a un ajuste de tipado falló al iniciar porque Docker Desktop
estaba detenido (ConnectionRefusedError/daemon no disponible). Tras reactivarlo, las 20
pasaron de nuevo. No se cambió código de autorización para ocultar ese fallo ambiental.

El contenedor HTTP de pruebas tiene rol temporal sin app_backend/service role, HTTP solo
en loopback, filesystem read-only, sin capabilities y límites de memoria/procesos; se elimina
junto a su rol al finalizar. Las pruebas no cambian authenticator ni requieren claves reales.
La BD dedicada y el proyecto local original se distinguen por puerto y nombre.

Pendientes: dashboard/enrolamiento/challenge TOTP real (#38), visor (#40), validación en staging (#11),
enrutamiento y proveedores reales de #31, calibración OCR #33, cuotas concurrentes #25,
evals reales #28 y optimización #112. CI y revisión final de AHS corresponden al commit del PR;
pruebas locales aprobadas no equivalen a despliegue, certificación ni piloto habilitado.
