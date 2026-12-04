@echo off
setlocal
rem task-manage CLI (see docs/cli.md or "tm help")
rem The CLI writes UTF-8. The default console code page (932 on Japanese Windows)
rem garbles it, so switch to 65001 while it runs and restore the previous page.
for /f "tokens=2 delims=:." %%c in ('chcp') do set "TM_PREV_CP=%%c"
chcp 65001 >nul
"%~dp0task-manage.exe" --cli %*
set "TM_EXIT=%ERRORLEVEL%"
if defined TM_PREV_CP chcp %TM_PREV_CP% >nul
exit /b %TM_EXIT%
