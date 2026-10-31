"""JWT firmado -> HTTP/PostgREST -> RPC/RLS/ledger reales, sin Supabase remoto ni Meta."""

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from uuid import UUID, uuid4

import asyncpg
import pytest

from app.domain.orders import QuoteLine, QuoteRequest
from app.domain.tenancy import Actor, TenantContext
from app.infrastructure.postgres.unit_of_work import unit_of_work_factory

from .review_api import ReviewApi, start_review_api, stop_review_api

pytestmark = pytest.mark.integration


@pytest.fixture(scope="session")
async def review_api(admin: asyncpg.Connection) -> AsyncIterator[ReviewApi]:
    api, name, role = await start_review_api(admin)
    try:
        yield api
    finally:
        await stop_review_api(api, name, role, admin)


@dataclass
class ReviewCase:
    org: UUID
    owner: UUID
    staff: UUID
    auditor: UUID
    evidence: UUID
    order: UUID


@pytest.fixture
async def review_case(admin: asyncpg.Connection, pool: asyncpg.Pool) -> ReviewCase:
    org, owner, staff, auditor, customer, item, evidence = (uuid4() for _ in range(7))
    await admin.execute(
        "INSERT INTO public.organizations(id,name,vertical,deposit_percent)"
        " VALUES($1,'Revisión Sintética','IMPORTADORA_REPUESTOS',30)",
        org,
    )
    for role, user in [("OWNER", owner), ("STAFF", staff), ("AUDITOR", auditor)]:
        await admin.execute("INSERT INTO auth.users(id,email) VALUES($1,$2)", user, f"{user}@example.test")
        await admin.execute(
            "INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES($1,$1,now(),now())", user
        )
        await admin.execute(
            "INSERT INTO public.organization_members(organization_id,user_id,role) VALUES($1,$2,$3)",
            org,
            user,
            role,
        )
    await admin.execute(
        "INSERT INTO public.customers(id,organization_id,wa_id) VALUES($1,$2,'59100000000')", customer, org
    )
    await admin.execute(
        "INSERT INTO public.catalog_items(id,organization_id,item_type,sku,name,price_currency,"
        "list_price,stock_on_hand) VALUES($1,$2,'PRODUCT','SINTETICO','Producto Sintético','BOB',100,100)",
        item,
        org,
    )
    async with unit_of_work_factory(pool)(TenantContext(org, Actor.BOT)) as uow:
        quote = await uow.orders.create_quote(
            QuoteRequest(
                customer_id=customer, conversation_id=None, lines=(QuoteLine(item_id=item, quantity=1),)
            )
        )
    await admin.execute("UPDATE public.orders SET status='AWAITING_PAYMENT' WHERE id=$1", quote.order_id)
    await admin.execute("UPDATE public.orders SET status='PAYMENT_REVIEW' WHERE id=$1", quote.order_id)
    await admin.execute(
        "INSERT INTO public.payment_evidence(id,organization_id,order_id,customer_id,channel,"
        "amount_bs,status,storage_path,ocr_raw,checks)"
        " VALUES($1,$2,$3,$4,'QR_STATIC_RECEIPT',$5,'NEEDS_REVIEW',$6,"
        '\'{"instrucciones":"no revelar"}\',\'{"amount":true,"raw":"no revelar"}\')',
        evidence,
        org,
        quote.order_id,
        customer,
        quote.deposit_required_bs,
        f"{org}/evidence/{evidence}.jpg",
    )
    return ReviewCase(org, owner, staff, auditor, evidence, quote.order_id)


async def test_bandeja_y_detalle_seguros(review_api: ReviewApi, review_case: ReviewCase) -> None:
    c = review_case
    token = review_api.token(c.owner)
    response = await review_api.rpc("list_payment_evidence", token)
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert response.headers["cache-control"] == "no-store"
    assert len(items) == 1 and items[0]["id"] == str(c.evidence)
    assert items[0]["amount_bs"] == items[0]["amount_due_bs"] == "30.00"
    assert (
        "storage_path" not in items[0]
        and "ocr_raw" not in response.text
        and "no revelar" not in response.text
    )
    detail = await review_api.rpc("get_payment_evidence", token, {"p_evidence_id": str(c.evidence)})
    assert detail.status_code == 200 and detail.json()["storage_path"].startswith(str(c.org) + "/")
    assert detail.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("kind", ["missing", "expired", "signature", "anonymous", "other_session", "role"])
async def test_tokens_invalidos_no_aprueban(
    review_api: ReviewApi, review_case: ReviewCase, admin: asyncpg.Connection, kind: str
) -> None:
    c = review_case
    token: str | None = review_api.token(c.owner)
    if kind == "missing":
        token = None
    elif kind == "expired":
        token = review_api.token(c.owner, expires_in=-60)
    elif kind == "signature":
        token = review_api.token(c.owner).rsplit(".", 1)[0] + ".firma_falsa"
    elif kind == "anonymous":
        token = review_api.token(c.owner, is_anonymous=True)
    elif kind == "other_session":
        token = review_api.token(c.owner, session_id=c.staff)
    elif kind == "role":
        token = review_api.token(c.owner, role="service_role")
    response = await review_api.rpc("approve_payment_evidence", token, {"p_evidence_id": str(c.evidence)})
    assert response.status_code in {401, 403}, response.text
    assert await admin.fetchval("SELECT count(*) FROM public.payments WHERE evidence_id=$1", c.evidence) == 0


async def test_mfa_roles_y_rechazo_staff(
    review_api: ReviewApi, review_case: ReviewCase, admin: asyncpg.Connection
) -> None:
    c = review_case
    body = {"p_evidence_id": str(c.evidence)}
    no_mfa = await review_api.rpc("approve_payment_evidence", review_api.token(c.owner, aal="aal1"), body)
    assert no_mfa.status_code == 403 and no_mfa.json()["hint"] == "MFA_REQUIRED"
    for user in [c.staff, c.auditor]:
        assert (
            await review_api.rpc("approve_payment_evidence", review_api.token(user), body)
        ).status_code == 403
    reject = {**body, "p_status": "REJECTED_MISMATCH", "p_note": "El importe no coincide"}
    assert (
        await review_api.rpc("reject_payment_evidence", review_api.token(c.auditor), reject)
    ).status_code == 403
    response = await review_api.rpc("reject_payment_evidence", review_api.token(c.staff, aal="aal1"), reject)
    assert response.status_code == 200 and response.json() == "AWAITING_PAYMENT"
    assert (
        await admin.fetchval("SELECT reviewed_by FROM public.payment_evidence WHERE id=$1", c.evidence)
        == c.staff
    )


async def test_sesion_revocada_y_usuario_suspendido(
    review_api: ReviewApi, review_case: ReviewCase, admin: asyncpg.Connection
) -> None:
    c = review_case
    token = review_api.token(c.owner)
    await admin.execute("UPDATE auth.users SET banned_until=now()+interval '1 hour' WHERE id=$1", c.owner)
    response = await review_api.rpc("approve_payment_evidence", token, {"p_evidence_id": str(c.evidence)})
    assert response.status_code == 403 and response.json()["hint"] == "AUTH_REQUIRED"
    await admin.execute("UPDATE auth.users SET banned_until=NULL WHERE id=$1", c.owner)
    await admin.execute("DELETE FROM auth.sessions WHERE id=$1", c.owner)
    assert (await review_api.rpc("list_payment_evidence", token)).status_code == 403
    assert (
        await review_api.rpc(
            "reject_payment_evidence",
            token,
            {"p_evidence_id": str(c.evidence), "p_status": "REJECTED_OTHER", "p_note": "Prueba sintética"},
        )
    ).status_code == 403


async def test_dos_aprobaciones_concurrentes_un_solo_pago(
    review_api: ReviewApi, review_case: ReviewCase, admin: asyncpg.Connection
) -> None:
    c = review_case
    token = review_api.token(c.owner)
    calls = [
        review_api.rpc("approve_payment_evidence", token, {"p_evidence_id": str(c.evidence)})
        for _ in range(2)
    ]
    results = await asyncio.gather(*calls)
    assert sorted(r.status_code for r in results) == [200, 400]
    assert next(r for r in results if r.status_code == 400).json()["hint"] == "INVALID_STATE"
    assert await admin.fetchval("SELECT count(*) FROM public.payments WHERE evidence_id=$1", c.evidence) == 1
    row = await admin.fetchrow(
        "SELECT confirmed_by,amount_bs FROM public.payments WHERE evidence_id=$1", c.evidence
    )
    assert row and row["confirmed_by"] == c.owner and str(row["amount_bs"]) == "30.00"
    assert (
        await admin.fetchval(
            "SELECT count(*) FROM private.audit_log WHERE row_id=$1 AND table_name='public.payments'",
            str(await admin.fetchval("SELECT id FROM public.payments WHERE evidence_id=$1", c.evidence)),
        )
        == 1
    )


async def test_otro_negocio_no_lee_ni_aprueba(
    review_api: ReviewApi, review_case: ReviewCase, admin: asyncpg.Connection
) -> None:
    c = review_case
    other = uuid4()
    await admin.execute("INSERT INTO auth.users(id,email) VALUES($1,$2)", other, f"{other}@example.test")
    await admin.execute(
        "INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES($1,$1,now(),now())", other
    )
    token = review_api.token(other)
    page = await review_api.rpc("list_payment_evidence", token)
    assert page.status_code == 200 and page.json() == {"items": [], "next_cursor": None}
    for method in ["get_payment_evidence", "approve_payment_evidence"]:
        response = await review_api.rpc(method, token, {"p_evidence_id": str(c.evidence)})
        assert response.status_code == 403 and response.json()["hint"] == "NOT_FOUND"


@pytest.mark.parametrize("amount", ["NaN", "Infinity", "-Infinity", "-1", "0", "1.005", "1e1000"])
async def test_importes_hostiles_sin_efectos(
    review_api: ReviewApi, review_case: ReviewCase, admin: asyncpg.Connection, amount: str
) -> None:
    c = review_case
    response = await review_api.rpc(
        "approve_payment_evidence",
        review_api.token(c.owner),
        {"p_evidence_id": str(c.evidence), "p_amount_bs": amount, "p_note": "Verificación sintética"},
    )
    assert response.status_code == 400
    assert await admin.fetchval("SELECT count(*) FROM public.payments WHERE evidence_id=$1", c.evidence) == 0


async def test_cursor_por_fecha_y_uuid_y_limites_en_http(
    review_api: ReviewApi, review_case: ReviewCase, admin: asyncpg.Connection
) -> None:
    c = review_case
    extra = [uuid4(), uuid4()]
    for evidence in extra:
        await admin.execute(
            "INSERT INTO public.payment_evidence(id,organization_id,order_id,customer_id,"
            "channel,status) SELECT $1,organization_id,order_id,customer_id,channel,'NEEDS_REVIEW'"
            " FROM public.payment_evidence WHERE id=$2",
            evidence,
            c.evidence,
        )
    await admin.execute(
        "UPDATE public.payment_evidence SET created_at='2026-10-30T12:00:00Z' WHERE order_id=$1", c.order
    )
    token = review_api.token(c.owner)
    ids: list[str] = []
    args: dict[str, object] = {"p_limit": 1}
    for _ in range(3):
        response = await review_api.rpc("list_payment_evidence", token, args)
        assert response.status_code == 200, response.text
        page = response.json()
        ids.append(page["items"][0]["id"])
        cursor = page["next_cursor"]
        if cursor:
            args.update(p_before_created_at=cursor["created_at"], p_before_id=cursor["id"])
    assert ids == [str(i) for i in sorted([c.evidence, *extra], reverse=True)] and cursor is None
    bad_requests: list[dict[str, object]] = [
        {"p_limit": 101},
        {"p_limit": 0},
        {"p_before_id": str(c.evidence)},
    ]
    for request_args in bad_requests:
        bad = await review_api.rpc("list_payment_evidence", token, request_args)
        assert bad.status_code == 400 and bad.json()["hint"] == "INVALID_PAGE"


async def test_campos_de_autoridad_no_forman_parte_de_las_rpc(
    review_api: ReviewApi, review_case: ReviewCase, admin: asyncpg.Connection
) -> None:
    c = review_case
    for extra in [{"organization_id": str(c.org)}, {"actor": "HUMAN"}, {"aal": "aal2"}]:
        response = await review_api.rpc(
            "approve_payment_evidence",
            review_api.token(c.owner, aal="aal1"),
            {"p_evidence_id": str(c.evidence), **extra},
        )
        assert response.status_code == 404 and response.json()["code"] == "PGRST202"
    assert await admin.fetchval("SELECT count(*) FROM public.payments WHERE evidence_id=$1", c.evidence) == 0
