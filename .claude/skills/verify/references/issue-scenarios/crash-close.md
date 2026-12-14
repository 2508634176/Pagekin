# 页面崩溃后关窗（#1301）

场景在 `scripts/redesign/crash-close-scenarios.mjs`，不调用模型。先写一句未保存的正文，等留存落盘，再让自己起的窗口崩溃或重载，最后核对重新打开后内容接回。

| 场景 | 验证什么 |
|---|---|
| `crash-close-window` | 页面崩溃后点关闭，窗口在 5 秒内关掉，留存没有被删 |
| `crash-close-quit` | 页面崩溃后退出应用，正常退出，不需要强制结束 |
| `crash-close-while-asking` | 正在问要不要关时页面崩溃，再关一次能关掉 |
| `crash-close-after-reload` | 崩溃后重新载入页面，关窗照常由页面答复 |
| `reload-while-asking` | 正在问要不要关时页面重新载入，再关一次能关掉 |

场景另开一个隐藏窗口，让书的窗口关掉后应用仍在运行，才能在主进程里读结果。
