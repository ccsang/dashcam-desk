!include "MUI2.nsh"

Unicode True
Name "Dashcam Desk"
OutFile "${OUTPUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\Dashcam Desk"
InstallDirRegKey HKCU "Software\DashcamDesk" "InstallDir"
RequestExecutionLevel user

!define MUI_ICON "${APP_ICON}"
!define MUI_UNICON "${APP_ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\dashcam-desk.exe"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "Dashcam Desk" SecMain
  SetOutPath "$INSTDIR"
  File /r "${APP_SOURCE_DIR}\*.*"

  WriteRegStr HKCU "Software\DashcamDesk" "InstallDir" "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DashcamDesk" "DisplayName" "Dashcam Desk"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DashcamDesk" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DashcamDesk" "Publisher" "ccsang"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DashcamDesk" "DisplayIcon" "$INSTDIR\app-icon.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DashcamDesk" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DashcamDesk" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DashcamDesk" "NoRepair" 1

  CreateDirectory "$SMPROGRAMS\Dashcam Desk"
  CreateShortCut "$SMPROGRAMS\Dashcam Desk\Dashcam Desk.lnk" "$INSTDIR\dashcam-desk.exe" "" "$INSTDIR\app-icon.ico" 0
  CreateShortCut "$SMPROGRAMS\Dashcam Desk\Uninstall Dashcam Desk.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\app-icon.ico" 0
  CreateShortCut "$DESKTOP\Dashcam Desk.lnk" "$INSTDIR\dashcam-desk.exe" "" "$INSTDIR\app-icon.ico" 0
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\Dashcam Desk.lnk"
  Delete "$SMPROGRAMS\Dashcam Desk\Dashcam Desk.lnk"
  Delete "$SMPROGRAMS\Dashcam Desk\Uninstall Dashcam Desk.lnk"
  RMDir "$SMPROGRAMS\Dashcam Desk"

  RMDir /r "$INSTDIR"

  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DashcamDesk"
  DeleteRegKey HKCU "Software\DashcamDesk"
SectionEnd
