# cortico-world-milkcoo-app 许可范围

本库仅覆盖 CooDock World 中取得完整授权的新增部分。`src/vendor/`、`client/` 中的独立客户端、安装模板、外部服务和第三方素材沿用各自条款。详见[第三方声明](THIRD_PARTY_NOTICES.md)。4.2.0 收录两份 v95 通用 Android 模板。World 的双许可范围保持不变，客户端及嵌入组件仍按各自声明处理。

## 从哪一版开始

[变更前的源码快照](https://github.com/rtmhjx/cortico-world-milkcoo-app/tree/50170411f5e9f544f2a6be212e425a742631cc6b)用于区分既有材料和增量。[版本清单](licensing.json)记录各组件的起点和旧版许可摘要。表中版本是本仓的候选版本，发布状态以实际发行记录为准。

| 组件 | 变更前的 MIT 版本 | 首个采用本政策的版本 |
|---|---|---|
| [cortico-world-milkcoo-app](./package.json) | `0.6.0-beta.1` | `0.6.0-beta.2` |

## 如何使用

- **公共许可**。新增代码的公共路径为 GNU AGPL 第 3 版。个人、组织和企业均可依约使用和收费，无需额外购买许可。分发时按许可保留声明、标明改动并履行对应源码义务。修改程序后供用户通过网络交互时，应向这些用户显著提供免费获取该运行版本对应源码的方式。仅运行未修改的软件无需公开自己的业务数据。
- **商业选择**。`(AGPL-3.0-only OR LicenseRef-rtmhjx-Commercial)` 表示可选择 AGPL，或对具备完整授权的部分另签书面协议。没有另签协议时，商业选项不授予额外权利。每个包的 `LICENSES/LicenseRef-rtmhjx-Commercial.txt` 说明范围。请向 [@rtmhjx](https://github.com/rtmhjx) 标明组件、版本、目标文件和需要的权利。企业支持、托管和定制服务可以单独约定。
- **保留原权利**。已经取得的 MIT 授权继续有效，原有代码即使被复制到新版本也保留声明。各包的 `LICENSES/MIT.txt` 保存原文。第三方、混合来源和未获商业再授权的部分按其自身条款处理。商标、模型、素材、用户数据和第三方服务须分别获得所需权利。
- **签约前复核**。核对权利主体、版本和每个交付文件的来源，确认自有权利、[贡献者许可](CLA.md)或其他明确书面授权。合同附件逐项列明可授权的路径、提交或摘要、用途和排除项。对缺少凭据的部分不作授权承诺。使用者无须签署 CLA。

## 维护

在仓库根目录运行 `node scripts/check-licensing.mjs --pack` 核对元数据、旧版声明和各组件 npm 包内的许可文件。该检查只验证分发内容，权属及合同由维护者另行确认。

## English summary

Commercial use under GNU AGPL v3 is allowed. A separate written commercial agreement can cover only specifically identified original changes for which the maintainer has sufficient rights. Existing MIT permissions, external components and third-party notices remain in force. No proprietary license to the whole host application is offered. See the package's `LICENSE` and `LICENSES/` and the [contribution process](CONTRIBUTING.md).
