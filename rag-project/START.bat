@echo off
setlocal EnableExtensions
title Local RAG Studio - Launcher
color 0A

echo.
echo ============================================================
echo   Local RAG Studio - Full Stack Launcher
echo ============================================================
echo.

:: ----------------------------------------------------------------
:: STEP 1 - Check Tesseract PATH
:: ----------------------------------------------------------------
echo [1/5] Configuring Tesseract OCR...
set "TESSERACT_PATH=C:\Program Files\Tesseract-OCR"
where tesseract >NUL 2>&1
if %ERRORLEVEL%==0 (
    echo       OK - Tesseract found on PATH.
) else if exist "%TESSERACT_PATH%\tesseract.exe" (
    set "PATH=%PATH%;%TESSERACT_PATH%"
    echo       OK - Tesseract found at %TESSERACT_PATH%
) else (
    echo       WARNING - Tesseract not found. Image OCR will be disabled.
    echo       Install from: https://github.com/UB-Mannheim/tesseract/wiki
)
echo.

:: ----------------------------------------------------------------
:: STEP 2 - Check Ollama is installed
:: ----------------------------------------------------------------
echo [2/5] Checking Ollama...
set "OLLAMA_EXE="
for /f "delims=" %%I in ('where ollama 2^>NUL') do if not defined OLLAMA_EXE set "OLLAMA_EXE=%%I"
if not defined OLLAMA_EXE if exist "%LOCALAPPDATA%\Programs\Ollama\ollama.exe" (
    set "OLLAMA_EXE=%LOCALAPPDATA%\Programs\Ollama\ollama.exe"
)
if not defined OLLAMA_EXE (
    echo       ERROR - Ollama not found on PATH or in %LOCALAPPDATA%\Programs\Ollama
    echo       Download from: https://ollama.com/download
    pause
    exit /b 1
)
echo       OK - Ollama found at %OLLAMA_EXE%
echo.

:: ----------------------------------------------------------------
:: STEP 3 - Start Ollama serve if not already running
:: ----------------------------------------------------------------
echo [3/5] Starting Ollama server...
curl.exe -fsS http://127.0.0.1:11434/api/tags >NUL 2>&1
if %ERRORLEVEL%==0 (
    echo       OK - Ollama is already responding on port 11434.
) else (
    echo       Starting Ollama in background...
    start "" /B "%OLLAMA_EXE%" serve
    echo       Waiting 5 seconds for Ollama to initialise...
    timeout /t 5 /nobreak >NUL
    echo       OK - Ollama server started.
)
echo.

:: ----------------------------------------------------------------
:: STEP 4 - Verify required models are pulled
:: ----------------------------------------------------------------
echo [4/5] Verifying Ollama models...

"%OLLAMA_EXE%" list 2>NUL | find /I "qwen2.5:3b" >NUL
if %ERRORLEVEL%==0 (
    echo       OK - Chat model qwen2.5:3b is available.
) else (
    echo       Pulling chat model qwen2.5:3b - this may take a few minutes...
    "%OLLAMA_EXE%" pull qwen2.5:3b
    if %ERRORLEVEL% neq 0 (
        echo       ERROR - Failed to pull qwen2.5:3b. Check your internet connection.
        pause
        exit /b 1
    )
    echo       OK - qwen2.5:3b pulled successfully.
)

"%OLLAMA_EXE%" list 2>NUL | find /I "nomic-embed-text" >NUL
if %ERRORLEVEL%==0 (
    echo       OK - Embed model nomic-embed-text is available.
) else (
    echo       Pulling embed model nomic-embed-text...
    "%OLLAMA_EXE%" pull nomic-embed-text
    if %ERRORLEVEL% neq 0 (
        echo       ERROR - Failed to pull nomic-embed-text. Check your internet connection.
        pause
        exit /b 1
    )
    echo       OK - nomic-embed-text pulled successfully.
)
echo.

:: ----------------------------------------------------------------
:: STEP 5 - Launch server window (stays open on crash too)
:: ----------------------------------------------------------------
echo [5/5] Starting Local RAG Studio web server...
set "PROJECT_DIR=%~dp0"
if "%PROJECT_DIR:~-1%"=="\" set "PROJECT_DIR=%PROJECT_DIR:~0,-1%"
set "WEB_APP=%PROJECT_DIR%\web_app.py"

set "PYTHON_EXE="
if exist "%PROJECT_DIR%\.venv\Scripts\python.exe" set "PYTHON_EXE=%PROJECT_DIR%\.venv\Scripts\python.exe"
if not defined PYTHON_EXE if exist "%PROJECT_DIR%\venv\Scripts\python.exe" set "PYTHON_EXE=%PROJECT_DIR%\venv\Scripts\python.exe"
if not defined PYTHON_EXE if defined VIRTUAL_ENV if exist "%VIRTUAL_ENV%\Scripts\python.exe" set "PYTHON_EXE=%VIRTUAL_ENV%\Scripts\python.exe"

if not defined PYTHON_EXE (
    echo       ERROR - Python venv not found in %PROJECT_DIR%\.venv or venv.
    echo       Run: python -m venv "%PROJECT_DIR%\.venv"
    echo       Then: "%PROJECT_DIR%\.venv\Scripts\pip.exe" install -r "%PROJECT_DIR%\requirements.txt"
    pause
    exit /b 1
)

if not exist "%WEB_APP%" (
    echo       ERROR - web_app.py not found at %WEB_APP%
    pause
    exit /b 1
)

:: cmd /k keeps the server window alive after the process exits so you can
:: read errors - it will NOT close automatically on crash or Ctrl+C
start "RAG Studio - Server Log  |  http://127.0.0.1:8000" /D "%PROJECT_DIR%" cmd /k "echo. && echo ============================================================ && echo   RAG Studio Server  ^|  http://127.0.0.1:8000 && echo   Real-time logs below.  Close this window to stop. && echo ============================================================ && echo. && "%PYTHON_EXE%" "%WEB_APP%" & echo. & echo [SERVER EXITED - see errors above] & echo Press any key to close... & pause >NUL"

echo       Server window opened.
echo       Waiting 5 seconds for server to initialise...
timeout /t 5 /nobreak >NUL

:: ----------------------------------------------------------------
:: Open browser
:: ----------------------------------------------------------------
echo.
echo ============================================================
echo   All systems ready - opening browser
echo ============================================================
echo.
echo   Web UI  : http://127.0.0.1:8000
echo   MCP URL : http://127.0.0.1:8000/mcp
echo   Logs    : Watch the "RAG Studio Server Log" window
echo   Ollama  : http://localhost:11434
echo   Stop    : Close the "RAG Studio Server Log" window
echo ============================================================
echo.

start "" "http://127.0.0.1:8000"

echo This launcher window can be closed safely.
echo.
pause >NUL
