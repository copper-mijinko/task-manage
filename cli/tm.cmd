@echo off
setlocal
rem task-manage CLI (see docs/cli.md or "tm help")
rem Pass the console code page so tm writes in it (CP932 on Japanese Windows).
rem The console itself is left as it is.
for /f "tokens=2 delims=:." %%c in ('chcp') do set "TM_CODEPAGE=%%c"
"%~dp0task-manage.exe" --cli %*
exit /b %ERRORLEVEL%
