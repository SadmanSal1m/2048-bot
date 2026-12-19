@echo off
rem Runs the 2048 bot from source (Node.js 24 or later) with the native engine.
rem   play                     the launcher's menu, as when 2048-bot.exe is double-clicked
rem   play --site 2048game     any bot options (play --help lists them); they are passed through
rem The engine is found by bot\paths.mjs: --engine PATH if given, else dist\2048-engine.exe,
rem else engine\build\2048-engine.exe. Build it with: node engine\build.mjs
rem Ctrl+C stops the bot and its engine, which frees the engine's memory.
where node >nul 2>nul || (echo Node.js was not found. Install Node.js 24 or later. & exit /b 1)
node "%~dp0main.mjs" %*
exit /b %errorlevel%
