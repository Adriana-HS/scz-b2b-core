# ADR-0023: Limitar los intentos de acceso al panel en el borde del despliegue, sin claves secretas

* **Estado:** Aceptado
* **Fecha:** 2026-11-04
* **Decisores:** AHS
* **Relacionado:** ADR-0022 (lo extiende), RF-40, issue #11 (despliegue), #44 (operación y observabilidad de Auth), #124, hallazgo D-05 de [la revisión del panel](../reviews/2026-10-31-dashboard-mfa.md)

## Contexto

Supabase Auth limita los intentos **por dirección IP** ([límites oficiales](https://supabase.com/docs/guides/auth/rate-limits), consultados el 3-nov-2026):

| Operación | Límite por IP | ¿Configurable? |
| :--- | :--- | :---: |
| Inicio de sesión con contraseña y renovación de sesión (`/token`, cupo compartido) | 150 cada 5 min, ráfagas de hasta 30 | Sí |
| Desafío y verificación MFA | 15 por minuto, ráfagas de hasta 30 | No |

Con la frontera SSR del ADR-0022, el navegador nunca habla con Auth: lo hace el servidor del panel. Para Supabase, **todos los usuarios de todos los negocios llegan desde una sola IP**. Esto tiene dos consecuencias:

1. Quien envíe inicios de sesión falsos agota el cupo compartido y nadie puede entrar durante minutos. Como la renovación usa el mismo cupo, también caen las sesiones abiertas cuando les toca renovarse.
2. El límite no distingue al atacante de los usuarios legítimos.

Llegar a MFA exige primero una contraseña válida (sesión `aal1`), así que la exposición principal es el cupo de contraseña y renovación.

Supabase permite reenviar la IP real con `Sb-Forwarded-For`, pero solo con una **clave secreta** (`sb_secret_…`). Las claves publicables y las antiguas `anon` y `service_role` no sirven para esto. Una clave secreta omite RLS y abre los datos de todos los negocios.

## Decisión

El panel **no recibe claves secretas ni reenvía la IP**. Antes de publicarlo en internet, la plataforma de despliegue debe limitar los intentos **en el borde**, por IP real del visitante y antes de que la petición llegue a Next.js. Supabase Auth queda como segunda barrera, dimensionada para el tráfico legítimo total.

Requisitos que bloquean la publicación del panel (#11):

1. **En el borde:** como máximo 5 POST por minuto por IP a `/login` y 5 a `/mfa`. Al exceder, responde 429 y bloquea esa IP 10 minutos. Además, como máximo 60 POST por minuto por IP al resto del panel. Son valores iniciales, que se ajustan con medición.
2. **En Supabase:** el límite de contraseña y renovación se fija según el tráfico legítimo medido en staging. El de MFA (15 por minuto, no configurable) se acepta, porque exige una contraseña válida.
3. **Medición:** el panel registra `{"event":"auth.login"|"auth.mfa","outcome":"rate_limited"}` cada vez que Auth responde 429. Cualquier `rate_limited` indica que se agotó el cupo compartido y debe alertar.

## Alternativas consideradas

| Alternativa | A favor | En contra |
| :--- | :--- | :--- |
| **(a) Límite por IP en el borde (elegida)** | Sin llaves privilegiadas en el panel; bloquea solo al que abusa; no requiere código propio de límites | Depende de que la plataforma de #11 lo ofrezca; un ataque desde muchas IP aún puede agotar el cupo compartido |
| (b) Reenviar la IP real con `Sb-Forwarded-For` | Supabase cuenta por persona; no depende de la plataforma | Exige `sb_secret` en el servidor del panel: si se vulnera, se pierden los datos de todos los negocios. Contradice el ADR-0022 |
| (c) Ambas | La defensa más completa | Carga con el riesgo de (b) |
| (d) Limitador propio en el panel (Postgres o Redis por IP y cuenta) | Independiente de la plataforma | Necesita igual la IP confiable que da la plataforma; guarda estado compartido; escribir intentos anónimos en la BD abre otra vía de abuso; bloquear cuentas permite dejar fuera a una víctima |
| (e) No hacer nada | Sin trabajo | Cualquiera puede dejar sin acceso a todos los negocios |

## Consecuencias

* (+) Se conserva la garantía central del ADR-0022: el panel solo tiene la clave publicable y el JWT del usuario.
* (+) Un atacante desde una IP queda bloqueado por separado; los demás usuarios siguen entrando.
* (+) Los 429 de Auth dejan de confundirse con contraseñas o códigos incorrectos y se pueden contar.
* (−) **Riesgo residual:** un ataque desde muchas IP puede agotar el cupo compartido. Con 5 por minuto por IP bastan pocas direcciones para superar el promedio de 30 por minuto de Supabase. Se mitiga con la protección contra bots de la plataforma si la ofrece, la alerta de `rate_limited` y subir el límite de Supabase. Si se observa en la práctica, se revisa este ADR.
* (−) Elegir la plataforma en #11 pasa a exigir límites por IP configurables en el borde. Puede afectar el costo; se presentará con opciones antes de decidir.
* (−) **Escalabilidad:** cada usuario activo renueva su sesión contra el mismo cupo, aproximadamente una vez por hora con la vigencia por defecto del JWT. Con 2 negocios piloto es despreciable. Hay que medir en staging y subir el límite de Supabase antes de que el tráfico legítimo se acerque a 150 cada 5 minutos.

## Verificación

* **Automatizada (ya en el repositorio):** las pruebas unitarias de `frontend/tests/actions.test.ts` exigen el resultado `rate_limited` ante un 429 de Auth, en el login y en MFA, y que MFA no culpe al código.
* **Antes de publicar (#11):** en staging, una sola IP envía 6 POST en un minuto a `/login` y a `/mfa`. El sexto debe recibir 429 del borde y los registros de Auth no deben mostrar ese intento. La evidencia se adjunta al PR del despliegue.
* **Operación (#44):** una alerta sobre cualquier evento `rate_limited` del panel, con su prueba de disparo.
