"""Persistencia de evidencia bajo RLS. Transacciones cortas; OCR/Storage se ejecutan fuera."""

import hashlib
import json
from dataclasses import replace
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

import asyncpg

from app.domain.ai import ReceiptExtraction
from app.domain.errors import BusinessRuleError, ErrorCode
from app.domain.jobs import VERIFY_EVIDENCE
from app.domain.outbound import OutboundRequest
from app.domain.payments import (
    PHASH_ALGORITHM,
    Evidence,
    PaymentRequest,
    PreparedReceipt,
    ReceiptFacts,
    ReviewPolicy,
    classify_receipt,
    safe_extraction,
)
from app.infrastructure.media.receipt_image import phash_distance
from app.infrastructure.postgres.errors import translate_errors
from app.infrastructure.postgres.outbound import PostgresOutboundRepository

if TYPE_CHECKING:
    from app.infrastructure.postgres.unit_of_work import Session

_REQUEST = """
    SELECT o.*, private.payment_due(o.total_bs, o.deposit_required_bs, o.amount_paid_bs) AS due,
           now() AS checked_at, b.account_holder, b.account_last4, b.static_qr_storage_path
    FROM public.orders o LEFT JOIN public.bank_accounts b
      ON b.organization_id = o.organization_id AND b.is_default
    WHERE o.id = $1 AND o.customer_id = $2
"""
_LOAD = """
    SELECT e.*, o.conversation_id FROM public.payment_evidence e
    JOIN public.orders o ON (o.organization_id, o.id) = (e.organization_id, e.order_id)
    WHERE e.id = $1 AND e.source_message_id IS NOT NULL
"""


def _evidence(row: asyncpg.Record) -> Evidence:
    return Evidence(
        row["id"],
        row["order_id"],
        row["customer_id"],
        row["conversation_id"],
        row["source_message_id"],
        row["storage_path"],
        row["status"],
        row["phash"],
        row["content_sha256"],
    )


def _facts(row: asyncpg.Record) -> ReceiptFacts:
    return ReceiptFacts(
        row["due"],
        row["account_holder"] or "",
        row["account_last4"] or "",
        row["created_at"],
        row["checked_at"],
        row["valid_until"],
    )


def _fail(code: ErrorCode) -> BusinessRuleError:
    return BusinessRuleError(code, "Solicitud de evidencia no válida")


class PostgresPaymentRepository:
    def __init__(self, session: "Session") -> None:
        self._session = session

    async def request(self, order_id: UUID, customer_id: UUID) -> PaymentRequest:
        row = await self._session.connection().fetchrow(_REQUEST, order_id, customer_id)
        if row is None:
            raise _fail(ErrorCode.NOT_FOUND)
        path = row["static_qr_storage_path"]
        prefix = f"{row['organization_id']}/"
        if (
            not path
            or not path.startswith(prefix)
            or any(p in {"", ".", ".."} for p in path.split("/"))
            or "\\" in path
            or row["conversation_id"] is None
        ):
            raise _fail(ErrorCode.INVALID_STATE)
        if row["status"] not in {"QUOTED", "HELD", "AWAITING_PAYMENT", "PAYMENT_REVIEW", "CONFIRMED"}:
            raise _fail(ErrorCode.INVALID_STATE)
        if row["due"] <= 0 or (
            row["valid_until"] and row["valid_until"] < row["checked_at"] and row["status"] != "CONFIRMED"
        ):
            raise _fail(ErrorCode.INVALID_AMOUNT)
        return PaymentRequest(
            order_id, customer_id, row["conversation_id"], row["reference_code"], path, _facts(row)
        )

    async def register(self, order_id: UUID, source_message_id: int, image: PreparedReceipt) -> Evidence:
        conn = self._session.connection()
        source = await conn.fetchrow(
            "SELECT m.*, c.customer_id FROM public.messages m JOIN public.conversations c"
            " ON (c.organization_id, c.id) = (m.organization_id, m.conversation_id)"
            " WHERE m.id = $1 AND m.direction = 'IN' AND m.sender = 'CUSTOMER' AND m.msg_type = 'image'"
            " FOR UPDATE OF c, m",
            source_message_id,
        )
        if source is None:
            raise _fail(ErrorCode.NOT_FOUND)
        previous = await conn.fetchrow(
            _LOAD.replace("e.id = $1", "e.source_message_id = $1"), source_message_id
        )
        if previous:
            if (
                previous["sha256"] != image.sha256
                or previous["order_id"] != order_id
                or previous["content_sha256"] != hashlib.sha256(image.content).hexdigest()
            ):
                raise _fail(ErrorCode.EVIDENCE_IMMUTABLE)
            return _evidence(previous)
        if source["processed_at"] is not None:
            raise _fail(ErrorCode.INVALID_STATE)
        order = await conn.fetchrow(
            "SELECT * FROM public.orders WHERE id = $1 AND customer_id = $2 FOR UPDATE",
            order_id,
            source["customer_id"],
        )
        if order is None or order["conversation_id"] != source["conversation_id"]:
            raise _fail(ErrorCode.NOT_FOUND)
        await self.request(order_id, source["customer_id"])
        evidence_id = uuid4()
        path = f"{source['organization_id']}/evidence/{evidence_id}.jpg"
        insert = """
            INSERT INTO public.payment_evidence
                (id, organization_id, order_id, customer_id, source_message_id, channel,
                 storage_path, sha256, phash, checks, status, content_sha256)
            VALUES ($1, private.backend_org_id(), $2, $3, $4, 'QR_STATIC_RECEIPT',
                    $5, $6, $7, $8::jsonb, $9, $10)
        """
        values = (
            evidence_id,
            order_id,
            source["customer_id"],
            source_message_id,
            path,
            image.sha256,
            image.phash,
            json.dumps({"phash_algorithm": PHASH_ALGORITHM}),
        )
        status = "RECEIVED"
        try:
            async with conn.transaction():  # savepoint: registrar también el intento repetido
                await conn.execute(insert, *values, status, hashlib.sha256(image.content).hexdigest())
        except asyncpg.UniqueViolationError as exc:
            if exc.constraint_name != "uq_evidence_sha256":
                raise
            status = "REJECTED_DUPLICATE"
            await conn.execute(insert, *values, status, hashlib.sha256(image.content).hexdigest())
        if status == "RECEIVED":
            if order["status"] in {"QUOTED", "HELD"}:
                await conn.execute(
                    "UPDATE public.orders SET status = 'AWAITING_PAYMENT' WHERE id = $1", order_id
                )
            if order["status"] in {"QUOTED", "HELD", "AWAITING_PAYMENT"}:
                await conn.execute(
                    "UPDATE public.orders SET status = 'PAYMENT_REVIEW' WHERE id = $1", order_id
                )
            await conn.execute(
                "INSERT INTO private.jobs (organization_id, kind, conversation_key, payload)"
                " VALUES (private.backend_org_id(), $1, $2, $3::jsonb)",
                VERIFY_EVIDENCE,
                str(source["conversation_id"]),
                json.dumps({"evidence_id": str(evidence_id)}),
            )
        return Evidence(
            evidence_id,
            order_id,
            source["customer_id"],
            source["conversation_id"],
            source_message_id,
            path,
            status,
            image.phash,
            hashlib.sha256(image.content).hexdigest(),
        )

    async def load(self, evidence_id: UUID) -> Evidence | None:
        row = await self._session.connection().fetchrow(_LOAD, evidence_id)
        return _evidence(row) if row else None

    async def classify(
        self, evidence_id: UUID, extraction: ReceiptExtraction, policy: ReviewPolicy, model: str
    ) -> Evidence:
        conn = self._session.connection()
        row = await conn.fetchrow(_LOAD + " FOR UPDATE OF e, o", evidence_id)
        if row is None:
            raise _fail(ErrorCode.NOT_FOUND)
        if row["status"] not in {"RECEIVED", "OCR_DONE"}:
            return _evidence(row)
        # Serializa la comparación perceptual de un tenant; ninguna transacción larga con OCR.
        await conn.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(private.backend_org_id()::text, 31))"
        )
        history = await conn.fetch(
            "SELECT phash, checks ->> 'phash_algorithm' AS algorithm FROM public.payment_evidence"
            " WHERE organization_id = private.backend_org_id() AND phash IS NOT NULL AND id <> $1"
            " ORDER BY created_at DESC, id LIMIT 501",
            evidence_id,
        )
        distances = [
            phash_distance(row["phash"], h["phash"]) for h in history if h["algorithm"] == PHASH_ALGORITHM
        ]
        complete = len(history) <= 500 and all(h["algorithm"] == PHASH_ALGORITHM for h in history)
        facts = await conn.fetchrow(_REQUEST, row["order_id"], row["customer_id"])
        assert facts is not None  # noqa: S101 - FK y bloqueo mantienen la orden
        clean = safe_extraction(extraction)
        normalized = await conn.fetchrow(
            "SELECT private.canonical_bank($1), private.canonical_txn($2)", clean.bank_code, clean.txn_number
        )
        assert normalized is not None  # noqa: S101
        clean = replace(clean, bank_code=normalized[0], txn_number=normalized[1])
        result = classify_receipt(
            clean,
            _facts(facts),
            policy,
            phash_distance=min(distances, default=None),
            history_complete=complete,
        )
        checks = json.dumps(
            {**result.checks, "phash_algorithm": PHASH_ALGORITHM, "history_complete": complete}
        )
        if row["status"] == "RECEIVED":
            await conn.execute(
                "UPDATE public.payment_evidence SET status = 'OCR_DONE' WHERE id = $1", evidence_id
            )
        await conn.execute(
            "UPDATE public.payment_evidence SET amount_bs=$2, bank_code=$3, txn_number_normalized=$4,"
            " txn_at=$5, beneficiary_name=$6, beneficiary_account_last4=$7, ocr_confidence=$8,"
            " ocr_model=$9, checks=$10::jsonb, ocr_raw='{}'::jsonb WHERE id=$1",
            evidence_id,
            clean.amount_bs,
            clean.bank_code,
            clean.txn_number,
            clean.txn_at,
            clean.beneficiary_name,
            clean.beneficiary_account_last4,
            clean.confidence,
            model[:100],
            checks,
        )
        status = result.status
        try:
            async with conn.transaction():
                await conn.execute(
                    "UPDATE public.payment_evidence SET status=$2 WHERE id=$1", evidence_id, status
                )
        except asyncpg.UniqueViolationError as exc:
            if exc.constraint_name not in {"uq_evidence_bank_txn", "uq_evidence_canonical_txn"}:
                raise
            # La colisión global nunca devuelve IDs ni datos del otro negocio.
            status = "REJECTED_DUPLICATE"
            await conn.execute(
                "UPDATE public.payment_evidence SET status=$2,"
                " checks=checks || '{\"transaction_unique\":false}'"
                "::jsonb WHERE id=$1",
                evidence_id,
                status,
            )
        return replace(_evidence(row), status=status)

    async def acknowledge(self, evidence: Evidence, text: str, first_contact: bool) -> bool:
        conn = self._session.connection()
        # register bloqueó este mensaje/conversación. El reintento no genera otra respuesta.
        processed = await conn.fetchval(
            "SELECT processed_at FROM public.messages WHERE id=$1", evidence.source_message_id
        )
        if processed is not None:
            return False
        sent = False
        try:
            with translate_errors():
                async with conn.transaction():
                    key = f"receipt:{evidence.id}"
                    queued = await PostgresOutboundRepository(self._session).enqueue(
                        OutboundRequest.text(evidence.conversation_id, key, text)
                    )
                    if queued is not None:
                        await conn.execute(
                            "INSERT INTO public.messages (organization_id, conversation_id,"
                            " direction, sender, msg_type, body)"
                            " VALUES (private.backend_org_id(), $1, 'OUT', 'BOT', 'text', $2)",
                            evidence.conversation_id,
                            text,
                        )
                        if first_contact:
                            await conn.execute(
                                "UPDATE public.customers SET privacy_notice_at=coalesce("
                                "privacy_notice_at, now()) WHERE id=$1",
                                evidence.customer_id,
                            )
                        sent = True
        except BusinessRuleError as exc:
            if exc.code != ErrorCode.WINDOW_CLOSED:
                raise
        await conn.execute(
            "UPDATE public.messages SET processed_at=now() WHERE id=$1", evidence.source_message_id
        )
        return sent
