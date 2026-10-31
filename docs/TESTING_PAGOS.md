# Comprobantes simulados y cobro por negocio (#31)

## Regla de negocio confirmada por AHS el 30-oct-2026

Cada negocio puede pedir el pago completo o un adelanto. Se utiliza `organizations.deposit_percent`:
100 pide el total; entre 0 y 100 pide un adelanto. Los ajustes por ítem ya existentes siguen aplicándose.
Las órdenes conservan sus importes congelados; cambiar la configuración no revaloriza una cotización.

`private.payment_due(total, deposit, paid)` calcula en SQL el adelanto pendiente. Si ya está cubierto,
devuelve el saldo total pendiente, con mínimo cero. Ejemplo: total 100, adelanto 30 y pagado 10 devuelve
20; con pagado 30 devuelve 70. Un porcentaje cero conserva su significado anterior en la FSM
(sin adelanto obligatorio para confirmar con autorización humana); si se solicita un QR, se muestra
el saldo completo. No se modifica la aprobación humana ni se confirma por presentar una captura.

`StaticQrProvider` devuelve la ruta privada del QR **del negocio**, referencia e importe de la BD.
Un QR estático no incorpora automáticamente monto ni referencia: estos acompañarán la imagen cuando
se conecte su envío. El proveedor no genera un QR bancario ni cambia el destinatario del dinero.

## Flujo que se puede probar sin claves

1. Un componente confiable del servidor entrega a `SubmitReceipt` contexto, orden y mensaje de imagen
   ya persistido. La BD comprueba el vínculo mensaje/conversación/cliente/orden del mismo tenant.
2. Se valida JPEG/PNG por firma y decodificación: máximo 5 MB y 4 millones de píxeles, sin animación.
   Se calcula SHA-256 del original y pHash DCT de 64 bits (`dct32-8-v1`), se aplica orientación EXIF
   y se guarda una nueva imagen JPEG sin metadatos. Otro SHA-256 protege la integridad del archivo limpio.
3. Se registra `RECEIVED`, el job `VERIFY_EVIDENCE` y el acuse en el outbox. Mensaje original único
   por tenant, rutas `<org>/evidence/<id>.jpg`, datos auditados y reintentos idempotentes. El acuse dice
   «recibimos su comprobante; está en verificación», incluye el aviso de IA si corresponde y respeta
   modo humano, pausa y ventana de 24 h. El mensaje queda atendido para evitar otra respuesta del agente.
4. Storage y OCR se ejecutan fuera de transacciones SQL. Storage debe implementar escritura idempotente.
   Si falla la escritura después de reservar el intento, el componente de entrada debe reintentar
   **el mismo mensaje**. El job reintenta el archivo ausente; si agota reintentos, corresponde atender
   la alerta DEAD y recuperar el archivo, sin registrar pagos ni aprobar automáticamente.
5. El worker verifica la integridad, extrae campos sin herramientas de chat y pasa por la cadena de
   monto, beneficiario y últimos cuatro dígitos, fecha, transacción, pHash y confianza. El texto/raw
   libre del OCR y la glosa no se persisten ni se envían al agente. Una coincidencia perceptual marca
   revisión; no acusa fraude. SHA exacto y transacción global reutilizada registran intento duplicado.
6. `AUTO_CHECK_PASSED` solo prioriza; `NEEDS_REVIEW` pide atención adicional. **Ninguno crea `payments`**.
   Aprobar sigue exigiendo OWNER/ADMIN con MFA mediante la RPC existente (ADR-0008, #34).

La comparación perceptual consulta hasta 501 filas del mismo tenant mediante un índice por fecha.
Solo considera comparable el algoritmo versionado; si se exceden 500 antecedentes o hay un algoritmo
desconocido, falla hacia revisión humana. La clasificación usa un bloqueo corto por tenant y la BD
garantiza unicidad bancaria global aun con concurrencia. No hay búsqueda perceptual entre negocios.

## Ejecución

En una **BD local de pruebas**, aplicar las migraciones y correr pgTAP antes de pytest (ver
[TESTING.md](TESTING.md)). Nunca resetear staging ni producción.

```powershell
cd backend
$env:SCZ_REQUIRE_DB = '1'
# SCZ_TEST_DATABASE_ADMIN_URL: únicamente la conexión del Postgres LOCAL de pruebas.
uv run pytest tests/unit/test_payment_rules.py tests/unit/test_receipt_image.py tests/integration/test_payments_db.py
```

Las pruebas crean imágenes y cuentas sintéticas en memoria, Storage doble y OCR guionado; usan
PostgreSQL real con `app_backend`, RLS, FSM, auditoría y outbox. No requieren una clave ni hacen
llamadas a Meta, bancos, Storage remoto o modelos de IA. Los umbrales explícitos de las pruebas
**no están calibrados para operación**. `ReviewPolicy()` sin calibración siempre pide revisión.

## Pendiente antes de un piloto

- #31 permanece abierta: conectar descarga/identificación del mensaje a una orden inequívoca por
  el servidor, Storage privado y un adaptador OCR real, con costos, cuotas y reintentos controlados.
  Hoy no hay endpoint público, herramienta LLM de cobro ni enrutamiento automático del webhook
  a este flujo. No habilitar solo el handler sin integrar primero la entrada de imágenes.
- `build_handlers` acepta los puertos `receipt_storage`, `receipt_vision`, `receipt_model` y una
  política opcional; sin estos no reclama `VERIFY_EVIDENCE`. El arranque habitual no inyecta dobles.
- #33: medir OCR y calibrar confianza/pHash con dataset autorizado. Una imagen totalmente fabricada
  puede superar reglas; la verificación humana contra la cuenta del negocio sigue siendo obligatoria.
- #34: completar API de revisión humana y pruebas de identidad/MFA; después, dashboard de revisión.
- #11: revisar y aplicar migraciones pendientes en staging con su flujo propio. Esta tarea solo
  modifica la BD local aislada; no toca el proyecto remoto ni configura secretos.
- Antes de escalar: medir contención por tenant, ampliar la estrategia de comparación perceptual y
  atender los avisos de rendimiento RLS existentes. No se certifica capacidad de negocios concurrentes.

La migración nueva agrega un índice de unicidad canónica global. Si existen colisiones históricas
entre alias/ceros, la migración aborta: operación debe revisarlas antes de volver a aplicarla.
No se borran, fusionan ni reescriben evidencias automáticamente.
