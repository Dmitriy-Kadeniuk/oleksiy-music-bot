@echo off
rem Sends the current bot code from this folder to the server and restarts the bot there.
cd /d "%~dp0"
echo Updating the bot on the server...
tar -czf - src assets package.json package-lock.json tsconfig.json lavalink/application.yml | ssh root@46.62.208.199 /opt/musicbot/deploy.sh
if errorlevel 1 (echo. & echo  [!] Update FAILED, see the message above.) else (echo. & echo  Done.)
pause
