@echo off
rem Starts the phone exchange (Asterisk, inside Ubuntu) and the Dunyo Taxi AI operator.
rem office-setup.ps1 makes Windows run this every time you log in.
cd /d "%~dp0..\.."

rem "sleep infinity" keeps Ubuntu running in the background so Asterisk stays up.
start "Asterisk" /min wsl.exe -d Ubuntu -u root -- sh -c "service asterisk start; exec sleep infinity"
timeout /t 5 /nobreak >nul
start "Dunyo Taxi AI" /min node --env-file-if-exists=.env server.js
