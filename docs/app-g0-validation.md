# G0 验证记录

## 2026-12-03 工具链更新

用户确认沿用 HBuilderX 5.38.2026113003，VDOM 保持不变。5.38 已修复旧 `-ld64` 链接和 Pod deployment target 问题；检查脚本新增兼容模拟器选择及架构缓存核对。当前编译、模拟器与发布边界见 [外勤里程和采集恢复验收](qa/fieldwork-mileage-20261203.md)。以下 5.26 记录保留为历史证据。

## 2026-12-02：iOS 本地编译工具链修复

本轮仅开发与编译验证，按用户要求留待后续统一发布；未上传 TestFlight/App Store，未替换下载包，未改发布版本号。

- 环境：HBuilderX **5.26.2026091802 / VDOM** 保持不变，Xcode 27.2，CocoaPods 1.17.0（Homebrew 安装；自带独立 Ruby，未改 macOS 系统 Ruby）。
- 原生插件链接根因：HBuilderX 自动向 Xcode 27 传入 `-ld64`，完整日志为 `ld: library 'd64' not found`。兼容修复仅在 Xcode 27 及以上取消该旧参数；旧 Xcode 保留原行为。参考 [Apple Xcode 27 链接器变更](https://developer.apple.com/documentation/xcode-release-notes/xcode-27-release-notes)。
- 地图依赖根因：生成的 Pods 工程保留 iOS 9 最低版本，而当前 SDK 最低支持 iOS 15。生成的 `post_install` 现在将依赖最低版本提高至对应插件声明的版本；不会降低依赖自身更高的要求。本项目地图插件原已声明 iOS 15，未升级地图 SDK。
- 可复用修复：`python3 scripts/prepare-ios-toolchain.py`。脚本仅支持已核验的 HBuilderX 版本，先验证两处插件内容，再备份和修改；重复执行不重复修改。原文件位于 `~/.cache/rigour-app-toolchain/hbuilderx-5.26-xcode27-backups/`，需要回退时将对应备份恢复至 HBuilderX 的 `plugins/uts-development-ios/dependences/buildFramework/` 原路径。重装 HBuilderX 后需重新核对并执行；升级工具时不要盲目沿用此补丁。
- 验证：`python3 scripts/test-prepare-ios-toolchain.py` 两项测试通过，覆盖幂等、换行保留和未知版本内容拒绝修改；`pnpm app:g0:check:ios` 于北京时间 **16:36:49** 正常退出（0），钥匙串、定位、录音、打开链接、高德地图原生插件及页面均通过本地模拟器目标编译。完整日志：`outputs/ios-toolchain-20261202/ios-compile-passed.log`。
- 验证边界：本轮未做 iPhone 真机运行、地图/定位/录音验收，也未生成或发布正式 IPA。模拟器编译通过不代表这些运行能力已验收。

以下保留 G0 阶段历史记录。

日期：2026-10-13，工具链跟进于 2026-10-14。分支：`codex/sales-app-three-platform-g0`。本轮仅本地开发，未部署、未改变临时打卡、未调用业务生产接口。

## 当前结果

| 检查 | 结果 | 能证明什么 |
|---|---|---|
| HBuilderX 安装/导入 | 5.26.2026091802 ARM64，`app/` 已导入 | 本机已有官方稳定版工具和新工程 |
| Web 开发编译 | 通过，VDOM / 样式隔离 2.0 | 工程可生成浏览器预览 |
| Web 本地发行构建 | 通过，账号手机号前置已解除 | 已生成 `app/unpackage/dist/build/web`，仅本地导出，未托管发布 |
| Android 编译 | 通过，日志确认编译为 Android class | 页面/服务通过 Kotlin 目标编译；未生成签名 APK |
| Android 真机滚动修复 | 2026-10-14，小米 M2007J22C / Android 12 / MIUI 14 | 标准基座已安装，新文件已同步；用户确认设备检查页能完整上下滑动，访问录音列表及前后台事件并返回顶部。不代表定位或录音验收通过 |
| iOS 目标编译 | 通过，`app-service.js` / `app-config.js` 已生成 | iOS VDOM 目标资源编译通过；不是 Xcode 链接/IPA/真机验收 |
| iOS 模拟器原生首页 | iOS 17 / iPhone 15 Pro 标准基座显示成功 | 通过 `simctl` 安装及资源同步显示首页；Device Hub 自动触控未得到页面跳转回执，不能宣称交互/录音通过 |
| HarmonyOS 原生编译 | 通过，收到编译及运行包制作成功回执 | DevEco Studio 26.0.0.851 / API 26 已生成本地未签名 HAP；不代表真机发行包通过 |
| HarmonyOS 模拟器原生页面 | HarmonyOS 7.0.0 / RigourG0 显示成功 | HAP 已安装，`com.rigour.workbench` 首页及设备检查页实际渲染；定位/录音交互和麦克风/GPS 尚未验收 |
| 录音/定位 API 模拟测试 | 11 项通过 | 状态顺序、失败重试、快速重进会话隔离等应用逻辑；不证明麦克风或 GPS 工作 |
| Playwright 浏览器检查 | Chrome 与 WebKit 各通过 | 390×844：首页、页面跳转、刷新、返回、无横向溢出、原生能力门禁、无 JS 异常及外部请求 |
| Web 发行版 Playwright | 两引擎功能检查通过；零外部请求检查未通过 | 导航、能力门禁、刷新、返回正常；框架 CSS 各请求一次外部阴影图片，未发现统计接口请求 |
| 真机 / 两小时后台录音 | 尚未执行 | 不将 UI 计时或模拟器结果当作连续录音证据 |

第一次 Android 编译定位到了 UTS 局部函数前向引用错误；调整声明顺序后通过。iOS 编译提示全局标签选择器不受支持，已移除后重编通过。

2026-10-14 Android 真机反馈设备检查页在“停止并保存到本机”附近截断，无法滑动。首页和设备检查页的裸 `scroll-y` 在 Android Kotlin 产物中均为 `"scroll-y" to ""`；将两页统一改为官方推荐的 `direction="vertical"`，保留原有 `flex: 1` 布局。重新编译后的两页 DEX 已生成，HBuilderX 显示同步成功并进入设备检查页，用户随后明确确认“可以完整上下滑动”。此结果验证本次修复有效；未反编译真实运行时断言空串的底层布尔转换机制，也未将页面滚动验收扩大为定位/后台录音验收。参考：[DCloud scroll-view](https://doc.dcloud.net.cn/uni-app-x/component/scroll-view.html)。

HBuilderX 的失败/缺插件场景也可能退出码为 0，因此 `scripts/app-g0.mjs` 除检查退出码外，还要求本机编译器的成功回执。鸿蒙还必须出现“运行包制作成功”，只有页面编译成功不能判定 HAP 构建通过。14 项本地假 CLI 检查通过，覆盖缺回执、非零退出码和其他目标兼容性；这些检查不代替真实构建。

## 复现命令

```bash
pnpm install --frozen-lockfile
pnpm app:g0:test
pnpm app:g0:web
pnpm app:g0:check:android
pnpm app:g0:check:ios
pnpm app:g0:check:harmony
```

Web 开发服务器本次为 `http://localhost:5173/`，后续以运行输出为准。浏览器检查使用本机 Playwright 1.62.1、已安装 Chrome 与 WebKit，分别执行首页 → 设备检查 → 定位/录音按钮 → 刷新 → 返回；检查没有离开 loopback 的网络请求。截图保存在未提交的 `outputs/app-g0/`。

发行版使用 `cli publish web --project <app目录>` 本地导出后，在 `http://127.0.0.1:8791/` 验证。新编译器在未配置时会默认启用 uni统计，已在 `manifest.json` 显式设置 `uniStatistics.enable: false` 后重构建；日志不再显示启用统计，发行文件未命中指定统计域名/接收器签名。浏览器静置后仍会请求框架 CSS 的 `https://cdn1000.dcloud.net.cn/img/shadow-grey.png`，这是外部视觉资源，不代表统计开启，也不能把此构建描述为完全无外部依赖。完整报告见忽略产物 `outputs/app-g0/release-browser-report.md` / `.json`。

## Xcode 27 模拟器兼容性

用户已自行完成 Xcode 许可与首次设置，`xcodebuild -version` 返回 Xcode 27.0（27A266a），`simctl` 已可用。剩下的问题与许可无关：

- HBuilderX 5.26 普通运行入口仍调用 `open -a Simulator`；本机 Xcode 27 提供的是 `/Applications/Xcode.app/Contents/Applications/DeviceHub.app`，该旧名称启动失败。
- 标准基座 `uniappx-launcher/base/Pandora_simulator.app` 的主二进制是 x86_64；本机 iOS 26.5 runtime 只有 arm64。不能靠“编译成功”略过这个安装架构限制。
- 改用本机已有的 iOS 17 runtime（同时支持 x86_64 / arm64），以 `simctl` 安装、启动 `io.dcloud.uniappx` 标准基座。参照本机 DCloud launcher/automator 的同步流程，将 `app/unpackage/dist/dev/app-ios/` 内容复制到基座沙盒 `Documents/uni-app-x/apps/__UNI__uniappx/www/`；在 `apps/.debug/.reset` 写入 `HBuilderX`，向 `apps/.debug/.debug/.debug` 写入 `<root cmd="restart"></root>` 刷新指令。没有修改 HBuilderX/Xcode 安装文件或项目 AppID。
- 首页已实际渲染，截图为 `outputs/app-g0/ios-native-home.png`。本轮 Device Hub 的自动点击/拖动未收到导航结果，因此只记录原生首页渲染，不把尝试点击当作交互验收；没有采集麦克风或真实位置。

工具依据：[Apple Device Hub](https://developer.apple.com/documentation/xcode/device-hub)、[DCloud 模拟器架构要求](https://uniapp.dcloud.net.cn/tutorial/run/installSimulator)。5.31 当前为 Alpha，本轮未为此替换稳定编译器，也未删除现有模拟器。

## 下一步实际前置

1. DCloud 登录、AppID `__UNI__EE5460C` 和手机号绑定已完成并通过本地发行检查；不再要求重复处理。没有借用示例 AppID、没有云打包上传源码。
2. Xcode 许可已由用户处理。iOS 继续完成交互及自定义原生包验证，记录好上面的工具兼容限制。
3. DevEco Studio 26.0.0.851 已安装，官方 SHA-256、华为签名及 Apple 公证检查通过。用户已完成 IDE 首次许可，并明确授权接受本次模拟器两项协议；镜像安装、HAP 构建、模拟器启动和原生首页显示均已完成。首次启动时版本查询超时导致的“版本过低”提示在正常重启 HBuilderX 后解除，没有修改工具二进制。复现步骤及日志见 [鸿蒙工具链记录](app-g0-harmony-setup.md)；下一步仍需真机签名和设备能力验证。
4. 准备 Android、iPhone、纯 HarmonyOS 真机，检查标准基座与自定义包的实际原生配置。基座可录音不等于正式包具备后台能力。
5. 确认平台 DEV 的 OAuth 公共客户端、回调、员工身份及规则，按合同接入，只在明确测试环境生成拜访。

G0 仍为**进行中**。后台原生服务/音频会话、录制中持久分段、异常恢复和可恢复上传尚未交付，不进入内部销售试用阶段。
