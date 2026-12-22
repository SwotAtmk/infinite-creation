@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"

rem Studio UI 已并入 Next.js（app\studio）：页面 + API + WebSocket 由同一个 server.js 提供，单端口对外。
rem 默认直接用已有产物启动；产物缺失（首次运行 / 上次以开发模式启动过）时自动补构建；--builder 强制重建。
set "REBUILD=0"
for %%a in (%*) do (
  if "%%a"=="--builder" set "REBUILD=1"
)

rem 统一服务端口（页面与 API 同端口），可用 PORT 环境变量覆盖
if "%PORT%"=="" set "PORT=4600"
rem 长任务（Agent + 多候选渲染）内存峰值较高，避免默认 4GB 堆直接 OOM
set "NODE_OPTIONS=--max-old-space-size=8192"
set "HOST=0.0.0.0"
set "LOG_DIR=%~dp0logs"
set "PROD_LOG=%~dp0logs\studio-prod.log"
set "PROD_ERR_LOG=%~dp0logs\studio-prod.err.log"

if not exist "%LOG_DIR%" mkdir "%LOG_DIR%" >nul 2>&1

echo ============================================
echo   infinite-creation Studio 生产模式（单端口）
echo ============================================
echo.

where node >nul 2>&1
if errorlevel 1 goto :no_node
where pnpm >nul 2>&1
if errorlevel 1 goto :no_pnpm

if "%REBUILD%"=="1" (
  echo [1/3] 构建生产产物（next build）...
  call pnpm build
  if errorlevel 1 goto :build_fail
) else (
  rem 生产启动必须有完整产物（BUILD_ID）。缺产物时 server.js 会在 prepare 阶段直接崩溃，就绪探测只会干等。
  if not exist "%~dp0.next\BUILD_ID" (
    echo [1/3] 未发现生产构建产物（.next/BUILD_ID 缺失），自动执行构建（next build）...
    call pnpm build
    if errorlevel 1 goto :build_fail
  ) else (
    echo [1/3] 跳过构建（已有生产产物；需要强制重建时请加 --builder 参数）
  )
)

rem 构建后仍无产物说明构建异常（成功时必写入 BUILD_ID），提前拦截，避免启动必失败的进程再干等。
if not exist "%~dp0.next\BUILD_ID" (
  echo [错误] 构建后仍未发现生产构建产物（.next/BUILD_ID 缺失）
  goto :fail
)

set "NODE_ENV=production"

echo [2/3] 启动统一服务 !PORT!（生产模式）...
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort !PORT! -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }" >nul 2>&1
if not errorlevel 1 goto :show
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath 'node.exe' -ArgumentList 'server.js' -WorkingDirectory '%~dp0' -RedirectStandardOutput '!PROD_LOG!' -RedirectStandardError '!PROD_ERR_LOG!' -WindowStyle Hidden"
rem HTTP 就绪探测：端口通了不代表服务可用——首个请求还要冷加载路由模块，
rem 期间前端健康检查会超时并显示「主服务连接不上」。必须等 /api/health 真正返回 200。
echo   [等待] 探测 /api/health 就绪（返回 200 才代表页面与接口真正可用）...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p=!PORT!; $d=(Get-Date).AddSeconds(180); $e=0; $last=0; while((Get-Date) -lt $d){ try{ $r=Invoke-WebRequest -UseBasicParsing -Uri ('http://127.0.0.1:'+$p+'/api/health') -TimeoutSec 5; $last=[int]$r.StatusCode; if($last -eq 200){ Write-Host '  [就绪] /api/health 已返回 200，现在打开页面即可正常加载数据'; exit 0 } }catch{ $last=0 }; $e+=2; if($e %% 10 -eq 0){ Write-Host ('  [等待] 已等待 '+$e+'s，/api/health 最后状态码：'+$last+'（超时上限 180s）') }; Start-Sleep -Seconds 2 }; exit 1"
if errorlevel 1 goto :health_timeout
goto :show

:show
echo [3/3] 完成
echo.
echo   Studio（生产模式，页面 + API 同端口）
echo   http://127.0.0.1:!PORT!
echo   局域网：http://[本机内网IP]:!PORT!
echo.
echo   日志
echo   !PROD_LOG!
echo   !PROD_ERR_LOG!
echo.
echo 停止服务请运行 stop-studio.bat
goto :done

:no_node
echo [错误] 未找到 node，请先安装 Node.js 22 或更高版本
goto :fail

:no_pnpm
echo [错误] 未找到 pnpm，请先执行：npm i -g pnpm
goto :fail

:build_fail
echo [错误] 构建失败，请查看上方输出
goto :fail

:health_timeout
echo [错误] /api/health 180 秒内未就绪，请查看 !PROD_ERR_LOG!
goto :fail

:fail
echo.
pause
exit /b 1

:done
pause
exit /b 0
