; Extra uninstall steps. Uninstalling tri-agent removes everything it put on
; the machine:
;   %LOCALAPPDATA%\tri-agent\deps  private Node.js/npm, Git, Python, Rust, the
;                                  agent CLIs it installed, and their caches
;                                  (see electron/deps.ts)
;   %APPDATA%\tri-agent            chat history and each agent's sandboxed
;                                  home with its sign-ins. electron-builder
;                                  deletes this (deleteAppDataOnUninstall).
; Tools and CLIs you installed yourself are outside these folders and are
; never touched.
;
; The uninstaller also runs during auto-updates; nothing is removed then.

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; Each agent's sandboxed home links to your real ~\.ssh with a junction.
    ; Remove the links themselves first (RMDir without /r deletes only the
    ; junction), so the recursive delete below can never reach your keys.
    RMDir "$APPDATA\tri-agent\sandbox\claude\.ssh"
    RMDir "$APPDATA\tri-agent\sandbox\opencode\.ssh"
    RMDir "$APPDATA\tri-agent\sandbox\pi\.ssh"

    DetailPrint "Removing tri-agent's tools and agent CLIs..."
    RMDir /r "$LOCALAPPDATA\tri-agent\deps"
    ; Only removed if empty
    RMDir "$LOCALAPPDATA\tri-agent"
  ${endIf}
!macroend
