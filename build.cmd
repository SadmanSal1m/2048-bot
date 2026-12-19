@echo off
rem Builds dist\2048-engine.exe and dist\2048-bot.exe.
rem Needs Node.js 24 and TDM-GCC (C:\TDM-GCC-64); the first build also needs the internet once, for "npm ci".
setlocal
cd /d "%~dp0"

echo === 1/3 Engine: dist\2048-engine.exe
node engine\build.mjs
if errorlevel 1 goto :failed

echo === 2/3 Build tools (esbuild, postject)
if exist node_modules\ (
  echo node_modules is already there.
) else (
  call npm ci --no-audit --no-fund
  if errorlevel 1 goto :failed
)

echo === 3/3 Bot: dist\2048-bot.exe
node tools\build-exe.mjs
if errorlevel 1 goto :failed

echo.
echo Done. Double-click dist\2048-bot.exe to play.
exit /b 0

:failed
echo.
echo Build failed (see the messages above).
exit /b 1
