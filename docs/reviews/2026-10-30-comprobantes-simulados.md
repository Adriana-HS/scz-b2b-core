# Revisión del flujo de comprobantes simulados (#31)

Base: `aed5de72776e8e7852b7237b7cbd72303767fd68` (`main` tras #108). Riesgo de revisión alto por
archivos externos, datos financieros, estados y multi-tenancy. Revisión del diff y dependencias
directas: UoW, outbox, FSM de órdenes/evidencias, privilegios de revisión, cola y auditoría.
Se conserva el endurecimiento de SEC-01/SEC-02; no se modifica ninguna de las 21 migraciones previas.

## Hallazgos tratados

| ID | Severidad | Escenario | Corrección y evidencia |
| :--- | :--- | :--- | :--- |
| PAY-01 | Alta | El índice previo acepta alias bancarios y números con ceros diferentes como transacciones distintas. | Índice global sobre funciones canónicas en migración `20261030203757`, sin reescribir historia. pgTAP 20 y `test_transaccion_global_normalizada_sin_exponer_otro_negocio` verifican rechazo opaco y RLS. |
| PAY-02 | Alta | Una orden/mensaje de otro cliente o negocio podría asociarse a un comprobante por IDs manipulados. | Registro con contexto confiable/UoW; FK compuesta del mensaje y trigger que comprueba conversación, cliente y orden; fuente inmutable. `test_mensaje_ajeno_y_columnas_inmutables`, pgTAP 20 y aislamiento de la suite. |
| PAY-03 | Media | Reenviar un webhook o repetir un job duplica avisos/evidencias o altera la captura revisada. | Unicidad `(organization_id,source_message_id)`, bloqueos, hashes inmutables y outbox idempotente; reintentos concurrentes y finales probados. SHA exacto duplicado registra otro intento rechazado. |
| PAY-04 | Media | Un archivo falso, animado, muy grande o con EXIF llega a OCR/Storage; una sustitución posterior cambia lo analizado. | Firma y decoder JPEG/PNG, límites de bytes/píxeles, orientación y re-codificación limpia, SHA original y del archivo limpio. Pruebas de media y de integridad antes de llamar a OCR. |
| PAY-05 | Alta | Interpretar un OCR coincidente como autorización de cobro. | Cadena solo prioriza evidencia. Ninguna escritura en `payments`; aprobación humana/MFA existente intacta. Integración comprueba orden `PAYMENT_REVIEW`, libro sin pagos y acuse «en verificación». |
| PAY-06 | Media | Cancelar repetidamente entradas libera el semáforo aunque los threads de decodificación siguen vivos, permitiendo agotar recursos. | Se protege la tarea de preparación y se libera capacidad al terminar el decoder, también si el solicitante fue cancelado. Regresión roja/verde en `test_receipt_cancellation.py`: un tercer decoder espera mientras los dos primeros siguen activos. |

No se identificaron hallazgos críticos o altos nuevos sin tratamiento en el alcance simulado.
Esto no es una certificación del flujo con proveedores reales; sus conexiones siguen pendientes.

## Quince controles del proyecto

| # | Control y evidencia |
| :--- | :--- |
| 1 | UoW: `application/payments.py` abre siempre el contexto BOT/SYSTEM; repositorio se obtiene solo con UoW activa. `unit_of_work.py` conserva `SET LOCAL` parametrizado y rol `app_backend`; sin service role de datos. |
| 2 | Tenant: no endpoint ni tool LLM nuevos. `SubmitReceipt` es una entrada interna que exige selección de contexto/orden/mensaje por el servidor; el job solo contiene `evidence_id`. Test de job en otro tenant falla cerrado. |
| 3 | Esquema: se amplían tablas con RLS existente, sin tabla desprotegida. FK `(organization_id,source_message_id)`, índice y unicidad compuestos. pgTAP 01/05/20 verifican RLS, índices y aislamiento. |
| 4 | Dinero: `private.payment_due` en la nueva migración calcula adelanto/saldo. Python solo compara Decimal extraído contra la cifra SQL. pgTAP cubre completo, adelanto, pagos parciales, saldo y mínimo cero. |
| 5 | LLM: el puerto Vision solo devuelve `ReceiptExtraction`; no recibe herramientas ni capacidad de cambiar precios/estados. Se descartan raw/glosa y campos inválidos antes de persistir. Modelo real y cuotas del OCR pendientes. |
| 6 | FSM: registro avanza QUOTED/HELD → AWAITING_PAYMENT → PAYMENT_REVIEW; evidencia RECEIVED → OCR_DONE → clasificación. No incorpora HUMAN ni modifica transiciones/privilegios previos. pgTAP 02/06/08/09 y la integración no crean pagos. |
| 7 | Comprobante: acuse fijo de verificación, nunca confirmación. `AUTO_CHECK_PASSED` sigue sujeto a la RPC humana; pHash parecido pide revisión, no acusa fraude. |
| 8 | Fondos: QR leído de `bank_accounts` del tenant, ruta privada validada por prefijo. No cuenta de plataforma, comisión ni custodia. El envío de esa imagen aún no está conectado. |
| 9 | Banco: no callback ni API bancaria; fuera del MVP por ADR-0014. |
| 10 | Entrada: webhook HMAC existente no cambia. La simulación parte de mensajes ya persistidos, añade idempotencia de origen y prueba tres recepciones concurrentes. El enrutamiento real del webhook está pendiente y no se atribuye aquí un E2E remoto. |
| 11 | Media: `infrastructure/media/receipt_image.py:31` y tests unitarios verifican firma/tamaño/píxeles/animación/EXIF/SHA original. pHash versionado identifica recompresión y recorte pequeño de los ejemplos sintéticos. |
| 12 | Inyección: raw y glosa descartados; texto OCR no se coloca en un prompt ni en herramientas. Acuse determinista. La entrada del futuro adaptador real deberá validar su esquema estricto. |
| 13 | Datos: ningún log nuevo de captura, OCR o claves. Fixtures sintéticas; no claves ni datos de clientes. Auditoría financiera privada existente conserva trazabilidad de antes/después bajo RLS. |
| 14 | Storage: ruta exacta `<org>/evidence/<uuid>.jpg` generada por el repositorio y exigida por trigger. SHA del archivo limpio cotejado antes de OCR; prueba de sustitución no llama al modelo. |
| 15 | Funciones: todas las nuevas son SECURITY INVOKER con `search_path=''`; privilegios explícitos y sin anon. No se altera ninguna DEFINER previa. pgTAP 01/05 y lint SQL sin errores. |

## Arquitectura, rendimiento y límites

Se implementan puertos pequeños, inyección por constructor, UoW/Repository, outbox y Chain of
Responsibility en el dominio. El backend conserva dos procesos; no se agrega otro servicio.
Pillow 13.0.0 ya estaba fijado en el lock como dependencia transitiva del PDF; ahora se declara
directamente y no se actualizan otros paquetes. Cinco contratos de import-linter aprobados.

La auditoría encontró posteriormente siete avisos en el lector de PDF de pruebas `pypdf 6.21.2`.
Se corrigieron por separado en [#110](https://github.com/Adriana-HS/scz-b2b-core/pull/110), issue #109,
con mínimo 6.21.4 y artefactos/hashes actualizados. La revisión de pagos se apoya en ese commit;
32 pruebas de PDF y la suite completa se repitieron con la versión corregida. Auditoría sin
vulnerabilidades conocidas; el paquete propio del repositorio no existe en PyPI y no se audita allí.

El alcance directo nuevo tiene un consumidor de cada caso de uso en las simulaciones; el verificador
se registra opcionalmente en `worker.build_handlers`. La ejecución normal no inyecta OCR/Storage ni
consume esos jobs. No se altera el sender de Meta ni el registro de las seis herramientas del agente.
El pool, sus timeouts y la FSM humana mantienen su historia previa (pool: `e26ca321`/`4b9df68a`).

La normalización de imágenes corre fuera del event loop con máximo dos preparaciones simultáneas
por instancia; bytes y píxeles están acotados. Las transacciones no abarcan Storage ni OCR; el OCR
tiene timeout. Clasificación usa bloqueo por tenant y hasta 501 hashes recientes mediante índice:
exceder 500 antecedentes o encontrar una versión desconocida obliga a revisión. No se ofrece una
garantía de detectar recortes grandes, montajes o falsificaciones completas. El índice global
protege identidad bancaria, no prueba la existencia del pago.

`EXPLAIN` de la consulta con rol `app_backend` y RLS utiliza `idx_evidence_phash_recent` en la BD
local. Esto acredita el acceso por índice de esa consulta, no una medición de capacidad con carga.

Antes de volumen alto hay que medir contención, resolver una estrategia de comparación perceptual
mayor y calibrar con consentimiento (#33). Los alias bancarios conocidos cubren un catálogo inicial;
variantes desconocidas necesitan normalización adicional. No se valida capacidad simultánea de
negocios con estas pruebas. Un fallo de Storage debe reintentarse desde la entrada y atender DEAD;
un fallo de integridad no registra pago y requiere recuperación operativa.

Advisors local informa **9 advertencias de rendimiento**: 6 `auth_rls_initplan` y 3
`multiple_permissive_policies`, en políticas existentes que este diff no modifica. No hay errores
al nivel solicitado; no se presentan las advertencias como resueltas. Su optimización requiere
otra migración, con pruebas de roles y equivalencia de autorización, antes de escalar.

No se requiere cambiar de arquitectura ni elegir un proveedor nuevo: se implementa el camino B
de ADR-0008/0014 y se documenta la regla de cobro elegida por AHS. #31 permanece abierta hasta
conectar media, Storage y OCR reales; #33, #34, #11 y las evals reales conservan sus pendientes.

## Verificación

Pruebas rojas iniciales: los módulos Python aún no existían; pgTAP detectó columna y función
ausentes en la BD de 21 migraciones. Con la implementación y `pypdf 6.21.4`: **825 pruebas backend aprobadas,
2 evals reales omitidas por decisión de AHS, cobertura 96,42 %**; **333 pgTAP** aprobadas sobre
22 migraciones en la BD local aislada, más lint SQL sin errores. Los checks de calidad y CI se
registran con el commit final del PR. No se aplicó la migración en Supabase remoto.

Una corrida intermedia sufrió un timeout prolongado; se inspeccionaron sesiones locales sin
bloqueadores activos y se repitió completa: las 17 integraciones del flujo pasaron en 29,60 s;
la suite final pasó en 111,37 s. No se atribuye ese episodio a un fallo corregido ni se omite
como si la primera corrida hubiera sido verde.
