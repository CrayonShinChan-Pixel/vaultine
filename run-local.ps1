# Local (non-Docker) launcher for Windows.
# Build:  cargo build --release   (Rust GNU toolchain + MinGW binutils on PATH)
#         cd web-next; npm install; npm run build
# Run:    powershell -ExecutionPolicy Bypass -File .\run-local.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

$env:HOST          = '0.0.0.0'
$env:PORT          = '9000'
$env:DATABASE_URL  = 'postgres://objectstore:objectstore@127.0.0.1:5432/objectstore'
$env:REDIS_URL     = ''   # optional: redis://127.0.0.1:6379
$env:DATA_DIR      = Join-Path $root 'data'
$env:DIST_DIR      = Join-Path $root 'web-next\dist'

& (Join-Path $root 'target\release\object-store.exe') @args
