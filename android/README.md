# 奶coo APP · Android 公版

版本 `0.6.0-beta.31`（101），应用标识 `net.tina.milkcoo.publicapp`，支持 Android 9 及以上。2027-01-02 更新了公版原生前端，沿用奶coo的图标、眨眼动画及文字对话协议。此客户端独立安装，连接运行在 Cortico 上的奶coo APP World 6。旧应用及原有数据保持独立。

## 连接

1. 在电脑启用奶coo APP World。为本机文字通道配置 HTTPS 入口，使用手机信任的证书。
2. 在 World 的「连接手机」面板生成一次性配对码。手机端输入 HTTPS 地址和 8 位数字。地址可以包含反向代理路径前缀，不能包含用户名、密码、查询参数或片段。
3. 点「连接我的 World」。在应用内轻触小人可看到眨眼动画，写好消息后点「发送」。送达未确认时可重试同一条消息，或点提示放弃重试。不会自动重发。
4. 「连接」可移除本机配对。要让服务端凭据失效，在电脑的 World 面板撤销连接。重新配对会建立新的会话。

## 数据范围

- 安卓权限清单仅声明 `android.permission.INTERNET`。只连接用户指定的 HTTPS 地址，拒绝跟随重定向。查看源码时交给系统浏览器打开公开项目。
- 采用 `tina-mobile/1` 的配对、健康检查、文字发送和会话同步接口。协议中的 `device_id` 是每次配对新生成的随机 UUID。发送时提交用户输入的文字、消息编号、创建时间及会话编号。同步时携带会话编号和游标。
- 本机用 Android Keystore 保护配对凭据。聊天视图在内存中保留最近 120 条消息，草稿和待确认消息随进程结束丢失。服务端保存了已收到的对话。离开应用后停止发起新轮询，已提交的请求可继续完成。
- 桌宠位于应用内。公版不携带 Core 或 Bot，也没有设备采集、悬浮或自动更新功能。

## 从源码构建

需要 JDK 17、Android SDK Platform 35、Build Tools 34.0.0、Python 3 和 Bash。设置 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT`。在本目录运行以下命令。

```sh
bash build.sh
```

默认输出 `out/MilkCoo-0.6.0-beta.31-public-unsigned.apk`。脚本只编译 `src/`、`res/`、`assets/` 和清单，不下载依赖，不访问开发者的签名材料。安装自行构建的版本时，需要自行签名。

## 回归检查

- 用 Node.js 24、JDK 17 和 OpenSSL 运行 `JSON_JAR=/path/to/json-20240303.jar node test/integration.mjs`。这里的 JSON 库为 `org.json:json:20240303`，仅测试时使用。脚本启动本仓库的 World、模拟 Core 的回信、创建临时本机 HTTPS 入口，核对一次性配对、消息去重和回信同步。临时证书和测试数据在结束时清理。
- 构建 APK 后可运行 `bash test/activity.sh`。将 `ROBO_CLASSPATH` 指向 JUnit 4.13.2、Robolectric 4.16.1 和相应 JVM 依赖组成的类路径，包含 AndroidX 测试依赖及 Android 15 的 android-all-instrumented。将 `ROBO_SDK_DIR` 指向含 API 31、35 的 Robolectric 离线依赖目录。测试使用 APK 的实际资源，覆盖初始画面、无效配对拦截、断线时禁止发送和对话页。
- 测试用例和临时输出均不进入 APK。

## 许可

© 2027 rtmhjx。Android 公版以 [GNU AGPL 第 3 版](assets/LICENSE.txt)（`AGPL-3.0-only`）提供。[本版对应源码](https://github.com/rtmhjx/cortico-world-milkcoo-app/tree/v6.0.0/android)也可从应用的「源码与许可」进入。
