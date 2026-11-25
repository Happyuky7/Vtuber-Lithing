; Vtuber-Lithing NSIS installer hooks (bundle.windows.nsis.installerHooks in tauri.windows.conf.json).
;
; The app keeps its data in %APPDATA%\VtuberLithing (src-tauri/src/app_storage.rs), not in the
; identifier folders Tauri's uninstaller cleans up itself. When the user ticks "Delete the
; application data" in the uninstaller, remove that default folder as well.
;
; Only the default folder is removed. A data or extensions folder the user moved somewhere else in
; Settings (recorded in locations.json) is never touched: it may hold files the user wants to keep,
; and it can be deleted by hand. Same conditions as Tauri's own clean-up: never during an update.

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    RMDir /r "$APPDATA\VtuberLithing"
  ${EndIf}
!macroend
