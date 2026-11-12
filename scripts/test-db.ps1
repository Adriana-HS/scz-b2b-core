# Corre localmente lo mismo que el job "database" de la CI.
# Requisitos: Docker Desktop encendido. La Supabase CLI es opcional: si no está instalada,
# se usa `npx supabase@<versión de la CI>` (requiere Node.js).
# Uso (desde la raíz del repo):  .\scripts\test-db.ps1
# "Continue": la CLI escribe avisos en stderr (p. ej. "new version available") y en PowerShell 5.1
# eso cuenta como error con "Stop". El resultado de cada paso se mide con $LASTEXITCODE.
#
# Falla cerrado: un "Todo en verde" exige que la CLI sea la versión de la CI, que las
# migraciones se reapliquen desde cero y que pgTAP informe "Result: PASS".
$ErrorActionPreference = "Continue"

# Misma versión que SUPABASE_CLI_VERSION en .github/workflows/ci.yml
$match = Select-String -Path ".github/workflows/ci.yml" -Pattern 'SUPABASE_CLI_VERSION:\s*(\S+)'
if (-not $match) { throw "No se encontro SUPABASE_CLI_VERSION en .github/workflows/ci.yml" }
$cliVersion = $match.Matches[0].Groups[1].Value

# Solo ejecutables. Con npm 11, `npx` se resuelve como npx.ps1 y, llamado desde una
# función con @args, PowerShell 5.1 pierde los argumentos: la CLI imprime su ayuda y
# sale con 0, lo que producía un falso "Todo en verde".
$installed = Get-Command supabase -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
function Invoke-Supabase {
    if ($installed) { & $installed.Source @args }
    else { & npx.cmd -y "supabase@$cliVersion" @args }
}

# La CLI 2.120.0 en Windows falla en `db start` al crear su carpeta temporal en
# %LOCALAPPDATA%\Temp (FileSystem.makeTempDirectoryScoped NotFound). Con una carpeta propia funciona.
$tmp = Join-Path $env:LOCALAPPDATA "scz-b2b-core-tmp"
New-Item -ItemType Directory -Force $tmp | Out-Null
$env:TEMP = $tmp
$env:TMP = $tmp

# Guarda: si los argumentos no llegan, `--version` devuelve la ayuda en lugar de la versión.
$version = (Invoke-Supabase --version 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $version -ne $cliVersion) {
    throw "Supabase CLI no responde como la version de la CI ($cliVersion); se obtuvo: '$version'"
}

Invoke-Supabase db start
if ($LASTEXITCODE -ne 0) { throw "Fallo al levantar Postgres" }

# `db start` reutiliza un Postgres ya encendido ("already-running") con el esquema que
# tenga. Reaplicar todas las migraciones desde cero, como una CI recién creada.
Invoke-Supabase db reset
if ($LASTEXITCODE -ne 0) { throw "Fallo al reaplicar las migraciones desde cero" }

$testOutput = Invoke-Supabase test db 2>&1 | Out-String
Write-Host $testOutput
$tests = $LASTEXITCODE
if ($testOutput -notmatch '(?m)^Result: PASS') { $tests = 1 }

Invoke-Supabase db lint --level error --fail-on error
$lint = $LASTEXITCODE

python scripts/ci/check_repo.py
$repo = $LASTEXITCODE

Invoke-Supabase stop --no-backup
if ($tests -ne 0 -or $lint -ne 0 -or $repo -ne 0) {
    Write-Host "Fallo: pgTAP=$tests lint=$lint repo=$repo" -ForegroundColor Red
    exit 1
}
Write-Host "Todo en verde" -ForegroundColor Green
