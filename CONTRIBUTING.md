# Cómo contribuir

## Flujo

1. Crea una rama desde `main`: `feat/…`, `fix/…`, `docs/…`, `chore/…`.
2. Commits con [Conventional Commits](https://www.conventionalcommits.org/es/) (`feat(pagos): …`).
3. Abre un PR con la plantilla. Verifica la CI del commit actual y registra la revisión final de AHS. Al ser la única colaboradora, no se exige una aprobación ajena (ADR-0021).
4. *Squash merge* a `main`.

El repositorio es privado y utiliza GitHub Free: `main` no tiene protección remota habilitada. PR, checks y revisión de AHS son la política obligatoria del proyecto; los hooks locales ayudan, pero no la imponen en GitHub. No habilitar auto-merge ni saltarse checks. Ver [ADR-0021](docs/adr/0021-gobernanza-colaboradora-unica-github-free.md).

## Convenciones

* **Base de datos:** las migraciones solo avanzan (nunca se edita una ya aplicada en un entorno compartido). Nombre: `AAAAMMDDHHMMSS_descripcion.sql`. Todo cambio de esquema trae su prueba pgTAP.
* **Python:** 3.12+, `ruff` (lint + formato), `mypy --strict`, `pytest`. Dinero siempre con `Decimal`.
* **TypeScript:** `strict`, ESLint, Prettier.
* **Decisiones:** si un cambio altera una decisión de arquitectura, agrega o actualiza un ADR en `docs/adr/` (plantilla `0000-plantilla.md`).
* **Datos de prueba:** siempre sintéticos. Nunca datos reales de clientes o pacientes.

## Qué se sube y qué no

| ✅ Se sube (repo privado) | ❌ Nunca se sube |
| :--- | :--- |
| Código, migraciones, pruebas, seeds **sintéticos** | `.env`, tokens de Meta, claves de Supabase, credenciales bancarias o del SIAT, contraseñas |
| Diseño, ADRs, SRS, investigación con **fuentes públicas** | Contratos firmados, acuerdo de socios, opiniones legales confidenciales, documentos de identidad |
| Plantillas de contratos **sin datos** de clientes | Datos reales de clientes o pacientes: conversaciones, comprobantes, teléfonos, NIT/CI |
| Configuración de CI, plantillas de issues, skills del proyecto | Exportaciones o *dumps* de bases de datos de staging o producción |
| `.env.example` con nombres de variables vacíos | Archivos grandes (> 500 KB), binarios generados, `node_modules`, `.venv` |

Los documentos confidenciales viven en el almacenamiento seguro del equipo (por ejemplo, una carpeta compartida con acceso restringido y un gestor de contraseñas para las credenciales). Si un secreto llega a subirse por error, **rótalo de inmediato**: borrarlo del historial no alcanza, porque ya puede haber sido copiado.

## Higiene de commits

* **Identidad:** configura `git config user.name` y `user.email`. Para no exponer tu correo personal, usa el correo *noreply* de GitHub (*Settings → Emails → Keep my email addresses private*).
* **Mensajes:** Conventional Commits en español, en imperativo y con un alcance (`feat(pagos): agrega regla de beneficiario`). Un commit = un cambio lógico; nada de "varios cambios".
* **PRs:** título con Conventional Commits y el issue (`perf(db): optimiza políticas RLS (#112)`). La descripción empieza con `Closes #n` (o `Refs #n` si queda trabajo) y sigue el formato de los PR #84/#86/#87: **Qué hace**, **Para revisar**, **Pruebas**, **Fuera de alcance**, más tipo y checklist. Adaptar el contenido al cambio y registrar solo resultados comprobados. El mensaje de merge conserva un título concreto y la referencia al issue.
* **Nunca** directo a `main`: rama + PR (el hook `no-commit-to-branch` lo impide localmente).
* **Hooks:** `pip install pre-commit && pre-commit install` activa la detección de secretos (gitleaks), claves privadas, archivos grandes y formato.
* **Asistentes de IA:** son herramientas, no autores. Los commits y PRs **no** llevan *trailers* `Co-authored-by:` ni pies del tipo "Generated with …": la única autora y titular es AHS (ver `LICENSE` y `AGENTS.md`). Lo que importa es que ella revisó y aprobó el PR.

## Definición de terminado

Ver `SYSTEM_DESIGN.md` §13.3.
