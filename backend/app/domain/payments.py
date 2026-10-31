"""Evidencia de pagos: reglas deterministas, nunca autorización de fondos (ADR-0008)."""

import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Protocol
from uuid import UUID

from app.domain.ai import ReceiptExtraction

PHASH_ALGORITHM = "dct32-8-v1"
RECEIPT_ACK = "Recibimos su comprobante; está en verificación por el negocio."


@dataclass(frozen=True, slots=True)
class ReceiptFacts:
    amount_due_bs: Decimal  # calculado exclusivamente en SQL
    account_holder: str
    account_last4: str
    order_created_at: datetime
    checked_at: datetime
    valid_until: datetime | None = None


@dataclass(frozen=True, slots=True)
class PaymentRequest:
    order_id: UUID
    customer_id: UUID
    conversation_id: UUID
    reference_code: str
    qr_storage_path: str
    facts: ReceiptFacts


@dataclass(frozen=True, slots=True)
class PreparedReceipt:
    content: bytes
    sha256: str
    phash: int  # bigint con signo; Hamming usa los 64 bits


@dataclass(frozen=True, slots=True)
class Evidence:
    id: UUID
    order_id: UUID
    customer_id: UUID
    conversation_id: UUID
    source_message_id: int
    storage_path: str
    status: str
    phash: int
    content_sha256: str


@dataclass(frozen=True, slots=True)
class ReviewPolicy:
    # Sin calibración (#33), el valor ausente falla hacia revisión humana.
    min_confidence: Decimal | None = None
    max_phash_distance: int | None = None

    def __post_init__(self) -> None:
        if self.min_confidence is not None and (
            not self.min_confidence.is_finite() or not 0 <= self.min_confidence <= 1
        ):
            raise ValueError("umbral de confianza inválido")
        if self.max_phash_distance is not None and not 0 <= self.max_phash_distance <= 64:
            raise ValueError("umbral pHash inválido")


@dataclass(frozen=True, slots=True)
class Classification:
    status: str
    checks: dict[str, bool]


class PaymentPort(Protocol):
    async def request(self, order_id: UUID, customer_id: UUID) -> PaymentRequest: ...


class ReceiptImagePort(Protocol):
    def prepare(self, content: bytes, mime_type: str) -> PreparedReceipt: ...


class ReceiptStorage(Protocol):
    """Bucket privado. put es idempotente para la ruta construida por el servidor."""

    async def put(self, path: str, content: bytes) -> None: ...

    async def get(self, path: str) -> bytes: ...


class PaymentRepository(Protocol):
    async def request(self, order_id: UUID, customer_id: UUID) -> PaymentRequest: ...

    async def register(self, order_id: UUID, source_message_id: int, image: PreparedReceipt) -> Evidence: ...

    async def load(self, evidence_id: UUID) -> Evidence | None: ...

    async def classify(
        self, evidence_id: UUID, extraction: ReceiptExtraction, policy: ReviewPolicy, model: str
    ) -> Evidence: ...

    async def acknowledge(self, evidence: Evidence, text: str, first_contact: bool) -> bool: ...


def normalized_name(value: str | None) -> str:
    return " ".join(
        "".join(c for c in unicodedata.normalize("NFKD", value or "") if not unicodedata.combining(c))
        .upper()
        .split()
    )


def safe_extraction(value: ReceiptExtraction) -> ReceiptExtraction:
    """Reduce datos no confiables a campos tipados y acotados. Nunca guarda el prompt/raw/glosa."""
    amount = value.amount_bs
    exponent = amount.as_tuple().exponent if amount is not None else 0
    if amount is not None and (
        not amount.is_finite()
        or not 0 < amount <= Decimal("9999999999.99")
        or (isinstance(exponent, int) and exponent < -2)
    ):
        amount = None
    confidence = value.confidence
    if confidence is not None and (not confidence.is_finite() or not 0 <= confidence <= 1):
        confidence = None
    timestamp = value.txn_at
    if timestamp is not None and (timestamp.tzinfo is None or timestamp.utcoffset() is None):
        timestamp = None

    def text(item: str | None, limit: int) -> str | None:
        return item.strip() if item and len(item) <= limit and not any(ord(c) < 32 for c in item) else None

    last4 = text(value.beneficiary_account_last4, 4)
    return ReceiptExtraction(
        amount_bs=amount,
        bank_code=text(value.bank_code, 64),
        txn_number=text(value.txn_number, 100),
        txn_at=timestamp,
        beneficiary_name=text(value.beneficiary_name, 160),
        beneficiary_account_last4=last4 if last4 and re.fullmatch(r"[0-9]{4}", last4) else None,
        confidence=confidence,
    )


@dataclass(frozen=True, slots=True)
class _Rule:
    """Cadena: cada eslabón añade su resultado y delega al siguiente, sin cortocircuito."""

    name: str
    check: Callable[[], bool]
    next_rule: "_Rule | None" = None

    def run(self) -> dict[str, bool]:
        return {self.name: self.check(), **(self.next_rule.run() if self.next_rule else {})}


def classify_receipt(
    extraction: ReceiptExtraction,
    facts: ReceiptFacts,
    policy: ReviewPolicy,
    *,
    phash_distance: int | None,
    history_complete: bool = True,
) -> Classification:
    e = safe_extraction(extraction)
    rules: tuple[tuple[str, Callable[[], bool]], ...] = (
        (
            "amount",
            lambda: (
                e.amount_bs is not None and e.amount_bs == facts.amount_due_bs and facts.amount_due_bs > 0
            ),
        ),
        (
            "beneficiary",
            lambda: (
                bool(e.beneficiary_name)
                and normalized_name(e.beneficiary_name) == normalized_name(facts.account_holder)
                and e.beneficiary_account_last4 == facts.account_last4
            ),
        ),
        (
            "date",
            lambda: (
                e.txn_at is not None
                and facts.order_created_at <= e.txn_at <= facts.checked_at
                and (facts.valid_until is None or e.txn_at <= facts.valid_until)
            ),
        ),
        ("transaction", lambda: bool(e.bank_code and e.txn_number)),
        (
            "phash",
            lambda: (
                history_complete
                and policy.max_phash_distance is not None
                and (phash_distance is None or phash_distance > policy.max_phash_distance)
            ),
        ),
        (
            "confidence",
            lambda: (
                policy.min_confidence is not None
                and e.confidence is not None
                and e.confidence >= policy.min_confidence
            ),
        ),
    )
    chain: _Rule | None = None
    for name, check in reversed(rules):
        chain = _Rule(name, check, chain)
    assert chain is not None  # noqa: S101 - la cadena declarada tiene seis reglas
    checks = chain.run()
    return Classification("AUTO_CHECK_PASSED" if all(checks.values()) else "NEEDS_REVIEW", checks)
