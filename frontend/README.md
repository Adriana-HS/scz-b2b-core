# Dashboard SCZ B2B Core

Base de RF-40 (#38): Next.js App Router, Tailwind, login Supabase Auth, TOTP obligatorio
para OWNER/ADMIN y rol actual por negocio. El visor de comprobantes corresponde a #40.
Decisión y límites: [ADR-0022](../docs/adr/0022-dashboard-ssr-sesion-y-mfa.md).

## Desarrollo

Node **24.15.0**, npm **11.12.1** y las 26 migraciones del repositorio. Desde `frontend/`:

```bash
npm ci --ignore-scripts
# Copiar .env.example a .env.local y completar la configuración localmente.
npm run dev
```

`APP_ORIGIN` es el origen exacto desde el que se abre el panel (HTTPS en despliegues;
HTTP solo en localhost/loopback). `SUPABASE_URL` y `SUPABASE_PUBLISHABLE_KEY` se leen
únicamente en el servidor. Usar la clave **publishable** del proyecto o la anon heredada.
Nunca service role, secret key, contraseña de BD ni secreto de firma. No pegar claves en
el chat. No añadir `NEXT_PUBLIC_`: esta entrega no usa un cliente Supabase en navegador.
El backend Python conserva su propia configuración y su rol `app_backend`.

En Supabase Auth deben estar habilitados enroll/verify TOTP. Usuarios y membresías se
provisionan administrativamente; no hay registro público, cambio de roles ni pantalla
de recuperación. Antes de usar cuentas reales, verificar recuperación MFA y el despliegue
en staging (#11/#44). Activar MFA no mueve dinero ni confirma comprobantes.

## Verificación

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
npm audit --audit-level=low
npm run build
npm exec --no -- playwright install --no-shell chromium
npm run test:e2e
```

E2E requiere Docker. El runner prepara y **reinicializa exclusivamente** el proyecto local
`scz-dashboard-38`, API `55441`, BD `55442`, aplicación `3100`, dentro de `../tmp/dashboard-auth`.
No utiliza `.env.local` ni un proyecto remoto para Auth/BD; sus variables locales explícitas
prevalecen sobre archivos de entorno. No guardar datos útiles en esa base descartable.
El Supabase original en `54322` y el proyecto cloud no se modifican. El runner detiene
su stack al terminar, salvo `SCZ_E2E_KEEP_STACK=1` para inspección local.

La clave privilegiada **efímera local** se usa solo para crear identidades Auth sintéticas
durante E2E. Los fixtures de negocio se insertan con psql en el contenedor local. El runtime
del panel siempre usa clave pública + JWT original del usuario y las políticas RLS.
No habilitar trazas, vídeos ni artifacts de contexto del navegador: pueden contener tokens
o el secreto de alta TOTP. Las capturas de QA guardan únicamente pantallas sintéticas en
`../tmp/`; no se publican automáticamente.

Logout revoca esta sesión; no cierra otras sesiones. La preferencia de negocio se valida
contra las membresías actuales. La RPC mínima de bootstrap permite configurar MFA sin
dar acceso a datos operativos. Todas las escrituras futuras deben volver a autorizar en
servidor y BD; ocultar un botón nunca será el control de permisos.
