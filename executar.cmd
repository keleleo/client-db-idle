@echo off
setlocal
set "DBI_NODE="
for /f "delims=" %%N in ('where.exe node.exe 2^>nul') do if not defined DBI_NODE set "DBI_NODE=%%N"
if not defined DBI_NODE for /f "usebackq delims=" %%R in (`powershell.exe -NoProfile -Command "Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' ^| Sort-Object Version -Descending ^| ForEach-Object { Join-Path $_.InstallLocation 'dependencies\node\bin\node.exe' }" 2^>nul`) do if not defined DBI_NODE if exist "%%R" set "DBI_NODE=%%R"
if not defined DBI_NODE (
  echo Instale Node.js 22 ou superior para usar este cliente.
  exit /b 1
)
"%DBI_NODE%" "%~dp0src\cli.mjs" %*
set "DBI_EXIT=%ERRORLEVEL%"
exit /b %DBI_EXIT%
