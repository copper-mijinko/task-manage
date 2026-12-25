@echo off
setlocal
rem task-manage CLI (see docs/cli.md or "tm help")
rem Pass the console code page so tm writes in it (CP932 on Japanese Windows).
rem The console itself is left as it is.
for /f "tokens=2 delims=:." %%c in ('chcp') do set "TM_CODEPAGE=%%c"
if not exist "%~dp0resources\app.asar" goto window
rem Run the CLI on the bundled Node.js only, without starting the window part.
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0task-manage.exe" "%~dp0resources\app.asar\cli\tm.js" %*
exit /b %ERRORLEVEL%
:window
"%~dp0task-manage.exe" --cli %*
exit /b %ERRORLEVEL%
