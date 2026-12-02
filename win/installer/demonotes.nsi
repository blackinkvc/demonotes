; Demonotes —— Windows 安装包（NSIS）
;
; 由 win/make-exe.sh 调用，参数从命令行传进来：
;   VERSION / BUILD_NUM / STAGE / OUTFILE / ICON
;
; 安装出来是这样：
;   <安装目录>\Demonotes.exe          外壳（WebView2）
;   <安装目录>\WebView2Loader.dll     WebView2 加载器
;   <安装目录>\node\node.exe          内置 node —— 用户机器上不需要装 node
;   <安装目录>\app\...                服务端与前端源码
;   数据目录：%USERPROFILE%\.demonotes   （卸载时**不动**，那是用户的版本库）

Unicode true

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

!ifndef VERSION
  !define VERSION "0.9.6"
!endif
!ifndef BUILD_NUM
  !define BUILD_NUM "15"
!endif
!ifndef OUTFILE
  !define OUTFILE "Demonotes-setup.exe"
!endif
!ifndef STAGE
  !error "必须通过 -DSTAGE=<暂存目录> 指定文件来源"
!endif

!define APP_NAME      "Demonotes"
!define APP_PUBLISHER "Demonotes"
!define APP_EXE       "Demonotes.exe"
!define UNINST_KEY    "Software\Microsoft\Windows\CurrentVersion\Uninstall\Demonotes"
!define WV2_CLIENT_ID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

Name "${APP_NAME} ${VERSION}"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\${APP_NAME}"
InstallDirRegKey HKLM "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel admin
SetCompressor /SOLID lzma

VIProductVersion "${VERSION}.${BUILD_NUM}"
VIAddVersionKey "ProductName"     "${APP_NAME}"
VIAddVersionKey "ProductVersion"  "${VERSION}"
VIAddVersionKey "FileVersion"     "${VERSION}.${BUILD_NUM}"
VIAddVersionKey "FileDescription" "${APP_NAME} 安装程序"
VIAddVersionKey "CompanyName"     "${APP_PUBLISHER}"
VIAddVersionKey "LegalCopyright"  "本地运行，数据都在你自己的 .demonotes 目录"

!ifdef ICON
  Icon "${ICON}"
  UninstallIcon "${ICON}"
!endif

; ---------------------------------------------------------------- 界面

!define MUI_ABORTWARNING

!define MUI_WELCOMEPAGE_TITLE "${APP_NAME} ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "这是一个本地工具：它把你的 HTML / Markdown 产出物收成版本线，$\r$\n每次 AI 改完都能看到「改了什么、和上一版差在哪」。$\r$\n$\r$\n所有数据都留在你自己的电脑上（%USERPROFILE%\.demonotes），不联网、不上传。$\r$\n$\r$\n点「下一步」开始安装。"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "现在运行 ${APP_NAME}"
!define MUI_FINISHPAGE_TEXT "${APP_NAME} 已装好。$\r$\n$\r$\n第一次打开会装载版本库，稍等一下。$\r$\n$\r$\n关于图标：它用的是系统自带的 WebView2 内核（Edge 的核），Win11 和大多数 Win10 都自带；如果这台机器上没有，安装程序已经替你装上了。"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

; ---------------------------------------------------------------- WebView2 检测

; WebView2 运行时是「按机器装」或「按用户装」的，两种都可能存在，都要查。
; 装在 32 位视图下（我们的安装程序自己是 32 位，但装的 app 是 x64）。
Function CheckWebView2
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WV2_CLIENT_ID}" "pv"
  ${If} $0 != ""
    Push 1
    Return
  ${EndIf}
  ReadRegStr $0 HKCU "Software\Microsoft\EdgeUpdate\Clients\${WV2_CLIENT_ID}" "pv"
  ${If} $0 != ""
    Push 1
    Return
  ${EndIf}
  Push 0
FunctionEnd

; ---------------------------------------------------------------- 安装

Section "主程序" SecMain
  SectionIn RO

  ; 覆盖安装/升级前先把在跑的实例请出去，否则文件被占用会写不进去
  nsExec::ExecToLog 'taskkill /IM "${APP_EXE}" /F'
  Pop $0

  SetOutPath "$INSTDIR"
  File "${STAGE}\Demonotes\${APP_EXE}"
  File "${STAGE}\Demonotes\WebView2Loader.dll"

  SetOutPath "$INSTDIR\node"
  File "${STAGE}\Demonotes\node\node.exe"

  ; 源码整棵树拷进去。用 File /r 而不是列举文件：源码会持续增加文件，
  ; 列举法每次加文件都得回来改这个脚本，迟早会漏。
  SetOutPath "$INSTDIR\app"
  File /r "${STAGE}\Demonotes\app\*.*"

  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\卸载 ${APP_NAME}.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; 「应用和功能」里那一栏
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName"     "${APP_NAME}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion"  "${VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher"       "${APP_PUBLISHER}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayIcon"     "$INSTDIR\${APP_EXE}"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKLM "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKLM "${UNINST_KEY}" "EstimatedSize" "$0"
SectionEnd

Section "WebView2 运行时（没有才装）" SecWV2
  SectionIn RO

  Call CheckWebView2
  Pop $0
  ${If} $0 == "1"
    DetailPrint "这台机器已经有 WebView2 运行时，跳过。"
  ${Else}
!if /FileExists "${STAGE}\bootstrapper\WebView2Setup.exe"
    SetOutPath "$TEMP\DemonotesSetup"
    File "${STAGE}\bootstrapper\WebView2Setup.exe"
    DetailPrint "没找到 WebView2 运行时，正在安装（约 2MB，需要联网）…"
    ; /silent /install 是微软官方引导程序支持的无界面安装参数
    nsExec::ExecToLog '"$TEMP\DemonotesSetup\WebView2Setup.exe" /silent /install'
    Pop $0
    ${If} $0 != "0"
      MessageBox MB_ICONEXCLAMATION "WebView2 运行时没能自动装上（返回 $0）。$\r$\n$\r$\n${APP_NAME} 仍然可以安装完成，但界面需要它才能显示：$\r$\n首次打开时程序会提示你去下载，装完重开即可。"
    ${EndIf}
    Delete "$TEMP\DemonotesSetup\WebView2Setup.exe"
    RMDir "$TEMP\DemonotesSetup"
!else
    MessageBox MB_ICONEXCLAMATION "打包时没有带上 WebView2 运行时引导程序。$\r$\n$\r$\n${APP_NAME} 仍然可以安装，但界面需要 WebView2 才能显示；首次打开时程序会提示你去下载。"
!endif
  ${EndIf}
SectionEnd

; ---------------------------------------------------------------- 卸载

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /IM "${APP_EXE}" /F'
  Pop $0

  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\卸载 ${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"

  ; 只删程序本体。**绝不碰 %USERPROFILE%\.demonotes** ——
  ; 那是用户的版本库，卸载程序没有资格替人做「要不要留」这个决定。
  RMDir /r "$INSTDIR\node"
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\Demonotes.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKLM "${UNINST_KEY}"
SectionEnd

; ---------------------------------------------------------------- 初始化

Function .onInit
  ; 装在 64 位目录里；如果 NSIS 跑成了 32 位视图就纠正一下
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}
FunctionEnd

Function un.onInit
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}
FunctionEnd
