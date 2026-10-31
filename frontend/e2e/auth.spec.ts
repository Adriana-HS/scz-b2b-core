import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  dataRequest,
  enroll,
  identity,
  login,
  sql,
  token,
  verify,
} from "./fixtures";

test("acceso público, CSP y protección contra POST de otro origen", async ({
  page,
  request,
}) => {
  const response = await page.goto("/");
  await expect(page).toHaveURL("/login");
  expect(response?.headers()["cache-control"]).toContain("no-store");
  const csp = response?.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toContain("unsafe-");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  const attack = await request.post("/login", {
    headers: { Origin: "https://attacker.example.test" },
    data: "synthetic",
  });
  expect(attack.status()).toBe(403);
  const missing = await request.post("/login", { data: "synthetic" });
  expect(missing.status()).toBe(403);
  await page.screenshot({
    path: "../tmp/dashboard-login-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "../tmp/dashboard-login-mobile.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("credenciales inválidas muestran un error genérico", async ({ page }) => {
  const user = await identity("STAFF");
  await login(page, { ...user, password: "Synthetically-wrong-password" });
  await expect(page.locator(".form-error[role=alert]")).toContainText(
    "No pudimos ingresar con esos datos",
  );
  await expect(page).toHaveURL("/login");
});

for (const role of ["STAFF", "AUDITOR"] as const) {
  test(`${role}: rol real, cookies HttpOnly y cierre revocable`, async ({
    page,
  }) => {
    const user = await identity(role);
    await login(page, user);
    await expect(page).toHaveURL("/");
    await expect(page.locator(".role-code")).toHaveText(role);
    const cookies = (await page.context().cookies()).filter((c) =>
      c.name.startsWith("scz-session"),
    );
    expect(cookies.length).toBeGreaterThan(0);
    expect(
      cookies.every(
        (c) => c.httpOnly && c.sameSite === "Lax" && c.path === "/",
      ),
    ).toBe(true);
    expect(await page.evaluate(() => document.cookie)).not.toContain(
      "scz-session",
    );
    const jwt = await token(page);
    expect(await page.content()).not.toContain(jwt);
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
    const catalog = await dataRequest(jwt, "catalog_items?select=id");
    expect(await catalog.json()).toHaveLength(1);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    if (role === "STAFF")
      await page.screenshot({
        path: "../tmp/dashboard-home-desktop.png",
        fullPage: true,
      });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (role === "STAFF")
      await page.screenshot({
        path: "../tmp/dashboard-home-mobile.png",
        fullPage: true,
      });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(page).toHaveURL("/login");
    expect((await dataRequest(jwt, "rpc/dashboard_context", {})).status).toBe(
      403,
    );
    expect((await dataRequest(jwt, "catalog_items?select=id")).status).toBe(
      403,
    );
    await page.goto("/");
    await expect(page).toHaveURL("/login");
  });
}

for (const role of ["OWNER", "ADMIN"] as const) {
  test(`${role}: MFA TOTP real obligatorio antes de UI y Data API`, async ({
    page,
  }) => {
    const user = await identity(role, "STAFF");
    await login(page, user);
    await expect(page).toHaveURL("/mfa");
    let jwt = await token(page);
    const bootstrap = await dataRequest(jwt, "rpc/dashboard_context", {});
    expect((await bootstrap.json()).memberships).toHaveLength(2);
    expect(
      await (await dataRequest(jwt, "catalog_items?select=id")).json(),
    ).toEqual([]);
    await page.goto("/");
    await expect(page).toHaveURL("/mfa");
    const secret = await enroll(page);
    await page.getByLabel("Código de verificación").fill("000000");
    await page.getByRole("button", { name: "Verificar y continuar" }).click();
    await expect(page.locator(".form-error[role=alert]")).toContainText(
      "código no es válido",
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await verify(page, secret);
    jwt = await token(page);
    await expect(page.locator(".role-code")).toHaveText(role);
    expect(
      await (await dataRequest(jwt, "catalog_items?select=id")).json(),
    ).toHaveLength(2);
    await page.getByLabel("Cambiar negocio").selectOption(user.secondId);
    await page.getByRole("button", { name: "Cambiar negocio" }).click();
    await expect(page.locator(".role-code")).toHaveText("STAFF");
    // La preferencia de organización no concede ninguna membresía.
    await page.context().addCookies([
      {
        name: "scz-org",
        value: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        url: "http://127.0.0.1:3100",
        httpOnly: true,
      },
    ]);
    await page.reload();
    await expect(page.locator(".role-code")).toHaveText(role);
  });
}

test("STAFF puede activar MFA y después debe completarlo en cada sesión", async ({
  page,
}) => {
  const user = await identity("STAFF");
  await login(page, user);
  await expect(page).toHaveURL("/");
  await page.getByRole("link", { name: "Activar verificación" }).click();
  const secret = await enroll(page);
  await verify(page, secret);
  await page.getByRole("button", { name: "Cerrar sesión" }).click();
  await expect(page).toHaveURL("/login");
  await login(page, user);
  await expect(page).toHaveURL("/mfa");
  expect(
    await (
      await dataRequest(await token(page), "catalog_items?select=id")
    ).json(),
  ).toEqual([]);
  // Auth rechaza reutilizar un TOTP ya consumido: esperar el intervalo siguiente.
  await new Promise((resolve) =>
    setTimeout(resolve, 31000 - (Date.now() % 30000)),
  );
  await verify(page, secret);
});

test("revocación y suspensión se comprueban con sesión actual, sin cachear roles", async ({
  page,
}) => {
  const user = await identity("STAFF");
  await login(page, user);
  await expect(page).toHaveURL("/");
  sql(
    `UPDATE public.organization_members SET role='AUDITOR' WHERE user_id='${user.id}';`,
  );
  await page.reload();
  await expect(page.locator(".role-code")).toHaveText("AUDITOR");
  sql(
    `UPDATE auth.users SET banned_until=now()+interval '1 hour' WHERE id='${user.id}';`,
  );
  await page.goto("/");
  await expect(page).toHaveURL("/login");
});

test("sin membresía no hay panel; una membresía revocada tampoco conserva acceso", async ({
  page,
}) => {
  const user = await identity();
  await login(page, user);
  await expect(page).toHaveURL("/no-access");
  await expect(page.getByRole("heading", { name: /negocio/i })).toBeVisible();
  const other = await identity("STAFF");
  await page.getByRole("button", { name: "Cerrar sesión" }).click();
  await login(page, other);
  await expect(page).toHaveURL("/");
  sql(`DELETE FROM public.organization_members WHERE user_id='${other.id}';`);
  await page.reload();
  await expect(page).toHaveURL("/no-access");
});
