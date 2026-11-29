@echo off
rem task-manage CLI (see docs/cli.md or "tm help")
"%~dp0task-manage.exe" --cli %*
exit /b %ERRORLEVEL%
