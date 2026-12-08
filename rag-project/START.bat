@echo off
title Local RAG Studio — Launcher
color 0A

echo.
echo ============================================================
echo   Local RAG Studio — Full Stack Launcher
echo ============================================================
echo.

:: ----------------------------------------------------------------
:: STEP 1 — Check Tesseract PATH (not in PATH but installed)
:: ----------------------------------------------------------------
echo [1/5] Configuring Tesseract OCR...
set "TESSERACT_PATH=C:\Program Files\Tesseract-OCR"
if exist "%TESSERACT_PATH%\tesseract.exe" (
    set "PATH=%PATH%;%TESSERACT_PATH%"
    echo       OK — Tesseract found at %TESSERACT_PATH%
) else (
    echo       WARNING — Tesseract not found. Image OCR will be disabled.
    echo       Install from: https://github.com/UB-Mannheim/tesseract/wiki
)
echo.

:: ----------------------------------------------------------------
:: STEP 2 — Check Ollama is installed
:: ----------------------------------------------------------------
echo [2/5] Checking Ollama...
set "OLLAMA_EXE=C:\Users\Training_3\AppData\Local\Programs\Ollama\ollama.exe"
if not exist "%OLLAMA_EXE%" (
    echo       ERROR — Ollama not found at %OLLAMA_EXE%
    echo       Download from: https://ollama.com/download
    pause
    exit /b 1
)
echo       OK — Ollama found.
echo.

:: ----------------------------------------------------------------
:: STEP 3 — Start Ollama serve if not already running
:: ----------------------------------------------------------------
echo [3/5] Starting Ollama server...
tasklist /FI "IMAGENAME eq ollama.exe" 2>NUL | find /I "ollama.exe" >NUL
if %ERRORLEVEL%==0 (
    echo       OK — Ollama is already running.
) else (
    echo       Starting Ollama in background...
    start "" /B "%OLLAMA_EXE%" serve
    echo       Waiting 5 seconds for Ollama to initialise...
    timeout /t 5 /nobreak >NUL
    echo       OK — Ollama server started.
)
echo.

:: ----------------------------------------------------------------
:: STEP 4 — Verify required models are pulled
:: ----------------------------------------------------------------
echo [4/5] Verifying Ollama models...

"%OLLAMA_EXE%" list 2>NUL | find /I "qwen2.5:3b" >NUL
if %ERRORLEVEL%==0 (
    echo       OK — Chat model qwen2.5:3b is available.
) else (
    echo       Pulling chat model qwen2.5:3b — this may take a few minutes...
    "%OLLAMA_EXE%" pull qwen2.5:3b
    if %ERRORLEVEL% neq 0 (
        echo       ERROR — Failed to pull qwen2.5:3b. Check your internet connection.
        pause
        exit /b 1
    )
    echo       OK — qwen2.5:3b pulled successfully.
)

"%OLLAMA_EXE%" list 2>NUL | find /I "nomic-embed-text" >NUL
if %ERRORLEVEL%==0 (
    echo       OK — Embed model nomic-embed-text is available.
) else (
    echo       Pulling embed model nomic-embed-text...
    "%OLLAMA_EXE%" pull nomic-embed-text
    if %ERRORLEVEL% neq 0 (
        echo       ERROR — Failed to pull nomic-embed-text. Check your internet connection.
        pause
        exit /b 1
    )
    echo       OK — nomic-embed-text pulled successfully.
)
echo.

:: ----------------------------------------------------------------
:: STEP 5 — Start the RAG web server
:: ----------------------------------------------------------------
echo [5/5] Starting Local RAG Studio web server...
set "PROJECT_DIR=E:\ARYAN\NIC_clean\rag-project"
set "PYTHON_EXE=E:\ARYAN\ollama_mcp_rag\.venv\Scripts\python.exe"
set "WEB_APP=%PROJECT_DIR%\web_app.py"

if not exist "%PYTHON_EXE%" (
    echo       ERROR — Python venv not found at %PYTHON_EXE%
    echo       Please run: python -m venv E:\ARYAN\ollama_mcp_rag\.venv
    echo       Then: pip install -r requirements.txt
    pause
    exit /b 1
)

if not exist "%WEB_APP%" (
    echo       ERROR — web_app.py not found at %WEB_APP%
    pause
    exit /b 1
)

echo       Starting server on http://127.0.0.1:8000 ...
echo       Waiting 4 seconds for server to initialise...

:: Launch the server in a new window so it stays visible for logs
start "RAG Studio Server" /D "%PROJECT_DIR%" "%PYTHON_EXE%" "%WEB_APP%"

timeout /t 4 /nobreak >NUL

:: ----------------------------------------------------------------
:: Open browser
:: ----------------------------------------------------------------
echo.
echo ============================================================
echo   All systems ready. Opening browser...
echo ============================================================
echo.
echo   Web UI  : http://127.0.0.1:8000
echo   Server  : Running in the "RAG Studio Server" window
echo   Ollama  : http://localhost:11434
echo.
echo   To stop : Close the "RAG Studio Server" window
echo ============================================================
echo.

start "" "http://127.0.0.1:8000"

:: Keep this launcher window open so the user can read any messages
echo Press any key to close this launcher window...
pause >NUL
