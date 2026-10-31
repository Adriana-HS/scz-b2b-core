# Revisión de autorización y rendimiento RLS (#112)

Base: `535d79e4308a796d3bc706a525b16c0a7841eb49` (`main`, #114 integrado).
Riesgo de revisión alto por autorización. El cambio afecta políticas de seis tablas:
cuentas bancarias, recursos, horarios, organizaciones, membresías y tipo de cambio.
No hay funciones, grants, FK, tablas ni dependencias nuevas en runtime. Las 24 migraciones
anteriores conservan sus bytes. La migración 25 es hacia adelante y solo cambia políticas.

## Diagnóstico y decisiones

| ID | Clasificación | Evidencia y tratamiento |
| :--- | :--- | :--- |
| RLS-01 | Rendimiento | Tres políticas administrativas FOR ALL agregaban una segunda rama SELECT, además de tenant_member_select. Como OWNER/ADMIN son un subconjunto de los miembros, no ampliaban las filas visibles. Separar INSERT/UPDATE/DELETE conserva la autorización y elimina una rama de membresía de cada lectura. pgTAP 23 prueba aislamiento y operaciones, no solo nombres de políticas. |
| RLS-02 | Falso positivo de diagnóstico | Los seis avisos auth_rls_initplan no probaban reevaluación por fila. El catálogo mostraba `(SELECT (auth.jwt() ->> 'aal'))`; EXPLAIN ANALYZE de UPDATE de organización confirmó dos InitPlan (USING y WITH CHECK), ambos con Actual Loops=1. El analizador textual de Splinter busca `select auth.jwt()` y no reconoce el paréntesis de esa expresión. Se normaliza a `(SELECT auth.jwt())->>'aal'`, sin afirmar que esta parte acelera la consulta. |
| BENCH-01 | Metodología | Corridas sucesivas con ROLLBACK podían acumular páginas de filas abortadas antes del autovacuum: una comparación pasó de 158 a 310 bloques en la lectura de cuentas. Se añadió VACUUM/ANALYZE local previo. Las primeras muestras no se usan para inferir una mejora de latencia. |
| BENCH-02 | Integración de pruebas | La CLI descubre también `.sql` de subdirectorios. Se reprodujo el fallo de pg_prove «No plan found» al incluir el benchmark como `.sql`; se cambió a `.psql`, como los helpers manuales. El descubrimiento completo conserva los 23 archivos pgTAP y sus 603 aserciones. |

Los roles, MFA y el autor del TC se conservan literalmente en los predicados. Se mantiene
el antecedente SEC-01 (migración 09): no hay interruptor de MFA. Cuentas exigen OWNER/ADMIN
con aal2; recursos/horarios permiten OWNER/ADMIN también con aal1 como antes. Solo OWNER
con aal2 gestiona otras membresías; no puede cambiar ni eliminar la propia. Cargar TC
requiere OWNER/ADMIN con aal2 y created_by propio. No se endurece ni relaja otra operación
como parte de una optimización. No hace falta ADR nuevo: implementa ADR-0002/0011.

## Medición local

PostgreSQL 17 oficial de Supabase, CLI 2.120.0, BD dedicada 55432. Dos tenants sintéticos,
5.000 filas por tabla/tenant, una muestra de calentamiento y siete observaciones con
EXPLAIN ANALYZE/BUFFERS. Comparación controlada en la misma BD: tres políticas anteriores
restauradas solo en una transacción de benchmark, luego políticas nuevas. Cada corrida
revierte sus datos; VACUUM/ANALYZE previo limpia muestras abortadas.

| Lectura de diagnóstico | Mediana anterior (ms) | Mediana nueva (ms) | Rango anterior / nuevo (ms) |
| :--- | ---: | ---: | :--- |
| Cuentas | 4,949 | 2,881 | 4,405–6,464 / 2,766–3,269 |
| Recursos | 4,232 | 2,780 | 4,129–5,232 / 2,623–2,962 |
| Horarios | 4,248 | 2,853 | 4,093–4,417 / 2,617–3,869 |

La evidencia estructural es más fuerte que el tiempo: dos ProjectSet de membresías pasan
a uno por lectura; cada uno se ejecuta una vez. En cuentas, el InitPlan MFA de la rama
SELECT administrativa desaparece (antes ni siquiera se ejecutaba en esa muestra).
Las escrituras siguen evaluando MFA con InitPlan. En las muestras controladas, bloques
de cuentas: 158 → 156; recursos: 147 → 145; horarios: 118 → 116.

Son lecturas COUNT que recorren el conjunto bajo RLS, no una bandeja paginada ni una carga
de usuarios concurrentes. Las 5.000 cuentas por negocio son un caso de estrés sintético,
no un tamaño típico de PyME. Tiempos pequeños y host compartido: no se extrapolan porcentajes,
negocios soportados, p99 remoto ni mejora de costo en producción. El benchmark reproducible
está en `supabase/tests/benchmarks/rls_policies.psql`; instrucciones en [TESTING.md](../TESTING.md).

Advisors all/warn: **9 advertencias antes** (6 de formato InitPlan y 3 de políticas múltiples)
→ **0 después**, ejecutado con fail-on warn. Lint public/private sin errores. Cero avisos
del analizador no equivalen a una certificación de seguridad ni capacidad.

## Autorización y pruebas adversariales

Antes de implementar, las 240 aserciones de comportamiento iniciales pasaban y fallaban
exactamente las tres que detectan lectura duplicada. Se agregaron tres casos de membresía
mixta: OWNER de A y STAFF de B, con lectura en ambos y administración solo en A. La matriz
ampliada también conserva el comportamiento anterior: al restaurar las tres políticas viejas
en una transacción, solo fallan las tres aserciones de duplicación. Después: 246/246 nuevas,
**603 pgTAP** en 23 archivos sobre 25 migraciones, incluidas las regresiones de dinero/FSM.
La matriz usa cuatro roles con dos niveles MFA, otro tenant y un usuario sin membresía.
Las sondas son INVOKER y revierten toda escritura/auditoría de prueba en subtransacciones.

Mutaciones temporales, cada una revertida, sin editar migraciones:

| Mutación | Resultado |
| :--- | :--- |
| Quitar MFA del INSERT de cuentas | 2 aserciones fallan (OWNER/ADMIN aal1). |
| Permitir cambiar el propio rol | 1 aserción falla (OWNER aal2). |
| Abrir SELECT de cuentas y su WITH CHECK de UPDATE | 5 aserciones fallan (otro tenant/sin membresía y reasignación). |
| Abrir solo WITH CHECK de UPDATE de cuentas | 1 aserción falla: puede leer B como STAFF, pero no debe trasladar allí una cuenta que administra en A. |

La última mutación inicialmente sobrevivía porque SELECT rechazaba también la fila nueva.
Eso reveló una carencia del escenario de prueba, no un fallo del producto: se añadió la
membresía mixta que permite leer ambos negocios y verifica separadamente el permiso de
escritura. Las cuatro mutaciones finales son detectadas; todas terminan en ROLLBACK.

## Quince controles de seguridad

| # | Evidencia |
| :--- | :--- |
| 1 | Sin consultas backend nuevas. tenant_backend, UoW y app_backend sin BYPASSRLS intactos; la lectura humana sigue ADR-0011. pgTAP 01/23 y suites de backend verifican ambos caminos. |
| 2 | No endpoints ni parámetros externos nuevos. Membresías provienen de private.user_org_ids y el tenant backend de SET LOCAL existente; matriz OTHER/NONE y contexto nulo. |
| 3 | Sin tablas ni FK nuevas; RLS nunca se desactiva. pgTAP 01/05/23 verifica aislamiento y catálogo. |
| 4 | Sin cálculos ni cambios monetarios: precios, TC, IVA, adelanto y totales siguen en SQL existente. pgTAP 02/04/21. |
| 5 | Sin herramientas ni permisos LLM nuevos. El backend sigue sin pagos humanos; pgTAP 08/21 y HTTP de revisión. |
| 6 | FSM/actores y triggers intactos; pgTAP 02/06/08/09/10 verifica sus regresiones. |
| 7 | Aprobar/rechazar y payments no cambian. Un comprobante sigue siendo evidencia; pgTAP 20/21/22. |
| 8 | Sin custodia ni cobros/integración nueva: ADR-0013/0014 se conserva. |
| 9 | No callback ni conector bancario, fuera del alcance de esta migración. |
| 10 | Webhook HMAC, límites e idempotencia intactos. Carga/caos de CI corresponde al commit del PR, no se sustituye con este benchmark. |
| 11 | Sin cambio de media/decoders: pruebas existentes siguen siendo requeridas. |
| 12 | Sin cambios de prompts, OCR ni esquema de herramientas; no se introduce texto externo en SQL. SQL dinámico del benchmark/sondas solo utiliza literales del repositorio local de pruebas. |
| 13 | Sin secretos ni datos reales. Cuentas, nombres e identidades son sintéticos; no se registra contenido en logs de runtime. Auditoría existente no cambia. |
| 14 | Storage/rutas/grants no cambian. El benchmark no sube ni descarga archivos de clientes. |
| 15 | Cero funciones nuevas de runtime/SECURITY DEFINER. Helpers de prueba son INVOKER y se revierten; pgTAP 01/05 y lint comprueban las DEFINER existentes. |

No se identificaron hallazgos altos/críticos sin tratamiento en este diff. Recomendación:
revisión final de AHS condicionada a CI del commit vigente; no es una aprobación de despliegue.
La migración toma locks de DDL sobre las tablas, sin barrer datos ni crear índices; una
transacción larga concurrente puede retrasarla. Revisar ventana y lock_timeout de operación
al aplicar en un entorno compartido (#11). No se aplicaron cambios en Supabase remoto.

Backend completo con BD obligatoria: **845 aprobadas, 2 evals reales omitidas por decisión
de AHS, cobertura 96,42 %**. Ruff/formato, mypy (144 archivos), cinco contratos de imports
y pip-audit sin vulnerabilidades conocidas. Checker del repo y sus tres regresiones se
ejecutan antes del commit; CI y revisión final corresponden al commit publicado del PR.

La plantilla de PR y CONTRIBUTING guardan el formato solicitado por AHS, para que el siguiente
trabajo conserve Qué hace / Para revisar / Pruebas / Fuera de alcance y el issue en el título.
Siguiente entrega prevista: base del dashboard con login/MFA (#38), después visor (#40).
Staging, conectores reales, calibración y evals reales mantienen sus tareas pendientes.

Fuentes primarias: [RLS y recomendaciones Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security),
[implementación del analizador Splinter](https://github.com/supabase/splinter/blob/main/splinter.sql),
[semántica de políticas PostgreSQL 17](https://www.postgresql.org/docs/17/sql-createpolicy.html).
