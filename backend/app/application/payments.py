"""QR propio y evidencia: sin Meta, llamadas bancarias ni autorización automática de dinero."""

import asyncio
import hashlib
from collections.abc import Mapping
from datetime import UTC, datetime
from uuid import UUID

from app.domain.errors import PermanentJobError
from app.domain.jobs import Job
from app.domain.payments import (
    RECEIPT_ACK,
    Evidence,
    PaymentRequest,
    PreparedReceipt,
    ReceiptImagePort,
    ReceiptStorage,
    ReviewPolicy,
)
from app.domain.ports import UnitOfWorkFactory, VerticalPolicy, VisionExtractor
from app.domain.tenancy import Actor, TenantContext


class StaticQrProvider:
    def __init__(self, unit_of_work: UnitOfWorkFactory, context: TenantContext) -> None:
        self._uow = unit_of_work
        self._context = context

    async def request(self, order_id: UUID, customer_id: UUID) -> PaymentRequest:
        async with self._uow(self._context) as uow:
            return await uow.payments.request(order_id, customer_id)


class SubmitReceipt:
    """Entrada de aplicación para un mensaje ya autenticado y asociado a una orden por el servidor.

    Se reserva el intento y su job antes de Storage; un fallo de Storage requiere reintentar esta
    entrada con el mismo mensaje. El job espera/reintenta hasta que el archivo esté disponible.
    No se expone como herramienta del LLM ni como endpoint sin autenticación.
    """

    def __init__(
        self,
        *,
        unit_of_work: UnitOfWorkFactory,
        images: ReceiptImagePort,
        storage: ReceiptStorage,
        policies: Mapping[str, VerticalPolicy],
    ) -> None:
        self._uow, self._images, self._storage, self._policies = unit_of_work, images, storage, policies
        self._slots = asyncio.Semaphore(2)  # límite por instancia/proceso, además de bytes/píxeles

    async def __call__(
        self, context: TenantContext, order_id: UUID, source_message_id: int, content: bytes, mime_type: str
    ) -> Evidence:
        await self._slots.acquire()
        preparation = asyncio.create_task(asyncio.to_thread(self._images.prepare, content, mime_type))
        preparation.add_done_callback(self._release_decoder)
        image = await asyncio.shield(preparation)
        async with self._uow(context) as uow:
            evidence = await uow.payments.register(order_id, source_message_id, image)
            state = await uow.conversations.load_turn(evidence.conversation_id, 1)
            if (
                state
                and state.mode == "BOT"
                and (state.bot_paused_until is None or state.bot_paused_until <= datetime.now(UTC))
            ):
                policy = self._policies.get(state.vertical)
                if policy is None:
                    raise PermanentJobError("rubro sin política para el aviso de privacidad")
                first = state.privacy_notice_at is None
                notice = policy.ai_notice(state.business_name, state.ai_notice) + "\n\n" if first else ""
                await uow.payments.acknowledge(evidence, notice + RECEIPT_ACK, first)
            else:
                await uow.conversations.mark_processed(evidence.conversation_id, [source_message_id])
        # Nunca se guarda el original ni sus EXIF; la ruta procede únicamente de la BD/contexto.
        await self._storage.put(evidence.storage_path, image.content)
        return evidence

    def _release_decoder(self, task: asyncio.Task[PreparedReceipt]) -> None:
        # La cancelación del solicitante no detiene un thread: retener el cupo hasta que termine.
        self._slots.release()
        if not task.cancelled():
            task.exception()  # recuperar también errores si el solicitante ya fue cancelado


class VerifyEvidence:
    def __init__(
        self,
        *,
        unit_of_work: UnitOfWorkFactory,
        storage: ReceiptStorage,
        vision: VisionExtractor,
        model: str,
        policy: ReviewPolicy | None = None,
        timeout_s: float = 15,
    ) -> None:
        if not model or len(model) > 100 or not 0 < timeout_s <= 60:
            raise ValueError("configuración de extracción inválida")
        self._uow, self._storage, self._vision = unit_of_work, storage, vision
        self._model, self._policy, self._timeout = model, policy or ReviewPolicy(), timeout_s

    async def __call__(self, job: Job) -> None:
        raw = job.payload.get("evidence_id")
        if job.organization_id is None or not isinstance(raw, str) or set(job.payload) != {"evidence_id"}:
            raise PermanentJobError("VERIFY_EVIDENCE sin referencias válidas")
        try:
            evidence_id = UUID(raw)
        except ValueError:
            raise PermanentJobError("evidence_id inválido") from None
        context = TenantContext(job.organization_id, Actor.SYSTEM)
        async with self._uow(context) as uow:
            evidence = await uow.payments.load(evidence_id)
        if evidence is None:
            raise PermanentJobError("evidencia no disponible para este negocio")
        if evidence.status not in {"RECEIVED", "OCR_DONE"}:
            return
        async with asyncio.timeout(self._timeout):
            image = await self._storage.get(evidence.storage_path)
            if len(image) > 5_000_000 or hashlib.sha256(image).hexdigest() != evidence.content_sha256:
                raise PermanentJobError("integridad de archivo no válida; requiere revisión operativa")
            extraction = await self._vision.extract_receipt(image, timeout_s=self._timeout)
        async with self._uow(context) as uow:
            await uow.payments.classify(evidence.id, extraction, self._policy, self._model)
