; Kotana NSIS 卸载钩子。
;
; 数据原则（见 docs/architecture/0001-runtime-and-data-layout.md）：
; - 程序与数据分离，正式环境数据在 $INSTDIR\data。
; - 卸载默认保留数据，只有用户在卸载向导里勾选「删除应用数据」才清除。
; - 永远不用 RmDir /r "$INSTDIR" 这类递归删除，只按白名单删除数据目录。
; - 升级模式（$UpdateMode = 1）下绝不删除任何数据。

!macro NSIS_HOOK_POSTINSTALL
  ; 首次安装就把数据目录建出来，卸载/升级路径都不必再判断是否存在。
  CreateDirectory "$INSTDIR\data"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode = 1
    ; 升级安装：什么都不删。
  ${ElseIf} $DeleteAppDataCheckboxState = 1
    ; 用户明确选择清除数据：只删这两处白名单目录。
    ; data 里有会话、记忆、任务、运行日志和 WebView2 缓存。
    RmDir /r "$INSTDIR\data"
    ; 早期版本把 WebView2 缓存放在用户数据目录，这里顺手清理残留。
    RmDir /r "$LOCALAPPDATA\com.kotana.runtime"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIf} $DeleteAppDataCheckboxState <> 1
  ${AndIf} ${FileExists} "$INSTDIR\data\*.*"
    ; 保留数据时明确告知位置，避免用户以为数据被一起删掉了。
    MessageBox MB_OK|MB_ICONINFORMATION "Kotana 已卸载，你的数据保留在：$\r$\n$INSTDIR\data$\r$\n$\r$\n如果确认不再需要，可以手动删除这个文件夹。"
  ${EndIf}
!macroend
