import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { startDevelopmentBridge } from './app-dev-bridge.mjs';

const project = fileURLToPath(new URL('../app', import.meta.url));
const cli = process.env.HBUILDERX_CLI || '/Applications/HBuilderX.app/Contents/MacOS/cli';
const target = process.argv[2] || 'open';
const targets = ['open', 'web', 'app-android', 'app-ios', 'app-harmony', 'device-android'];
if (!targets.includes(target)) {
  console.error(`支持的目标：${targets.join(', ')}`);
  process.exit(1);
}

async function run(args, requireCompileReceipt = false, requirePackageReceipt = false) {
  await new Promise((resolve, reject) => {
    const child = spawn(cli, args, { stdio: ['inherit', 'pipe', 'pipe'] });
    let output = '';
    for (const [stream, destination] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      stream.on('data', chunk => {
        destination.write(chunk);
        output = (output + chunk.toString()).slice(-65536);
      });
    }
    child.on('error', () => reject(new Error('无法启动 HBuilderX CLI，请安装或设置 HBUILDERX_CLI。')));
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`HBuilderX 退出码：${code}`));
      // HBuilderX 5.26 also exits 0 when a plugin, login or toolchain is missing.
      if (requireCompileReceipt && /编译失败|compilation failed|build failed/i.test(output)) {
        return reject(new Error('发现原生或插件编译失败，不能仅按页面编译成功判定通过。'));
      }
      if (requireCompileReceipt && !/编译成功|compiled successfully/i.test(output)) {
        return reject(new Error('未收到编译成功回执，请检查上方工具链或代码错误。'));
      }
      if (requirePackageReceipt && !/运行包制作成功/.test(output)) {
        return reject(new Error('未收到鸿蒙运行包制作成功回执，请检查上方 .hap 构建错误。'));
      }
      resolve();
    });
  });
}

let bridge;
try {
  await run(['open']);
  await run(['project', 'open', '--path', project]);
  if (target !== 'open') {
    // Development only. Never invoke cloud packaging or upload source code here.
    const args = ['launch', target === 'device-android' ? 'app-android' : target, '--project', project];
    if (target === 'device-android') {
      bridge = await startDevelopmentBridge(process.argv[3]);
      args.push('--deviceId', bridge.deviceId, '--playground', 'custom', '--customType', 'local');
    } else if (target === 'web') args.push('--browser', 'Chrome');
    else args.push('--compile', 'true');
    if (target === 'app-ios') {
      // The current AMap SDK supports x86 simulators. Select a compatible runtime,
      // rather than silently choosing an arm64-only iOS runtime after an Xcode upgrade.
      const inventory = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8' }));
      let architectures = ['x86_64', 'arm64'];
      for (const name of readdirSync(join(project, 'uni_modules'))) {
        const config = join(project, 'uni_modules', name, 'utssdk/app-ios/config.json');
        if (!existsSync(config)) continue;
        const supported = JSON.parse(readFileSync(config, 'utf8')).simulatorArchitectures;
        if (supported) architectures = architectures.filter((arch) => supported.includes(arch));
      }
      const runtimes = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'runtimes', '--json'], { encoding: 'utf8' })).runtimes;
      const compatible = runtimes.filter((runtime) => runtime.isAvailable && runtime.platform === 'iOS'
        && runtime.supportedArchitectures.some((arch) => architectures.includes(arch)));
      const devices = Object.entries(inventory.devices).filter(([runtime]) => compatible.some((item) => item.identifier === runtime))
        .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true })).flatMap(([, rows]) => rows);
      const device = process.argv[3] || devices.find((item) => item.state === 'Booted')?.udid
        || devices.find((item) => item.name.startsWith('iPhone'))?.udid || devices[0]?.udid;
      if (!devices.some((item) => item.udid === device)) throw new Error(`未找到兼容插件架构 ${architectures.join('/')} 的 iOS 模拟器，请在 Xcode 安装对应运行时。`);
      const runtimeId = Object.entries(inventory.devices).find(([, rows]) => rows.some((item) => item.udid === device))[0];
      const runtime = compatible.find((item) => item.identifier === runtimeId);
      const arch = runtime.supportedArchitectures.includes('x86_64') && architectures.includes('x86_64') ? 'x86_64' : 'arm64';
      execFileSync('python3', [fileURLToPath(new URL('./prepare-ios-toolchain.py', import.meta.url)), '--simulator-arch', arch], { stdio: 'inherit' });
      args.push('--iosTarget', 'simulator', '--deviceId', device);
    }
    await run(args, target !== 'web', target === 'app-harmony');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  bridge?.stop();
}
