# API de revisión humana de pagos (#34)

Implementa RF-33 con la Data API de Supabase (PostgREST + RLS), como prescribe
[ADR-0011](adr/0011-acceso-a-datos-transaccional.md). El backend automático conserva
`app_backend`/UnitOfWork y no recibe una capacidad de aprobación. No se añade un proxy
FastAPI, servicio de runtime ni una nueva decisión de arquitectura.

## Identidad y permisos

El dashboard (#38) usa `supabase-js` **solo en el servidor Next.js**, con URL y clave
publishable (o anon heredada) en su configuración de servidor. Las cookies de sesión son
HttpOnly; el encabezado `Authorization: Bearer <access_token>` lleva el JWT original de
Supabase Auth. Nunca colocar service role, contraseña de BD ni secreto de firma en el
runtime del panel. Ver [ADR-0022](adr/0022-dashboard-ssr-sesion-y-mfa.md).

PostgREST verifica firma y caducidad. Las cuatro RPC comprueban que `session_id` pertenece
a `auth.uid()`, que existe en `auth.sessions`, no superó `not_after` y el usuario no está
eliminado ni suspendido. Rechazan sesión anónima y rol distinto de `authenticated`.
Así, revocar la sesión impide una revisión posterior sin esperar al vencimiento del JWT.
Desde #38 la política restrictiva `dashboard_session` extiende ese control a las tablas
de negocio y Storage para `authenticated`; las RPC DEFINER humanas lo comprueban explícitamente.

| Operación | Permiso mínimo |
| :--- | :--- |
| Listar y ver detalle | Miembro del negocio, incluido AUDITOR, con acceso completo (sesión vigente y MFA cuando corresponde) |
| Aprobar | OWNER/ADMIN del negocio, sesión vigente y JWT `aal2` siempre |
| Rechazar | OWNER/ADMIN/STAFF del negocio con acceso completo; STAFF sin factor configurado conserva `aal1` |

OWNER/ADMIN de algún negocio activo requieren `aal2` desde el inicio del panel; también
STAFF/AUDITOR que hayan activado un factor verificado. Esta condición de acceso no cambia
qué roles pueden aprobar o rechazar. Una llamada directa con primer factor no la evita.

Tenant y permisos salen de membresías/RLS. No se aceptan `organization_id`, `actor`, `aal`
ni un usuario desde el cuerpo para elevar privilegios. Un usuario que pertenece a varios
negocios ve sus evidencias autorizadas. `anon`, `app_backend` y service role no tienen
EXECUTE en las RPC de lectura nuevas. Las RPC humanas de escritura conservan sus grants.

## Contrato

Todas las llamadas usan `POST /rest/v1/rpc/<nombre>` con cuerpo JSON. Las respuestas exitosas
llevan `Cache-Control: no-store`; el cliente tampoco debe persistir comprobantes o JWTs en
logs, analítica ni caches compartidas. No se garantiza ese encabezado para todas las respuestas
de error del gateway.

### `list_payment_evidence`

Parámetros opcionales: `p_limit` (por defecto 50, de 1 a 100), `p_before_created_at` y
`p_before_id` (ambos presentes o ambos ausentes). Devuelve:

```json
{"items": [], "next_cursor": null}
```

Lista solo `RECEIVED`, `OCR_DONE`, `AUTO_CHECK_PASSED`, `NEEDS_REVIEW`, en orden descendente
por `(created_at, id)`. Para avanzar, copiar los dos campos de `next_cursor` a los parámetros
`p_before_*`; `null` indica fin. No hay OFFSET ni conteo total. El cursor no es una autorización:
RLS se aplica en cada página. Si llegan o salen evidencias durante la navegación, refrescar
desde la primera página; no representa una instantánea de toda la bandeja.

Cada ítem incluye IDs, referencia y estado de orden/evidencia, importe extraído, total,
adelanto requerido, monto pagado y pendiente calculado por SQL, fecha, campos bancarios
acotados y ocho checks booleanos permitidos. Los importes y la confianza son texto decimal
exacto o null. El cliente formatea, no recalcula cuánto cobrar. No incluye ruta de archivo,
hashes, datos de revisión ni OCR libre/glosa. El monto extraído sigue siendo evidencia.

### `get_payment_evidence`

Entrada: `{"p_evidence_id":"<uuid>"}`. Devuelve el mismo contrato más `storage_path`,
`sha256`, `content_sha256`, `reviewed_by`, `reviewed_at`, `review_note`. Incluye evidencias
finalizadas para consultar el resultado. La ruta se expone solo si empieza por el tenant
de la fila, sin `..` ni barra inversa. La vista privada tiene `security_invoker` y no se
expone como esquema de la Data API.

No se genera una URL pública o firmada desde esta RPC. El dashboard deberá acceder al
bucket privado con su sesión y las políticas de Storage, y limitar las URLs firmadas a
cinco minutos (§8.4 del diseño). Esa pantalla y su tratamiento de media pertenecen a #40,
sobre la base de dashboard/login de #38.

### `approve_payment_evidence`

Entrada: `p_evidence_id`; opcionales `p_amount_bs` y `p_note`. Solo admite evidencias
`AUTO_CHECK_PASSED` o `NEEDS_REVIEW`. Si falta el monto, usa el extraído y persistido;
si se proporciona, representa el importe verificado por la persona en el banco del negocio,
nunca uno calculado por el LLM. Debe ser finito, positivo, con hasta dos decimales y dentro
de `numeric(12,2)`; puede enviarse como texto decimal exacto. Nota de hasta 1000 caracteres.

Bloquea la evidencia después de filtrar membresía, actualiza la revisión, inserta un único
`payments` y aplica los triggers de totales/FSM/auditoría en una transacción. Devuelve el
estado de la orden: un pago parcial puede dejarla en `AWAITING_PAYMENT`; solo el libro y
los triggers deciden si corresponde `CONFIRMED`. Aprobado no implica que la plataforma
custodie fondos: la persona debe comprobarlos en la cuenta del negocio.

### `reject_payment_evidence`

Entrada: `p_evidence_id`, `p_status` (uno de `REJECTED_DUPLICATE`, `REJECTED_MISMATCH`,
`REJECTED_FRAUD`, `REJECTED_OTHER`) y `p_note` (de 3 caracteres no blancos a 1000 en total).
Admite los cuatro estados pendientes del listado. Guarda quién, cuándo y motivo; no crea
un pago. Devuelve el estado de la orden según las evidencias pendientes.

## Errores y reintentos

| HTTP / HINT | Acción del cliente |
| :--- | :--- |
| 401 de validación JWT | Recuperar/iniciar sesión; no mostrar el token ni repetir con una clave privilegiada |
| 403 / `AUTH_REQUIRED` | Sesión revocada, ajena, anónima o usuario no habilitado: volver a autenticación |
| 403 / `MFA_REQUIRED` | Completar challenge MFA y usar el nuevo JWT original `aal2` |
| 403 / `NOT_FOUND` | No disponible o sin permiso; mismo error para otro negocio, sin revelar su existencia |
| 400 / `INVALID_PAGE` | Corregir límite o enviar el par completo del cursor |
| 400 / `INVALID_AMOUNT`, `INVALID_REJECTION` | Corregir importe/nota/estado sin repetir la entrada en logs |
| 400 / `INVALID_STATE` | Refrescar detalle: otra revisión puede haber finalizado la evidencia |

PostgREST devuelve `code`, `message`, `details`, `hint`; mapear por código estable y mostrar
mensajes seguros. Argumentos adicionales no pertenecen a la firma y son rechazados.
Otros conflictos del modelo (stock, orden o unicidad bancaria) también revierten toda la
transacción; no ocultarlos como una aprobación exitosa.

Si hay timeout, el COMMIT puede haber ocurrido: consultar detalle antes de ofrecer repetir.
No reintentar automáticamente una aprobación ni tratar todo error como fracaso definitivo.
Dos aprobaciones concurrentes se serializan: una gana y la siguiente recibe `INVALID_STATE`,
con exactamente un registro financiero. La auditoría existente registra identidad y cambios.

## Aplicación y límites

Requiere las 24 migraciones en orden. Las nuevas son hacia adelante: finitud/sesión y después
lectura. El CHECK de finitud cubre los `numeric` públicos actuales (precios, IVA, TC, porcentajes,
órdenes, evidencias y pagos); no se atribuye a columnas privadas de costos. Si hubiera NaN
histórico, la migración aborta: investigar y conciliar con la dueña, sin borrar ni reescribir
historia financiera automáticamente. Validar los CHECK recorre y bloquea tablas; antes de
aplicar a un entorno compartido, evaluar volumen, ventana y respaldo. No se aplicó a la nube.

Paginación por cursor, índice parcial por tenant/fecha/UUID y límite de 100 acotan cada respuesta.
Se reutiliza el pool de la Data API. No se ha medido aún capacidad de negocios simultáneos
ni p99 de esta bandeja; sigue pendiente carga representativa. Para la optimización RLS #112,
ver [mediciones y límites](reviews/2026-10-30-optimizacion-rls.md).

Verificación: [TESTING.md](TESTING.md) y [revisión de seguridad](reviews/2026-10-30-revision-humana-pagos.md).
Las pruebas HTTP usan PostgREST real, firmas JWT y datos sintéticos sobre PostgreSQL local.
No prueban el enrolamiento/challenge TOTP de GoTrue, proveedores reales ni movimientos de
fondos. Meta, evals reales y despliegue staging siguen fuera de esta entrega.

Referencias: [sesiones Supabase](https://supabase.com/docs/guides/auth/sessions),
[autenticación PostgREST](https://docs.postgrest.org/en/stable/references/auth.html),
[valores especiales numeric de PostgreSQL](https://www.postgresql.org/docs/17/datatype-numeric.html).
