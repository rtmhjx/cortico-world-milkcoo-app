# 奶coo APP · 公版

[下载 Android 101](https://github.com/rtmhjx/cortico-world-milkcoo-app/releases/download/v6.0.0/MilkCoo-0.6.0-beta.31-public.apk) · [对应源码与构建说明](https://github.com/rtmhjx/cortico-world-milkcoo-app/tree/v6.0.0/android) · [文件和签名摘要](client/android.json)

用 Android 手机向自己的 Cortico 发文字，查看回复，轻触应用里的小人。首次使用需要配对。

| 组件 | 本次发行 |
| --- | --- |
| 电脑端 | `cortico-world-milkcoo-app@6.0.0` · World ID `milkcoo-app` |
| 兼容环境 | Node.js 24+、Cortico 0.3.0 系列、World API 6、Cortico Link 1.0 |
| 手机端 | 奶coo 0.6.0-beta.31 · 101 · `net.tina.milkcoo.publicapp` · Android 9+ |
| 联网 | 手机通过 HTTPS 连接此 World。World 由已有 Core 经 Link 在独立进程中运行 |

本项目由社区维护。发行包提供 App World、配套 WebUI 与 Android 客户端，沿用现有 Core 和部署入口。无需额外安装 CooLink、桌面应用或 Bot 包。奶 CooLink 是另一个独立客户端，使用不同的配对码。

## 首次连接

1. 在 Cortico 的扩展管理中安装并启用 `cortico-world-milkcoo-app`。在该 World 的「连接手机」面板可以下载与 GitHub Release 相同的 APK。
2. World 默认只监听本机回环地址的 17810 端口。配置自己的 HTTPS 域名和受信任证书，反向代理只转发下列四个接口到该端口。不要将 Core 管理控制台放在这个入口下。端口在面板修改后重启 World 生效。
3. 手机填写 HTTPS 地址，例如 `https://chat.example.org`。如使用路径前缀，在反向代理上剥离前缀后再转发。不要把令牌写在 URL 里。
4. 在电脑面板点击「生成配对码」，把 8 位数字输入手机。每个码有效两分钟，仅用一次，连续五次错误后需重新生成。
5. 点击发送，确认电脑端收到事件，并在手机查看回复。新配对成功后旧手机会断开。需要停用时可从电脑面板撤销配对。

## 通信与数据

| 接口 | 内容 |
| --- | --- |
| `POST /v1/pair` | 兑换一次性配对码，绑定本次随机生成的会话标识 |
| `GET /v1/health` | 核对服务标识和协议版本 |
| `POST /v1/messages` | 主动发送文字，同一消息标识重试只入队一次 |
| `GET /v1/feed` | 分页获取当前会话的消息和回复 |

手机只声明联网权限。配对凭据由 Android Keystore 保护，系统备份和明文连接均已关闭。协议使用主动输入的文字、随机会话标识、消息标识、时间和同步游标。没有预设运营者服务器、分析 SDK、后台采集或设备控制入口。接收服务及用户自建代理可以看到正常连接所需的网络信息。

服务端在 World 数据目录的 `milkcoo-public-v6.sqlite` 内持久保存会话授权摘要和对话。Core 按部署策略记录用户主动发送的消息。撤销配对会阻止后续访问，已保存的历史不会因此删除。请保护电脑、WebUI、代理和备份，避免记录鉴权头、配对码及请求正文。

每条输入作为 `milkcoo.text` 外部事件送入 Core。模型使用唯一的 `milkcoo_reply` 工具按原消息标识回复。回执表示入队，手机读取取决于连接状态。

## 从 5.x 升级

这是有兼容性变化的主版本。升级前保留原部署与数据备份。新版本不读取旧配置中的接入凭据，不接管旧数据库，也不提供旧工作台和设备接口。只希望继续使用旧版时，请保留原有部署。手机端更换了应用标识和发行证书，旧应用与资料原样保留。

## 核验及许可

在对应的 GitHub 源码目录中，运行 `npm test`、`npm run check`、`npm run check:licenses` 和 `npm run check:android`。最后一项需要 Android Build Tools，可设置 `ANDROID_BUILD_TOOLS`。下载的 APK 摘要可与 [client/android.json](client/android.json) 对照。

World 自有代码适用 [AGPL-3.0-only](LICENSE) 或另行约定的 [商业许可](LICENSES/LicenseRef-rtmhjx-Commercial.txt)。Android 客户端按 AGPL-3.0-only 提供。详见[许可范围](LICENSING.md)、[第三方声明](THIRD_PARTY_NOTICES.md)和[更新记录](CHANGELOG.md)。
