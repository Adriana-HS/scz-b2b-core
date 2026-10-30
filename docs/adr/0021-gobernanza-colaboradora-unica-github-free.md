# ADR-0021: Revisión y trazabilidad con colaboradora única en GitHub Free

* **Estado:** Aceptado (AHS, 30-oct-2026)
* **Fecha:** 2026-10-30
* **Decisores:** AHS
* **Relacionado:** #104 · SYSTEM_DESIGN.md §13.2–13.3 · docs/GESTION_DEL_PROYECTO.md · EXT-13

## Contexto

AHS confirmó que es la única dueña y colaboradora del proyecto y que utiliza GitHub Free. El repositorio permanece privado. La API de GitHub devuelve `protected=false` para `main`; al consultar reglas responde que esta funcionalidad en repositorios privados requiere un plan compatible.

GitHub documenta que las ramas protegidas de repositorios privados requieren Pro, Team o Enterprise. Además, quien crea un PR no puede aprobar su propio PR. Exigir una aprobación de otra persona bloquearía este flujo de trabajo.

Fuentes consultadas el 30-oct-2026:
- [Disponibilidad de protección de ramas](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches).
- [Aprobación de PRs](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/approving-a-pull-request-with-required-reviews).

## Decisión

Mantener el repositorio privado en GitHub Free y el flujo issue → rama → pruebas → PR → revisión final de AHS → fusión. No exigir una aprobación ajena ni describir `main` como protegida por GitHub mientras ese control no esté habilitado y verificado.

Antes de fusionar: verificar los checks vigentes del commit del PR, revisar el diff, registrar la revisión de seguridad cuando corresponda y obtener la revisión final de AHS. La CI fallida o las pruebas omitidas no se presentan como aprobadas. La asistencia automatizada aporta evidencia y no sustituye la decisión de la responsable.

Los hooks locales (incluido `no-commit-to-branch`) ayudan a evitar errores; no son una barrera remota ni impiden todos los pushes. No se permite habilitar auto-merge ni saltarse checks como sustituto de la protección ausente.

## Alternativas

| Alternativa | Ventajas | Costos o límites |
| :--- | :--- | :--- |
| GitHub Free privado con PR, CI, hooks y revisión de AHS (elegida) | Respeta la privacidad, la titularidad única y el presupuesto | El servidor no impone la política; persiste el riesgo de push o fusión accidental |
| Contratar Pro o habilitar otro plan compatible | Puede imponer PRs y checks desde GitHub | No es la decisión ni el presupuesto actual; requiere habilitación expresa de AHS |
| Hacer público el repositorio para acceder a protección gratuita | Permite usar protección en Free | Expone el código; contradice la privacidad elegida |
| Exigir una aprobación externa | Agrega revisión independiente si existe una persona autorizada | No hay otra colaboradora; bloquea el flujo y no equivale a una revisión propia |

## Consecuencias

- El estado de GitHub y los documentos describen la misma garantía real.
- Los reportes de revisión distinguen funcionalidad implementada, integración y criterios pendientes.
- La responsable conserva la decisión final de integración. No se agregan cuentas de colaboradores ni atribuciones de autoría.
- Queda un riesgo residual de cambios fuera del flujo: los controles de organización no equivalen a protección remota. Si cambia el plan o el equipo, se revisa este ADR.

## Verificación

En cada PR: checks del commit actual, revisión del diff, pruebas exigidas y autorización final de AHS. Consultar periódicamente la protección de `main` y conservar evidencia de su estado; comprobar que el hook local está instalado cuando se use. La CI mantiene pruebas de consistencia, secretos, BD, backend y alertas; las pruebas de carga corren según los caminos configurados.
