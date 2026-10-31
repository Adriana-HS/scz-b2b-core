Closes #<!-- número del issue; usa Refs si conserva criterios pendientes -->

## Qué hace

<!-- Comportamiento concreto, requisitos RF-xx y ADR/diseño relacionado. -->

## Para revisar

<!-- Decisiones, cambios sensibles y evidencia que AHS debe inspeccionar. -->

## Pruebas

<!-- Comandos/resultados reales. Distingue pruebas locales, CI y validaciones omitidas. -->

## Fuera de alcance

<!-- Pendientes con sus issues y límites relevantes de seguridad o escalabilidad. -->

## Tipo
- [ ] feat  - [ ] fix  - [ ] perf  - [ ] docs  - [ ] refactor  - [ ] chore  - [ ] migración de BD

## Checklist
- [ ] Pruebas agregadas o actualizadas (pgTAP si cambia el esquema)
- [ ] Toda tabla nueva tiene `organization_id`, RLS, políticas y prueba de aislamiento
- [ ] Sin secretos ni datos reales de clientes
- [ ] Si toca dinero, autenticación o datos personales: revisión de seguridad solicitada
- [ ] ADR nuevo o actualizado si cambia una decisión de arquitectura
- [ ] Documentación y CHANGELOG actualizados
- [ ] CI del commit actual aprobada
- [ ] Revisión final de AHS
