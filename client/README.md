# 手机安装模板与 `src/world.mjs`

手机通道、客户端模板和 Android 的授权可以分别启用。没有安装模板时，已安装的客户端仍可直连。连接地址使用手机可达的主机地址和 `worlds.milkcoo-app.port`。直连密钥由部署持有人提供。`tokenSecret` 配置的是密钥名，默认 `MILKCOO_APP_TOKEN`。

## Android v96 · World 5.0.0

在主机的 World 总览打开「手机安装与连接指南」。**轻量版**适合只连接电脑的手机，**完整工作台**还可以在 ARM64 手机上运行独立的本地工作台。两款均要求 Android 8.0 或更高版本。系统权限和后台能力取决于手机设置。

| 版本 | Android 版本名 | 未配对的通用模板 |
| --- | --- | --- |
| Companion 轻量版 | `0.6.0-beta.26` | [MilkCoo-0.6.0-beta.26-companion-release.apk](https://github.com/rtmhjx/cortico-world-milkcoo-app/releases/download/v5.0.0/MilkCoo-0.6.0-beta.26-companion-release.apk) |
| Workbench 完整工作台 | `0.6.0-beta.26-workbench` | [MilkCoo-0.6.0-beta.26-workbench-release.apk](https://github.com/rtmhjx/cortico-world-milkcoo-app/releases/download/v5.0.0/MilkCoo-0.6.0-beta.26-workbench-release.apk) |

- 两版均为 `net.tina.milkcoo`、`versionCode 96`，共用历史签名，关闭调试、私有更新及私有工作台服务。客户端不预置个人连接信息和统计服务地址。[版本清单](android.json)列出字节数、SHA-256 及签名证书指纹。
- **从 v95 或更早版本换用奶coo**时会独立安装，旧应用保持原样。首次打开需重新连接和授权。两个 v96 版本会相互覆盖，请选择其中一个。
- **从 npm 安装**会同时取得表中两份通用模板。也可从 GitHub Release 下载后手动直连。安装前请核对文件和证书。若系统报告签名不匹配，请先检查已装版本，保留本地数据。
- **在自己的电脑上打开设备页**后，点击对应版本才会生成专属 APK，写入该连接需要的信息。这份文件的摘要会改变，请勿作为模板、转发或上传。只需要升级电脑端时可以继续使用已配对的手机。
- 已安装的手机可在「添加设备 → 手动直连」填写手机可达的地址和接入密钥。没有可用模板时，直连不受影响。只有本机可访问下载接口，切勿公开管理端口。
- 打开悬浮小人后，向左或向右快速甩动即可收边。轻点或向内拉可展开。资料同步、角色资源和桌宠功能需要相应的宿主服务。

## 维护与核验

Git 只记录模板清单。检出对应标签后，将 GitHub Release 的两个通用 APK 按表中原名放到本目录。用 Node.js 24 在仓库根目录执行 `npm run check:android`、`npm run check:licenses` 和 `npm run test:offline`。构建 npm 包时使用明确的文件名单，排除旧版模板、专属配对包、签名密钥和 iOS 安装材料。分发前请用 Android SDK 的 `apksigner verify --print-certs` 再核对两个文件。

World 只使用当前清单中指定的未配对模板，生成前再次核对字节数和 SHA-256。缺少文件时可从 GitHub 获取对应通用 APK。摘要或长度不符时不会从旧包生成安装文件。许可证范围见[第三方声明](../THIRD_PARTY_NOTICES.md)。

## iOS

iOS 沿用 0.2.2 测试材料。苹果连接码供匹配的 iOS 客户端使用。
