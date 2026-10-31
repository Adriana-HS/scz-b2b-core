// Entorno sintético exclusivo: no lee .env ni utiliza un proyecto remoto.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const frontend = fileURLToPath(new URL("..", import.meta.url));
const root = resolve(frontend, "..");
const workdir = resolve(root, "tmp/dashboard-auth");
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Ejecuta mediante npm run test:e2e");
mkdirSync(resolve(workdir, "supabase"), { recursive: true });
mkdirSync(resolve(root, "tmp/cli-temp"), { recursive: true });
const template = readFileSync(
  resolve(frontend, "e2e/supabase-test.toml"),
  "utf8",
);
if (
  !template.includes('project_id = "scz-dashboard-38"') ||
  !template.includes("port = 55442")
) {
  throw new Error(
    "Configuración local inesperada; no se modifica ninguna base",
  );
}
writeFileSync(resolve(workdir, "supabase/config.toml"), template);
for (const dir of ["migrations", "seed", "tests"]) {
  cpSync(resolve(root, "supabase", dir), resolve(workdir, "supabase", dir), {
    recursive: true,
  });
}
const env = {
  ...process.env,
  TEMP: resolve(root, "tmp/cli-temp"),
  TMP: resolve(root, "tmp/cli-temp"),
};
function cli(args: string[], step: string) {
  const result = spawnSync(
    process.execPath,
    [
      npm!,
      "exec",
      "--yes",
      "--package=supabase@2.120.0",
      "--",
      "supabase",
      "--workdir",
      workdir,
      ...args,
    ],
    { cwd: frontend, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  // start/status contienen claves efímeras locales: nunca se publican en CI.
  if (result.status !== 0) {
    writeFileSync(
      resolve(root, "tmp/dashboard-local-failure.log"),
      (result.stdout ?? "") + (result.stderr ?? ""),
    );
    throw new Error(
      `${step} falló. Diagnóstico local en tmp/dashboard-local-failure.log`,
    );
  }
  return result.stdout;
}
let exitCode: number;
try {
  console.info(
    "Preparando Supabase local exclusivo scz-dashboard-38 (55441/55442)…",
  );
  cli(
    [
      "start",
      "--exclude",
      "realtime,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor",
    ],
    "Inicio local",
  );
  cli(["db", "reset", "--local"], "Reproducción de migraciones locales");
  const status = JSON.parse(
    cli(["status", "-o", "json"], "Estado local"),
  ) as Record<string, string>;
  if (
    status.API_URL !== "http://127.0.0.1:55441" ||
    !status.ANON_KEY ||
    !status.SERVICE_ROLE_KEY
  )
    throw new Error("Stack local inesperado");
  const result = spawnSync(
    process.execPath,
    [npm, "exec", "--no", "--", "playwright", "test"],
    {
      cwd: frontend,
      stdio: "inherit",
      env: {
        ...env,
        APP_ORIGIN: "http://127.0.0.1:3100",
        SUPABASE_URL: status.API_URL,
        SUPABASE_PUBLISHABLE_KEY: status.ANON_KEY,
        SCZ_E2E_AUTH_ADMIN_KEY: status.SERVICE_ROLE_KEY,
      },
    },
  );
  exitCode = result.status ?? 1;
} finally {
  if (process.env.SCZ_E2E_KEEP_STACK !== "1")
    cli(["stop", "--project-id", "scz-dashboard-38"], "Cierre local");
}
process.exitCode = exitCode;
