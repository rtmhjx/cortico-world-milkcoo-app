# 手机安装模板与 `src/world.mjs`

手机通道、客户端模板和 Android 的授权可以分别启用。没有安装模板时，已安装的客户端仍可直连。连接地址使用手机可达的主机地址和 `worlds.milkcoo-app.port`。直连密钥由部署持有人提供。`tokenSecret` 配置的是密钥名，默认 `MILKCOO_APP_TOKEN`。

手机安装包属于本机可选文件。`npm pack` 的发布清单只包含面板、指南和说明，放回本机的 APK、IPA 与客户端源码压缩包不会被再次打包。

## 已核对的 0.6.0-beta.1 模板

| 模板文件 | Android 清单版本 | 用途 |
| --- | --- | --- |
| `CooDock-0.6.0-beta.1-companion-debug.apk` | `0.6.0-dev.15`，`versionCode 71` | 连接远端主线，支持世界聊天和设备能力桥 |
| `CooDock-0.6.0-beta.1-workbench-debug.apk` | `0.6.0-dev.15-workbench`，`versionCode 71` | 另含可选的本机 Core、World 和共同记忆适配 |

两份历史模板的应用标识均为 `net.tina.coodock`，使用同一调试证书，预设了统计服务地址。文件名中的版本来自 World 发布包。安装前请核对 Android 的应用标识、版本和证书。通用模板没有个人配对数据。从本机下载的专属包包含连接信息，只供自己的设备使用。

这两个版本支持原生轮询和首回执。语音或媒体的「已受理」只代表设备接单。只有主机和客户端双方支持播放效果回报时，才能收到后续的完成、中断或错误。`screen`、`camera` 读取已共享画面。`capture` 申请新的一帧，仍需要手机上活动中的共享会话和相应授权。

iOS 沿用 0.2.2 测试材料。苹果连接码供匹配的 iOS 客户端使用。
