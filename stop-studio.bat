@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem 停止统一服务（页面 + API 同端口）
if "%PORT%"=="" set "PORT=4600"

echo ============================================
echo   infinite-creation Studio 停止（端口 %PORT%）
echo ============================================
echo.

powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue; if ($c) { $c | ForEach-Object { Write-Host ('  Stopping port %PORT% (PID ' + $_.OwningProcess + ')'); Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } }; Start-Sleep -Seconds 2; $left = Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue; if ($left) { Write-Host '  [FAILED] port still in use'; exit 1 } else { Write-Host '  [OK] Studio stopped' }"

if errorlevel 1 (
  echo.
  echo 停止失败，可在任务管理器中结束占用 %PORT% 端口的 node.exe
  pause
  exit /b 1
)

echo.
echo 如需重新启动，请运行 start-studio-prod.bat
pause
exit /b 0
