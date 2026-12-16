# 销售工作台 iOS 本地构建

从 0.2.46（256）开始，沿用离线工程时必须嵌入图片插件。使用 HBuilderX 5.38 导出本次 iOS 资源后，在 XcodeGen 配置中保留以下设置。

- 将 `app/unpackage/resources/app-ios/uni_modules/rigour-image/utssdk/app-ios/src` 编入 iOS framework target `unimoduleRigourImage`，最低 iOS 15。目录包含 UTS 导出的 index.swift 和 WorkImageView.swift。
- 该 target 链接同版离线 SDK 的 DCloudUniappRuntime、DCloudUTSFoundation 和 SDWebImage，依赖由主应用统一嵌入。RigourSales 需要嵌入并签名 unimoduleRigourImage。
- 在 macOS 上运行 `node --test scripts/test-app-ios-images.cjs`。Swift 回调测试替换了 UIKit 和下载器，只验证旧结果丢弃、失败通知与释放。
- 导出 IPA 后核对业务包含 WorkImageBindingByJs、原生框架包含对应 ObjC 类且 UUID 匹配 dSYM。真机快速切换客户、拜访、地图、商品页，检查图标、照片和弱网退出后的稳定性。
