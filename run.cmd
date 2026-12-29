@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
set "DIT_EXE=D:\dit\runtime\build\dit-win-x64-jit.exe"
if not exist "%DIT_EXE%" set "DIT_EXE=D:\dit\runtime\distribuild\bin\dit.exe"
if not exist "%DIT_EXE%" set "DIT_EXE=D:\dit\runtime\build\dit-win-x64.exe"
if not exist "%DIT_EXE%" (
    echo [DitTerm] Cannot find dit.exe under D:\dit\runtime
    exit /b 1
)
cd /d "%SCRIPT_DIR%"
"%DIT_EXE%" run main.aardio %*
