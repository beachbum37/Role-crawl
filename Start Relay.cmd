@echo off
rem Starts Relay in a minimized window and opens it in your browser.
rem To stop Relay, close the "Relay" window on the taskbar.
cd /d "%~dp0"
start "Relay" /min cmd /c "npm start"
timeout /t 3 /nobreak >nul
start "" http://localhost:4317
