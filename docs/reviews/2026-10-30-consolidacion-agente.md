# Revisión de la consolidación del agente — 30 de octubre de 2026

## Resultado y alcance

La consolidación conserva el monolito modular hexagonal y los controles de tenant, dinero y pagos. Las pruebas automatizadas locales pasan. La integración queda sujeta a la CI del commit publicado y a la revisión final de AHS; no habilita un piloto ni acredita calidad con un modelo real.

Comparación: `main` en `6c3d0a94b936962f8af7e0938f046de192671a4d`, funcionalidad de origen en `4a05ed3c1e664fff442726a6d060a34f2ac18cc3` y corrección de dependencias en `41dd7ab`. Se revisaron los cambios en 25 archivos Python de `backend/app`, los puntos de composición, el esquema nuevo y las pruebas asociadas. Es una revisión diferencial enfocada en seguridad, no una auditoría formal de todos los sistemas externos.

La rama de origen contenía funcionalidad que todavía no estaba en `main`, aunque algunos PRs intermedios figuraban como fusionados. Los PRs #84–88 y #90–92 se dirigían a ramas de funcionalidades. Esta consolidación tiene como destino `main`; no se considera integrado un issue por haber fusionado únicamente su rama intermedia.

Las 20 migraciones existentes en `main` conservan sus bytes. Solo se incorpora la migración 21 ya desarrollada, junto con sus pruebas. No se modificaron datos de staging, producción ni del proyecto local original.

## Hallazgos corregidos

| ID | Severidad / alcance | Evidencia y escenario | Corrección y verificación |
| :--- | :--- | :--- | :--- |
| DEP-01 | Alta, confianza TLS | `backend/uv.lock` fijaba `certifi 2026.7.22`; PYSEC-2026-4320 / GHSA-6q48-6c7w-9gw2 afecta raíces emSign. | `certifi 2026.10.19`, mínimo en `pyproject.toml`, hashes en lock, auditoría sin avisos. PR #105. |
| DEP-02 | Dependencia con avisos de distintas severidades | `filelock 4.2.0`: la auditoría reportó 17 avisos; la corrección del mantenedor ya estaba propuesta en #102. | `filelock 4.2.1`, sin ignorar avisos; backend y BD verificados. PR #105. |
| DEP-03 | Disponibilidad, herramienta de pruebas | Al integrar el PDF apareció `pypdf 6.21.1`, dependencia de desarrollo con CVE-2026-115572, CVE-2026-115585 y CVE-2026-115580. PDFs maliciosos podían consumir recursos del lector. El envío de PDF usa ReportLab. | `pypdf 6.21.2`, mínimo y lock actualizados; auditoría limpia y suite completa posterior al cambio. #104. |
| REP-01 | Baja, verificación documental | `scripts/ci/check_repo.py` escaneaba exports y caches ignorados de la raíz y emitía enlaces rotos ajenos a las fuentes. | Exclusión limitada a esas dos carpetas de la raíz. Tres pruebas: exclusión local, detección de un enlace roto real y comprobación de `docs/tmp`. Prueba roja previa y verde posterior. |
| GOV-01 | Media, control organizativo | `main` devuelve `protected=false`; la documentación anterior describía reglas remotas y una aprobación adicional que este repositorio privado en Free no tiene. | ADR-0021 y documentos alineados con PR, CI y revisión final de AHS. Persiste el riesgo de push o fusión accidental: la documentación no instala una barrera remota. |

Fuentes primarias: [aviso de certifi](https://github.com/certifi/python-certifi/security/advisories/GHSA-6q48-6c7w-9gw2), [filelock 4.2.1](https://github.com/tox-dev/filelock/releases/tag/4.2.1), [pypdf 6.21.2](https://github.com/py-pdf/pypdf/releases/tag/6.21.2) y [disponibilidad de protección de ramas](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches).

No se identificó un camino nuevo que permita al LLM confirmar pagos, cambiar precios o consultar otro tenant en las rutas inspeccionadas. Esto no equivale a demostrar ausencia de vulnerabilidades; los límites abiertos se detallan abajo.

## Evidencia de la revisión de seguridad

Respuestas a las 15 preguntas de `scz-revision-seguridad`. Las rutas son relativas a la raíz del repositorio.

| # | Control | Resultado y evidencia |
| :--- | :--- | :--- |
| 1 | UoW y rol de datos | `AgentToolbox.execute` usa `TenantContext(..., Actor.BOT)`; `SendQuoteDocument` usa `Actor.SYSTEM`. `infrastructure/postgres/unit_of_work.py` parametriza `set_config(..., true)` dentro de la transacción. No se introduce service role en consultas de negocio. |
| 2 | Contexto confiable | `TurnContext` se construye en el servidor. Los argumentos Pydantic de `domain/agent_tools.py` rechazan campos adicionales; el modelo no elige tenant ni cliente. `test_agent_tools_db.py` comprueba IDs y SKU de otro negocio. |
| 3 | Tablas / aislamiento | La única tabla nueva, `search_synonyms`, es referencia global de plataforma, de solo lectura para la aplicación según ADR-0020; no almacena datos de un negocio. `search_catalog` sigue filtrando por tenant y con seguridad del invocador. pgTAP `01_tenant_isolation` y `19_search_synonyms` pasan. No se crea una nueva tabla de negocio. |
| 4 | Cálculos monetarios | Las herramientas invocan las funciones SQL de cotización. `quote_document.py` y `reportlab_renderer.py` reciben importes calculados por la BD y los formatean. La estimación del costo del proveedor de IA no es el cálculo de precios, impuestos o pagos del negocio. `test_quote_pdf.py` y `test_quote_document_db.py` pasan. |
| 5 | Autoridad del LLM | Seis herramientas permitidas; IDs/cantidades validados. No hay herramienta de aprobación de pagos ni entrada de precio/estado. `guardrails.py` contrasta valores numéricos con salidas del turno. Este filtro tiene límites semánticos y no sustituye las autorizaciones SQL. |
| 6 | FSM y actores | Cotización y agenda pasan por RPCs existentes con actor BOT; el envío de PDF usa SYSTEM sin confirmar dinero. `02_pricing_fsm_payments`, `06_payment_mfa` y pruebas de agenda pasan. El token de horario codifica datos, no es una firma: el servidor y la BD vuelven a validar tenant, recurso y disponibilidad. |
| 7 | Evidencia / confirmación | El cambio no implementa aprobación desde comprobantes. El PDF se identifica como cotización y aclara que no es factura. Las protecciones previas de pagos con MFA siguen probadas. El pipeline completo de evidencias queda en #31, #33 y #34. |
| 8 | Custodia de fondos | No se añade cuenta receptora de la plataforma ni comisión sobre pagos. Continúan ADR-0013/0014 y QR del negocio + aprobación humana. |
| 9 | Callbacks bancarios | No se introduce integración bancaria. Autenticación y consulta de estado de callbacks bancarios no se declaran implementadas; están fuera del MVP. |
| 10 | Webhook | No se altera el límite de entrada ni la verificación HMAC del cuerpo crudo. `test_webhook_api.py` y la integración de idempotencia siguen pasando. El cambio de payload incorpora la respuesta interactiva a la misma entrada validada. |
| 11 | Archivos externos | El cambio genera un PDF desde valores tipados; no abre comprobantes externos. `CloudApiSender.upload_media` usa el endpoint de Meta y una prueba HTTP simulada. Validación de magic bytes, hash, recodificación y EXIF de comprobantes entrantes NO se acredita aquí: forma parte del pipeline pendiente de #31. |
| 12 | Inyección / herramientas | `extra="forbid"`, catálogo como datos y herramientas limitadas; errores del proveedor tienen códigos estables. Pruebas de guardrails y herramientas pasan. El texto no recibe autoridad sobre dinero o estados. Las expresiones regulares no cubren toda paráfrasis o instrucción maliciosa; falta medir el modelo real. |
| 13 | Logs / secretos | `GeminiChatModel` envía la clave por encabezado y devuelve errores sin incorporarla. Las pruebas comprueban esta propiedad. Solo se usaron fixtures sintéticos. Gitleaks debe estar verde en la CI del commit final; una auditoría de paquetes no demuestra ausencia de secretos. |
| 14 | Storage | Este envío usa `media_id` de Meta, sin URL firmada ni nueva ruta de Storage. No se amplía el acceso a Storage ni se acredita el pipeline entrante todavía pendiente. |
| 15 | Funciones SQL | La migración 21 fija `search_path = ''`; sus funciones de búsqueda conservan `SECURITY INVOKER`. No agrega funciones `SECURITY DEFINER`. Las funciones anteriores no cambian; pgTAP y `plpgsql_check` pasan. |

La entrega usa outbox con clave `quote-pdf:{order_id}`. Un reintento puede volver a subir bytes a Meta; la deduplicación del outbox impide duplicar la solicitud de envío. No se promete exactamente una carga de media ante fallos.

## Arquitectura, patrones y escalabilidad

Conviene conservar la arquitectura actual. Las fronteras dominio → puertos → adaptadores están verificadas por cinco contratos de import-linter. Separar microservicios ahora aumentaría despliegues, credenciales y coordinación de transacciones antes de tener evidencia de un cuello de botella que lo requiera.

Los patrones tienen una función concreta:

- **Puertos y adaptadores / inversión de dependencias:** cambian proveedor de chat, WhatsApp, persistencia y PDF sin importar SDKs desde el dominio.
- **Unit of Work y repositorios:** hacen que tenant, actor y transacción acompañen cada operación de negocio.
- **Strategy (`VerticalPolicy`):** incorpora reglas y lenguaje por rubro sin bifurcar los casos de uso.
- **Máquina de estados en BD:** limita transiciones y actores; el texto del modelo no concede permisos.
- **Outbox, cola con lease/reintentos/DLQ e idempotencia:** recuperan fallos sin repetir efectos de negocio.
- **Handlers de trabajos y composición explícita:** API y worker se ejecutan por separado; las evals reutilizan el orquestador del worker.

Alcance estático: `ProcessConversation` y `AgentToolbox` se construyen en `backend/app/worker.py` y `backend/agent_evals/runner.py`; `SendQuoteDocument`, `GeminiChatModel` y `ReportlabQuoteRenderer` se componen en el worker. Son puntos de construcción identificados, no un grafo exhaustivo de llamadas en ejecución. Por eso se probaron tanto el handler real como la ruta de evals y los contratos de adaptadores.

**Lo medido:** el PR #105 pasó la CI de carga y caos del webhook a 50 solicitudes por segundo, además de los checks funcionales. Esa medición valida la entrada y recuperación cubiertas por el escenario, no 50 conversaciones completas por segundo con IA ni la capacidad de 500 negocios. La consolidación debe pasar su propia corrida de CI.

**Lo que falta medir o reforzar antes de crecer:**

| Límite | Evidencia / consecuencia | Seguimiento |
| :--- | :--- | :--- |
| Cuota diaria de IA | `application/agent.py` compara el gasto registrado al inicio del turno. No reserva el costo de llamadas en curso: varios clientes simultáneos pueden superar el importe nominal. No es un tope monetario atómico. | Mantener #25 abierto. Probar concurrencia, medir el exceso máximo y decidir una reserva o un margen antes de ofrecer un límite estricto. |
| Grounding semántico | `tool_values` reúne números de las salidas sin asociarlos a un campo monetario. Un valor que coincide no prueba que el modelo lo haya descrito correctamente. | #25 y #28 abiertos: evals adversariales con modelo real, asociación valor/campo si la medición lo exige. |
| Tiempo total del turno | El presupuesto de 20 s se comprueba entre rondas; las herramientas también tienen sus propios tiempos. No demuestra por sí solo un plazo duro que cubra toda secuencia. | Medir latencia del turno completo y cancelación antes del piloto; no extrapolar el SLO del webhook al agente. |
| Conexiones al escalar réplicas | API y worker abren sus propios pools; el worker permite `worker_concurrency + 2`. Multiplicar procesos multiplica conexiones potenciales. | Dimensionar el total contra Postgres y probar saturación, espera y recuperación en #11/#45. |
| Equidad y mezcla de trabajos | PDF y conversaciones comparten recursos del worker; el thread pool evita bloquear el event loop pero no crea capacidad infinita. | Carga con varios tenants, cola acumulada y un tenant ruidoso; separar concurrencia por tipo solo si la medición lo justifica. |
| Modelo y servicios reales | Las pruebas usan modelos/proveedores simulados. No prueban calidad del modelo, credenciales reales, App Review ni entrega real al piloto. | Evals reales pendientes por decisión de AHS; staging #11, onboarding #12 y piloto #45 mantienen sus criterios propios. |

No se cambia el alcance de pagos ni se habilita el rubro clínico en producción con esta consolidación. La agenda implementada puede probarse con datos sintéticos sin adelantar la fase comercial.

## Verificación reproducida

Entorno aislado con Python 3.12, lock exacto y PostgreSQL 17 de Supabase, proyecto local exclusivo de verificación. Los datos son sintéticos y no se configuró una clave de IA.

| Comprobación | Resultado local |
| :--- | :--- |
| pgTAP, 21 migraciones aplicadas desde cero | 313 pruebas aprobadas, 19 archivos |
| `supabase db lint --level error --fail-on error` | Sin errores de funciones |
| Ruff / formato | Aprobados; 134 archivos con formato correcto |
| mypy estricto | 133 archivos, sin errores |
| import-linter | Cinco contratos aprobados |
| pytest con `SCZ_REQUIRE_DB=1` | 738 aprobadas, 2 omitidas de IA real; cobertura total 96,89 % |
| pip-audit después de actualizar pypdf | Sin vulnerabilidades conocidas reportadas |
| Regresiones de `check_repo` | Tres aprobadas |
| promtool, reglas y casos sintéticos | Sintaxis y pruebas aprobadas; 11 reglas |
| PDF | Snapshot determinista y lectura automatizada aprobados; página renderizada e inspeccionada visualmente, sin desbordes ni cifras cortadas |

Durante la verificación se detectó contaminación entre suites al ejecutar pgTAP después de pytest sobre la misma BD: pytest había dejado trabajos sintéticos y tres aserciones de conteo fallaron. Se identificó la causa y se recreó únicamente la BD exclusiva de verificación. Con el orden y aislamiento documentados en `docs/TESTING.md`, pgTAP y backend pasaron. La CI ya usa instancias separadas por job. No se modificaron expectativas para ocultar el fallo.

## Orden de trabajo siguiente

1. Revisar y fusionar la corrección de dependencias #105 y después la consolidación #104, con checks del commit vigente y decisión final de AHS. Conciliar los PRs intermedios solo después de verificar `main`.
2. Mantener #25 y #28 abiertos: automatización aprobada y calidad del modelo pendiente son estados diferentes.
3. Preparar staging #11 y onboarding #12 con secretos fuera del repositorio; medir agente completo, pools, recuperación y límites de costo antes de un piloto.
4. Completar la simulación segura de pagos (#31, #33, #34): evidencia sintética, rechazo de duplicados y cruces de tenant, aprobación humana MFA y conciliación mediante `payments`. Sin fondos reales ni integración bancaria.
5. Continuar dashboard y piloto conforme al roadmap y sus dependencias. No anunciar una fase completa porque algunas tareas posteriores ya tengan código.

La fuente viva del avance es GitHub Issues y Project 3. El JSON de bootstrap conserva el catálogo inicial y sus tareas de mantenimiento; no sustituye el estado ni el historial de GitHub.
