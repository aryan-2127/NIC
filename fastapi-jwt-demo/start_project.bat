@echo off
setlocal
set "PROJECT_DIR=%~dp0"

if not exist "%PROJECT_DIR%.venv\Scripts\python.exe" (
    echo Creating the project virtual environment...
    py -3 -m venv "%PROJECT_DIR%.venv"
    if errorlevel 1 goto setup_failed
)

if not exist "%PROJECT_DIR%.env" (
    if not exist "%PROJECT_DIR%.env.example" (
        echo ERROR: .env.example is missing from the project folder.
        goto setup_failed
    )
    copy /Y "%PROJECT_DIR%.env.example" "%PROJECT_DIR%.env" >nul
    if errorlevel 1 goto setup_failed
    echo Created .env from .env.example.
    echo For anything beyond a local demo, set a private random JWT_SECRET in .env.
)

if not exist "%PROJECT_DIR%.venv\Scripts\uvicorn.exe" (
    echo Installing the Python dependencies...
    "%PROJECT_DIR%.venv\Scripts\python.exe" -m pip install -r "%PROJECT_DIR%requirements.txt"
    if errorlevel 1 goto setup_failed
)

start "App B - port 8002" /D "%PROJECT_DIR%" cmd /k "call ""%PROJECT_DIR%.venv\Scripts\activate.bat"" && python -m uvicorn app_b.main:app --host 0.0.0.0 --port 8002"
start "App A - port 8001" /D "%PROJECT_DIR%" cmd /k "call ""%PROJECT_DIR%.venv\Scripts\activate.bat"" && python -m uvicorn app_a.main:app --host 0.0.0.0 --port 8001"

echo.
echo Both apps have been opened in separate terminal windows.
echo App A: http://localhost:8001/docs
echo App B: http://localhost:8002/docs
echo Keep both app windows open. Press Ctrl+C in each app window to stop it.
echo This launcher window will stay open until you press a key.
pause >nul
exit /b 0

:setup_failed
echo.
echo Setup failed. Read the message above, fix the issue, then run this file again.
echo This window will stay open so you can read the error.
pause
exit /b 1

