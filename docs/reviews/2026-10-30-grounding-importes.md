# Revisión de seguridad — origen de importes del agente (#107)

## Resultado y alcance

Base: `main` en `2002dcd6a4f5921f4ea6d086b28aac6eef6cea17`. Seguimiento de #25, RF-02, Q-ACC-6 y SYSTEM_DESIGN §7.4. Cambia un archivo de producción: `backend/app/domain/guardrails.py`; el resto son pruebas, un caso golden y documentación.

La guardia anterior reunía cualquier número del JSON de una herramienta. Si el catálogo devolvía precio 480 Bs y stock 12, una respuesta «Cuesta 12 Bs» pasaba. La corrección admite solamente los campos monetarios y TC en las posiciones de los contratos vigentes, y exige `price_status=OK` en el catálogo. Los atributos libres no son una fuente monetaria.

La revisión no habilita un piloto ni acredita calidad con un modelo real. #25 y #28 siguen abiertos.

## Hallazgos y corrección

| ID | Severidad | Escenario y evidencia | Corrección / prueba |
| :--- | :--- | :--- | :--- |
| GR-01 | Media | Un cliente induce al modelo a presentar stock, duración o atributos como precio. `tool_values` de la base recorría todos los valores, incluso atributos anidados. No modificaba el precio SQL, pero permitía una respuesta engañosa. | Campos y posiciones explícitos; pruebas adversariales en `test_guardrails.py`, turno con dobles y turno con `AgentToolbox`/Postgres/outbox reales. |
| GR-02 | Baja, defensa adicional | Un precio con estado desconocido/no válido o un número JSON no finito no debe aportar evidencia de importe. | Catálogo exige `OK`; JSON con NaN/Infinity se descarta. Se comprueban estado ausente, desconocido, FX_STALE y FX_MISSING. |
| GR-03 | Exactitud | La lectura previa de números JSON pasaba por `float` y podía perder dígitos. Los importes actuales de la BD suelen viajar como texto exacto; no se atribuye a esto un incidente real. | `parse_float=Decimal` y prueba con un decimal largo. No se recalculan precios ni impuestos. |

La regresión se reprodujo con 19 fallos nuevos en la primera corrida unitaria. Otra prueba roja confirmó el caso de precio sin estado. En la integración se cargó en memoria la función anterior, sin modificar archivos: el turno con BD real devolvió `replied` y falló la expectativa `ungrounded`. Con la función corregida, el mismo caso pasó y guardó únicamente la plantilla segura en historial y outbox.

## Las 15 preguntas de seguridad del proyecto

| # | Control | Evidencia / límite |
| :--- | :--- | :--- |
| 1 | UoW y rol | La producción añadida es una función pura, sin consultas. La integración utiliza `unit_of_work_factory` con `TenantContext(..., Actor.BOT)`; admin se usa solo para leer la evidencia de la prueba local. |
| 2 | Tenant confiable | No se añaden entradas, herramientas ni IDs externos. `AgentToolbox` sigue inyectando org/cliente desde el servidor. |
| 3 | RLS y FK | Sin tablas ni migraciones nuevas o editadas. Las 313 pruebas pgTAP pasaron sobre una BD local exclusiva. |
| 4 | Dinero | Se seleccionan y comparan valores ya devueltos por herramientas. No se calculan precios, IVA, TC, seña ni totales. |
| 5 | Autoridad del modelo | Se reduce el conjunto que puede respaldar un importe. El LLM no recibe una herramienta nueva ni permisos para escribir precios o pagos. La semántica completa sigue pendiente en #25/#28. |
| 6 | FSM y actores | Sin cambios de estados o actores. La prueba comprueba la salida segura del orquestador existente y su persistencia. |
| 7 | Comprobantes y confirmación | No se modifica el pipeline de evidencias ni la aprobación. Esta revisión no acredita todas las afirmaciones textuales de un modelo real sobre pagos. |
| 8 | Custodia | Sin cambios en receptores, comisiones o custodia de fondos; producción sin I/O. |
| 9 | Banco | No se añade integración bancaria ni callback. |
| 10 | Webhook | HMAC, tamaño e idempotencia no cambian; la suite completa debe verificar su conservación. |
| 11 | Archivos | Sin procesamiento nuevo de media. La entrada analizada es JSON de herramientas; el pipeline de comprobantes de #31 permanece pendiente. |
| 12 | Inyección | No se recorre metadata. Un atributo llamado `total_bs` bajo `attributes` no valida un importe; casos unitarios y `imp-34` cubren esta amenaza. El rechazo de argumentos extra sigue en Pydantic y no cambia. |
| 13 | Datos / secretos | Datos sintéticos y modelos guionados; sin claves ni llamadas a Meta/LLM. No se añaden logs de texto ni importes. El error de constante no finita se captura sin registrar el JSON. |
| 14 | Storage | No se añade acceso ni ruta de Storage. |
| 15 | SECURITY DEFINER | Sin SQL de producción nuevo o modificado; `plpgsql_check` sin errores sobre las migraciones actuales. |

## Arquitectura y escalabilidad

Se conserva el dominio puro y la API de `tool_values`. Hay un consumidor de producción: el orquestador en `application/agent.py`, compartido por el worker y el runner de evals. No se añade estado compartido por tenant, conexiones, consultas, llamadas externas ni locks. Las listas de campos son inmutables y cada invocación crea su propio conjunto de valores.

El JSON sigue leyéndose completo; después se inspeccionan campos concretos y los ítems, sin recorrer recursivamente metadata arbitraria. No se afirma una mejora de latencia medida ni capacidad adicional por número de negocios. Cinco contratos de import-linter aprobados.

No requiere ADR nuevo: implementa el origen de los importes ya exigido por RF-02/ADR-0007 y no elige proveedor, arquitectura ni modelo de datos.

## Límites que permanecen

- Se verifica origen numérico, no toda la asociación entre frase y campo: un importe real de IVA podría describirse incorrectamente como total.
- El detector de importes conserva su heurística anterior. Un dato técnico decimal puede recibir plantilla por considerarse importe; debe medirse con casos reales/sintéticos representativos antes del piloto.
- No se amplía aquí el control de porcentajes, importes escritos con palabras ni monedas/contexto completos.
- La cuota diaria sigue sin reserva atómica de llamadas simultáneas. Este cambio no convierte esa cuota en un tope estricto.
- Las evals con proveedor real siguen pendientes por decisión de AHS. Se añadió `imp-34` al dataset, pero añadir un caso no equivale a aprobarlo con un modelo real.
- El staging remoto continúa con 14 migraciones; esta tarea no lo modifica. La verificación usa una BD local aislada con las 21 migraciones.

## Verificación

Verificación focalizada: 158 pruebas unitarias/de evals aprobadas; regresión de BD roja con la función anterior y verde con la nueva. Suite completa: **782 pruebas aprobadas y 2 omitidas de IA real**, cobertura **96,88 %** (guardrails: 96 %). BD: **313 pgTAP** aprobadas y lint SQL sin errores. Ruff, formato, mypy sobre 133 archivos, cinco contratos de import-linter y auditoría de paquetes aprobados. No se añadieron dependencias.

La evidencia de CI se consulta en los checks del commit vigente del PR. La fusión requiere la revisión final de AHS conforme a CONTRIBUTING.md y ADR-0021.
