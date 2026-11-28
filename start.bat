@echo off
cd /d "%~dp0"
title Music Bot
set "LAVALINK_URL=https://github.com/lavalink-devs/Lavalink/releases/download/4.2.2/Lavalink.jar"

rem ================= .env (token) =================
if exist .env goto env_ok
copy /y .env.example .env >nul
echo.
echo  [!] No .env file found - created an empty one.
echo      Paste the bot token into DISCORD_TOKEN= and save the file.
echo      (Ask the bot owner for the token.)
echo.
start "" notepad .env
pause
exit /b 1
:env_ok

rem ================= Node.js =================
where node >nul 2>nul
if not errorlevel 1 goto node_ok
echo.
echo  [!] Node.js is not installed.
choice /c YN /m "     Install Node.js LTS now via winget"
if errorlevel 2 exit /b 1
winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
echo.
echo  Node.js installed. Close this window and run start.bat again.
pause
exit /b 0
:node_ok

rem ================= Java =================
call :find_java
if defined JAVA goto java_ok
echo.
echo  [!] Java is not installed (needed for Lavalink).
choice /c YN /m "     Install Java 21 now via winget"
if errorlevel 2 exit /b 1
winget install --id EclipseAdoptium.Temurin.21.JRE -e --accept-source-agreements --accept-package-agreements
call :find_java
if defined JAVA goto java_ok
echo  Java installed. Close this window and run start.bat again.
pause
exit /b 0
:java_ok
echo Java: %JAVA%

rem ================= Lavalink.jar =================
if exist lavalink\Lavalink.jar goto jar_ok
echo Downloading Lavalink (~96 MB, one time)...
curl -L --fail -o lavalink\Lavalink.jar "%LAVALINK_URL%"
if errorlevel 1 (
  del /q lavalink\Lavalink.jar 2>nul
  echo  [!] Download failed. Check your internet and try again.
  pause
  exit /b 1
)
:jar_ok

rem ================= updates from git =================
if not exist .git goto update_done
where git >nul 2>nul
if errorlevel 1 goto update_done
echo Checking for updates...
git pull --ff-only
if errorlevel 1 echo  [!] Could not update automatically - starting the current version.
:update_done

rem ================= packages =================
echo Installing / updating packages...
call npm install --no-audit --no-fund --loglevel=error
if errorlevel 1 (
  echo  [!] npm install failed.
  pause
  exit /b 1
)

rem ================= run =================
echo Starting Lavalink (minimized window)...
start "Lavalink" /min /d "%~dp0lavalink" "%JAVA%" -Xmx512M -jar Lavalink.jar

echo Starting bot...
call npm start

echo.
echo Bot stopped. Closing Lavalink...
taskkill /fi "WINDOWTITLE eq Lavalink*" /t /f >nul 2>nul
pause
exit /b 0

rem ================= helpers =================
:find_java
set "JAVA="
where java >nul 2>nul
if not errorlevel 1 (
  set "JAVA=java"
  goto :eof
)
for /d %%D in ("%ProgramFiles%\Eclipse Adoptium\*") do (
  if exist "%%~D\bin\java.exe" set "JAVA=%%~D\bin\java.exe"
)
goto :eof
