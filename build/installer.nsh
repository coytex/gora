; Custom NSIS hooks (electron-builder `nsis.include`).

; The uninstaller runs with $INSTDIR as its working directory (templates/nsis/uninstaller.nsh sets it in un.onInit), so
; `RMDir /r $INSTDIR` empties the folder but cannot remove it, and an empty ...\Programs\Gora is left behind.
; Step out of it, then remove the folder. A plain RMDir (no /r) only deletes an empty directory, so nothing the person
; put there is ever lost.
!macro customUnInstall
  SetOutPath "$TEMP"
  RMDir "$INSTDIR"
!macroend
