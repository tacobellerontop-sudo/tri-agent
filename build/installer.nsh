; Extra uninstall step: remove what tri-agent installed for itself.
;
; tri-agent keeps its private Node.js, the agent CLIs it installed and their
; npm cache in %LOCALAPPDATA%\tri-agent\deps (see electron/deps.ts). Nothing
; outside that folder is touched, so CLIs you installed yourself stay put.
;
; The uninstaller also runs during auto-updates; skip the cleanup then so an
; update doesn't throw away the installed CLIs.

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DetailPrint "Removing tri-agent's dependencies..."
    RMDir /r "$LOCALAPPDATA\tri-agent\deps"
    ; Only removed if empty
    RMDir "$LOCALAPPDATA\tri-agent"
  ${endIf}
!macroend
