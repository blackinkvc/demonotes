@echo off
rem ===========================================================================
rem  Demonotes 网页版 —— 双击这个文件就能用（Windows）
rem
rem  做的事和 macOS 那个「启动网页版.command」一样：
rem    找 node -> 检查是不是已经在跑 -> 打开浏览器 -> 起服务。
rem
rem  和安装版的区别：没有内置浏览器外壳，界面就是普通网页
rem  （刷新、缩放、F12 都正常），而且不用安装 —— 拷一个文件夹就能跑。
rem
rem  想换端口 / 数据目录，在启动前设环境变量：
rem    set DEMONOTES_APP_PORT=7700
rem    set DEMONOTES_PREVIEW_PORT=7701
rem    set DEMONOTES_HOME=D:\demonotes-data
rem
rem  注意：这个文件要存成 UTF-8（不带 BOM）。带 BOM 的话 cmd 会把第一行读成
rem  乱码，窗口里每条命令都会被回显出来（看着像「脚本坏了」）。
rem ===========================================================================

chcp 65001 >nul
setlocal enabledelayedexpansion
title Demonotes 网页版
cd /d "%~dp0"

if "%DEMONOTES_APP_PORT%"=="" (set "APP_PORT=7700") else (set "APP_PORT=%DEMONOTES_APP_PORT%")
if "%DEMONOTES_PREVIEW_PORT%"=="" (set "PREVIEW_PORT=7701") else (set "PREVIEW_PORT=%DEMONOTES_PREVIEW_PORT%")
set "URL=http://localhost:%APP_PORT%"

echo.
echo   Demonotes 网页版
echo   --------------------------------------------
echo.

rem --------------------------------------------------------------- 1. 找 node
rem 先找文件夹里自带的（这样一个目录拷给别人就能跑），再问 PATH，最后看默认安装位置。
set "NODE_BIN="
if exist "%~dp0runtime\node\node.exe" set "NODE_BIN=%~dp0runtime\node\node.exe"
if not defined NODE_BIN if exist "%~dp0node\node.exe" set "NODE_BIN=%~dp0node\node.exe"
if not defined NODE_BIN (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE_BIN=node"
)
if not defined NODE_BIN if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"

if not defined NODE_BIN (
  echo   !! 没找到 node，起不来。
  echo.
  echo      这个网页版是靠 node 跑的（它要读你磁盘上的文件、监听改动）。
  echo      三种办法，挑一个：
  echo.
  echo      1^) 装 node：https://nodejs.org  选 LTS，装完再双击这个文件
  echo      2^) 已经有 node 但不在 PATH：把 node.exe 的完整路径写进本文件第 1 节
  echo      3^) 完全不想装：把 node 的整个文件夹放到
  echo         %~dp0runtime\node\
  echo         让它长成 ...\runtime\node\node.exe 就行
  echo.
  pause
  exit /b 1
)

rem 「文件在」不等于「能跑」。这一步真的执行一下，跑不起来就换下一个候选。
rem 光判断 exists 的话，一个半装的 node 会让后面报一堆看不懂的错。
rem （macOS 那边更常见：Homebrew 升级 icu4c 后 node 一跑就 Library not loaded。）
rem
rem 而且「第一次」不一定成功：从网上下载的 zip 解压出来的 exe 带着 Mark-of-the-Web，
rem 系统或杀软会先把它整个扫一遍，扫描期间执行可能直接失败。给它三次机会，
rem 别一枪不中就判定「这个 node 跑不起来」——那会把自带的 node 判死。
set "NODE_VER="
if defined NODE_BIN (
  for /l %%i in (1,1,3) do (
    if not defined NODE_VER (
      for /f "delims=" %%v in ('"%NODE_BIN%" -v 2^>nul') do set "NODE_VER=%%v"
    )
    if not defined NODE_VER ping -n 2 127.0.0.1 >nul
  )
)
if not defined NODE_VER (
  if defined NODE_BIN echo   !! 找到了 node 但它跑不起来：%NODE_BIN%
  echo      装个新的：https://nodejs.org
  echo.
  pause
  exit /b 1
)
echo   node    %NODE_BIN%  (%NODE_VER%)

rem v18 是底线（代码用了较新的语法）。取主版本号比大小。
set "NODE_MAJOR=%NODE_VER:~1%"
for /f "tokens=1 delims=." %%a in ("%NODE_MAJOR%") do set "NODE_MAJOR=%%a"

rem 万一 -v 的输出不是 vX.Y.Z（某些包装脚本会往里加东西），
rem 下面那行 `if %NODE_MAJOR% LSS 18` 会变成语法错，报 "LSS was unexpected at this time"——
rem 这正是本脚本最想避免的那种看不懂的报错。所以先确认是纯数字，
rem 不是就跳过版本检查，让后面真正的错误自己说话。
set "IS_NUM=1"
if "%NODE_MAJOR%"=="" set "IS_NUM=0"
for /f "delims=0123456789" %%x in ("%NODE_MAJOR%") do set "IS_NUM=0"
if not "%IS_NUM%"=="1" goto :ver_checked

if %NODE_MAJOR% LSS 18 (
  echo.
  echo   !! node %NODE_VER% 太旧了，至少需要 v18。去 https://nodejs.org 装个 LTS。
  echo.
  pause
  exit /b 1
)
:ver_checked

rem --------------------------------------------------------------- 2. 依赖
if not exist "node_modules" (
  echo.
  echo   注意：没有 node_modules，监听会退回系统自带的 fs.watch。
  echo         想要更稳的监听，在这个目录跑一次：npm install
)

rem --------------------------------------------------------------- 3. 已经在跑？
rem 光看端口通不通不够（7700 上可能是别的程序），所以抓 /api/config 的内容：
rem 里面出现 backend 这个词，才算「是 Demonotes 在应答」。
rem 用临时文件 + findstr，避免在批处理里跟引号搏斗。
set "PROBE=%TEMP%\demonotes-probe.json"
if exist "%PROBE%" del "%PROBE%" >nul 2>nul
curl -s --max-time 2 -o "%PROBE%" "%URL%/api/config" >nul 2>nul

set "IS_DN=0"
if exist "%PROBE%" (
  findstr /C:"backend" "%PROBE%" >nul 2>nul
  if not errorlevel 1 set "IS_DN=1"
  del "%PROBE%" >nul 2>nul
)

if "%IS_DN%"=="1" (
  echo   已经在跑了，直接开界面。
  echo   ^(不用开第二个 —— 两个实例会抢同一条版本线。^)
  echo.
  call :open_browser
  exit /b 0
)

rem --------------------------------------------------------------- 4. 起服务
echo.
echo   启动中… 这个窗口要留着，关了服务就停（或者按 Ctrl-C）。
echo.

rem 先开浏览器、再起服务：start 不阻塞，node 毫秒级就绑上端口，
rem 而浏览器从启动到真正发起请求要一秒多 —— 这个顺序不会撞死端口。
rem 反过来（先起服务再等浏览器）就得在这里写轮询，批处理里不值得。
call :open_browser
"%NODE_BIN%" server.js

echo.
echo   已停止。
pause
exit /b 0

rem --------------------------------------------------------------- 子过程
rem 用 Chrome / Edge 的「应用模式」打开：没有地址栏和标签页，看着就是个软件。
rem 都没有就退回系统默认浏览器，功能一样，只是有地址栏。
:open_browser
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app=%URL%
  exit /b 0
)
if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" --app=%URL%
  exit /b 0
)
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --app=%URL%
  exit /b 0
)
if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" --app=%URL%
  exit /b 0
)
start "" %URL%
exit /b 0
