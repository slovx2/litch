@echo off
setlocal
if /i "%~n0"=="litch-machine" (
  "%~dp0..\libexec\bin\codex-harness-adapter.exe" machine %*
) else (
  "%~dp0..\libexec\bin\codex-harness-adapter.exe" %*
)
exit /b %errorlevel%
