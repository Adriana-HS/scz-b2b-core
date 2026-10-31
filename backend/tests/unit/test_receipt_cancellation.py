"""Cancelar una entrada no libera capacidad mientras el decoder siga ejecutándose."""

import asyncio
import threading
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.application.payments import SubmitReceipt
from app.domain.payments import PreparedReceipt
from app.domain.tenancy import Actor, TenantContext


async def test_cancelar_no_permite_mas_decoders_simultaneos() -> None:
    loop = asyncio.get_running_loop()
    started: asyncio.Queue[None] = asyncio.Queue()
    release = threading.Event()

    class BlockingImages:
        def prepare(self, content: bytes, mime_type: str) -> PreparedReceipt:
            loop.call_soon_threadsafe(started.put_nowait, None)
            release.wait(timeout=5)
            raise ValueError("imagen sintética inválida")

    submit = SubmitReceipt(unit_of_work=Mock(), storage=Mock(), images=BlockingImages(), policies={})
    context = TenantContext(uuid4(), Actor.BOT)
    tasks = [asyncio.create_task(submit(context, uuid4(), 1, b"prueba", "image/jpeg")) for _ in range(3)]
    try:
        await asyncio.wait_for(started.get(), 1)
        await asyncio.wait_for(started.get(), 1)
        tasks[0].cancel()
        with pytest.raises(asyncio.CancelledError):
            await tasks[0]
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(started.get(), 0.05)
    finally:
        release.set()
        await asyncio.gather(*tasks, return_exceptions=True)
