"""Reglas puras: una captura nunca confirma fondos (#31)."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest

from app.domain.ai import ReceiptExtraction
from app.domain.payments import ReceiptFacts, ReviewPolicy, classify_receipt

NOW = datetime(2026, 10, 30, 12, tzinfo=UTC)
FACTS = ReceiptFacts(Decimal("30.00"), "Negocio Sintético", "1234", NOW - timedelta(hours=1), NOW)
EXTRACTION = ReceiptExtraction(
    amount_bs=Decimal("30.00"),
    bank_code="BNB",
    txn_number="000123",
    txn_at=NOW - timedelta(minutes=10),
    beneficiary_name="NEGOCIO SINTETICO",
    beneficiary_account_last4="1234",
    confidence=Decimal("0.990"),
)
POLICY = ReviewPolicy(min_confidence=Decimal("0.95"), max_phash_distance=4)


def test_todas_las_reglas_solo_priorizan_para_revision_humana() -> None:
    result = classify_receipt(EXTRACTION, FACTS, POLICY, phash_distance=None)
    assert result.status == "AUTO_CHECK_PASSED"
    assert all(result.checks.values())


@pytest.mark.parametrize(
    "changes,rule",
    [
        ({"amount_bs": Decimal("300.00")}, "amount"),
        ({"amount_bs": Decimal("NaN")}, "amount"),
        ({"amount_bs": None}, "amount"),
        ({"beneficiary_name": "Otro Negocio"}, "beneficiary"),
        ({"beneficiary_account_last4": "9999"}, "beneficiary"),
        ({"txn_at": NOW + timedelta(seconds=1)}, "date"),
        ({"txn_at": NOW - timedelta(days=2)}, "date"),
        ({"txn_at": datetime(2026, 10, 30)}, "date"),  # noqa: DTZ001 - entrada hostil
        ({"confidence": Decimal("0.1")}, "confidence"),
        ({"confidence": Decimal("Infinity")}, "confidence"),
        ({"txn_number": None}, "transaction"),
    ],
)
def test_manipulaciones_y_datos_incompletos_requieren_revision(changes: dict[str, Any], rule: str) -> None:
    result = classify_receipt(replace(EXTRACTION, **changes), FACTS, POLICY, phash_distance=None)
    assert result.status == "NEEDS_REVIEW"
    assert result.checks[rule] is False


def test_similitud_no_es_prueba_de_fraude_y_solo_marca_revision() -> None:
    result = classify_receipt(EXTRACTION, FACTS, POLICY, phash_distance=2)
    assert result.status == "NEEDS_REVIEW" and not result.checks["phash"]


def test_politica_sin_calibracion_nunca_prioriza_como_superada() -> None:
    assert classify_receipt(EXTRACTION, FACTS, ReviewPolicy(), phash_distance=None).status == "NEEDS_REVIEW"


@pytest.mark.parametrize("confidence,distance", [(Decimal("NaN"), 3), (Decimal("2"), 3), (Decimal(".9"), 65)])
def test_politica_invalida_se_rechaza(confidence: Decimal, distance: int) -> None:
    with pytest.raises(ValueError):
        ReviewPolicy(confidence, distance)
