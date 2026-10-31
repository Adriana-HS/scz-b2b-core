"""PostgREST real efímero: firma JWT y PostgreSQL reales, identidades/datos sintéticos."""

import asyncio
import base64
import hashlib
import hmac
import json
import os
import secrets
import shutil
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from urllib.parse import urlsplit
from uuid import UUID

import asyncpg
import httpx
import pytest

from .conftest import ADMIN_DSN

# v16.3, digest del índice oficial verificado en Docker Registry el 30-oct-2026.
POSTGREST_IMAGE = (
    "postgrest/postgrest@sha256:ec0e25a4e24b0a3bc5e4f011369bfc736bd1b19f513bd01079b86329a7636962"
)


async def docker(*args: str, env: dict[str, str] | None = None) -> str:
    process = await asyncio.create_subprocess_exec(
        "docker", *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=env
    )
    stdout, _ = await asyncio.wait_for(process.communicate(), 90)
    if process.returncode:
        raise RuntimeError(f"Docker falló en la operación {args[0]}")
    return stdout.decode().strip()


@dataclass
class ReviewApi:
    client: httpx.AsyncClient
    signing_key: bytes = field(repr=False)

    def token(
        self,
        user_id: UUID,
        *,
        aal: str = "aal2",
        session_id: UUID | None = None,
        expires_in: int = 300,
        **claims: object,
    ) -> str:
        def encode(value: object) -> str:
            return (
                base64.urlsafe_b64encode(json.dumps(value, separators=(",", ":")).encode())
                .decode()
                .rstrip("=")
            )

        payload = {
            "sub": str(user_id),
            "role": "authenticated",
            "aud": "authenticated",
            "aal": aal,
            "session_id": str(session_id or user_id),
            "is_anonymous": False,
            "exp": int(time.time()) + expires_in,
            **claims,
        }
        unsigned = f"{encode({'alg': 'HS256', 'typ': 'JWT'})}.{encode(payload)}"
        signature = hmac.new(self.signing_key, unsigned.encode(), hashlib.sha256).digest()
        return unsigned + "." + base64.urlsafe_b64encode(signature).decode().rstrip("=")

    async def rpc(
        self, name: str, token: str | None, body: Mapping[str, object] | None = None
    ) -> httpx.Response:
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        return await self.client.post(f"/rpc/{name}", headers=headers, json=body or {})


async def start_review_api(admin: asyncpg.Connection) -> tuple[ReviewApi, str, str]:
    """El puerto identifica la BD LOCAL exacta. No se cambia authenticator ni otro proyecto."""
    if shutil.which("docker") is None:
        if os.environ.get("SCZ_REQUIRE_DB") == "1":
            pytest.fail("las pruebas de API humana requieren Docker")
        pytest.skip("Docker no disponible para API humana")
    port = str(urlsplit(ADMIN_DSN).port or 54322)
    names = (await docker("ps", "--filter", "name=supabase_db_", "--format", "{{.Names}}")).splitlines()
    container = network = ""
    for name in names:
        info = json.loads(await docker("inspect", name))[0]
        bindings = info["NetworkSettings"]["Ports"].get("5432/tcp") or []
        if any(binding["HostPort"] == port for binding in bindings):
            container = name
            network = next(iter(info["NetworkSettings"]["Networks"]))
            break
    if not container:
        pytest.fail("no se encontró el contenedor de la BD local de pruebas")
    suffix = secrets.token_hex(5)
    role, name = f"review_auth_{suffix}", f"scz-review-api-{suffix}"
    password, key = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    literal = await admin.fetchval("SELECT quote_literal($1)", password)
    await admin.execute(f'CREATE ROLE "{role}" LOGIN NOINHERIT PASSWORD {literal}')
    await admin.execute(f'GRANT authenticated,anon TO "{role}"')
    env = {
        **os.environ,
        "PGRST_DB_URI": f"postgresql://{role}:{password}@{container}:5432/postgres",
        "PGRST_JWT_SECRET": key,
    }
    client: httpx.AsyncClient | None = None
    try:
        await docker(
            "run",
            "--rm",
            "-d",
            "--name",
            name,
            "--network",
            network,
            "--publish",
            "127.0.0.1::3000",
            "--read-only",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--memory",
            "256m",
            "--pids-limit",
            "64",
            "--env",
            "PGRST_DB_URI",
            "--env",
            "PGRST_JWT_SECRET",
            "--env",
            "PGRST_DB_ANON_ROLE=anon",
            "--env",
            "PGRST_DB_SCHEMAS=public",
            "--env",
            "PGRST_JWT_AUD=authenticated",
            "--env",
            "PGRST_DB_POOL=4",
            "--env",
            "PGRST_DB_MAX_ROWS=100",
            POSTGREST_IMAGE,
            env=env,
        )
        info = json.loads(await docker("inspect", name))[0]
        published = info["NetworkSettings"]["Ports"]["3000/tcp"][0]["HostPort"]
        client = httpx.AsyncClient(base_url=f"http://127.0.0.1:{published}", timeout=10)
        for _ in range(100):
            try:
                if (await client.get("/")).status_code == 200:
                    return ReviewApi(client, key.encode()), name, role
            except httpx.RequestError:
                pass
            await asyncio.sleep(0.1)
        raise RuntimeError("PostgREST de pruebas no estuvo disponible")
    except BaseException:
        if client:
            await client.aclose()
        await docker("rm", "--force", name)
        await admin.execute(f'DROP ROLE "{role}"')
        raise


async def stop_review_api(api: ReviewApi, name: str, role: str, admin: asyncpg.Connection) -> None:
    await api.client.aclose()
    await docker("rm", "--force", name)
    await admin.execute(f'DROP ROLE "{role}"')
