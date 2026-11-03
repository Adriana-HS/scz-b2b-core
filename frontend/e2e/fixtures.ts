import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { expect, type Page } from "@playwright/test";
import { TOTP } from "otpauth";
import type { Role } from "../lib/auth-policy";

const url = process.env.SUPABASE_URL;
if (url !== "http://127.0.0.1:55441")
  throw new Error("Las fixtures solo pueden usar el stack local 55441");
const adminKey = process.env.SCZ_E2E_AUTH_ADMIN_KEY;
const anon = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!adminKey || !anon) throw new Error("Falta el entorno efímero del runner");
// La clave local privilegiada SOLO crea identidades sintéticas en Auth. Los datos
// de negocio se preparan con psql local, nunca con service role en la Data API.
const admin = createClient(url, adminKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
export function sql(statement: string) {
  const result = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      "supabase_db_scz-dashboard-38",
      "psql",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-At",
    ],
    { input: statement, encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error("Falló la preparación SQL local de fixtures");
  return result.stdout.trim();
}
export async function identity(role?: Role, secondRole?: Role) {
  const email = `e2e-${randomUUID()}@example.test`;
  const password = `Scz!${randomBytes(24).toString("base64url")}`;
  const result = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (result.error || !result.data.user)
    throw new Error("No se creó la identidad sintética");
  const id = result.data.user.id;
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Identidad inesperada");
  const organizationId = randomUUID();
  const secondId = randomUUID();
  for (const [org, label, membershipRole] of [
    [organizationId, "Negocio sintético A", role],
    [secondId, "Negocio sintético B", secondRole],
  ] as const) {
    if (!membershipRole) continue;
    sql(`INSERT INTO public.organizations(id,name,vertical) VALUES('${org}','${label}','IMPORTADORA_REPUESTOS');
      INSERT INTO public.organization_members(organization_id,user_id,role) VALUES('${org}','${id}','${membershipRole}');
      INSERT INTO public.catalog_items(organization_id,item_type,sku,name,price_currency,list_price,stock_on_hand)
        VALUES('${org}','PRODUCT','SINTETICO','Producto sintético','BOB',10,1);`);
  }
  return { email, password, id, organizationId, secondId };
}
export type Identity = Awaited<ReturnType<typeof identity>>;
export async function login(page: Page, user: Identity) {
  await page.goto("/login");
  await page.getByLabel("Correo electrónico").fill(user.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Entrar al panel" }).click();
}
export async function enroll(page: Page) {
  await page.getByRole("button", { name: "Configurar verificación" }).click();
  await expect(page.locator(".setup-secret")).toBeVisible();
  const secret = await page.locator(".setup-secret").textContent();
  expect(secret).toMatch(/^[A-Z2-7]+=*$/);
  return secret!;
}
export async function verify(page: Page, secret: string) {
  const code = new TOTP({ secret }).generate();
  await page.getByLabel("Código de verificación").fill(code);
  await page.getByRole("button", { name: "Verificar y continuar" }).click();
  await expect(page).toHaveURL("/");
}
export async function token(page: Page) {
  const cookies = (await page.context().cookies()).filter(
    (c) => c.name === "scz-session" || /^scz-session\.\d+$/.test(c.name),
  );
  cookies.sort(
    (a, b) =>
      Number(a.name.split(".")[1] ?? 0) - Number(b.name.split(".")[1] ?? 0),
  );
  const encoded = cookies.map((c) => c.value).join("");
  if (!encoded.startsWith("base64-"))
    throw new Error("Cookie local inesperada");
  const session = JSON.parse(
    Buffer.from(encoded.slice(7), "base64url").toString("utf8"),
  ) as { access_token: string };
  return session.access_token;
}
export async function dataRequest(jwt: string, path: string, body?: object) {
  return fetch(`${url}/rest/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      apikey: anon!,
      Authorization: `Bearer ${jwt}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
