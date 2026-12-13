@echo off
chcp 65001 >nul
rem 桌面端每次插件安装/更新/修复，pnpm 都会按 lockfile 把 npm 上的旧版（0.4.2）重铺进
rem %USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-whale-widget，把本仓库的改动冲掉。
rem 这个脚本就是把仓库的 0.6.1 重新同步回去；跑完记得重启 DSH Web（assets 改动 Ctrl+F5 即可）。
setlocal
cd /d "%~dp0\.."
node tools\sync-local.mjs
echo.
echo 跑完请重启 DSH Web（宿主代码生效）；页面 Ctrl+F5 刷新前端。
pause
