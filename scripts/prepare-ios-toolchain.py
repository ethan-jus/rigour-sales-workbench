#!/usr/bin/env python3
"""Check the pinned local iOS toolchain and refresh mismatched simulator caches; never publish."""
import argparse
import hashlib
import os
from pathlib import Path
import plistlib
import subprocess
import shutil
import time


LINKER_OLD = "if ((0, tools_1.xcodeVersionBigThan)(const_1.xcode_15_0_0) == true) {"
LINKER_NEW = "if ((0, tools_1.xcodeVersionBigThan)(const_1.xcode_15_0_0) == true && !(0, tools_1.xcodeVersionBigThan)('27.0.0')) {"
PODS_OLD = "            config.build_settings['MACH_O_TYPE'] = \"staticlib\""
PODS_NEW = """            minimum = Gem::Version.new('${targetVersion}')
            current = Gem::Version.new(config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] || '${targetVersion}')
            config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = minimum.to_s if current < minimum
""" + PODS_OLD


def patched_bytes(original, old, new):
    newline = '\r\n' if b'\r\n' in original else '\n'
    before = old.replace('\n', newline).encode()
    after = new.replace('\n', newline).encode()
    if original.count(after) == 1:
        return original
    if original.count(before) != 1:
        raise RuntimeError('HBuilderX 插件内容与已验证版本不同，未修改；请重新核对工具链。')
    return original.replace(before, after, 1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--simulator-arch', choices=['x86_64', 'arm64'])
    args = parser.parse_args()
    cli = Path(os.environ.get('HBUILDERX_CLI', '/Applications/HBuilderX.app/Contents/MacOS/cli'))
    contents = cli.parent.parent
    version = plistlib.loads((contents / 'Info.plist').read_bytes())['CFBundleShortVersionString']
    xcode = subprocess.check_output(['xcodebuild', '-version'], text=True).splitlines()[0]
    pod = subprocess.check_output(['bash', '--login', '-c', 'pod --version'], text=True).strip()
    print(f'HBuilderX {version}; {xcode}; CocoaPods {pod}')
    root = contents / 'HBuilderX/plugins/uts-development-ios/dependences/buildFramework'
    if version == '5.38.2026113003':
        # 5.38 removed ld64 and aligns pod deployment targets itself. Its extracted
        # framework cache is still keyed only by version, not simulator architecture.
        cache = root / 'template/xcode_uts_template_x/dependencies/simulator'
        binary = cache / 'DCloudUTSExtAPI.framework/DCloudUTSExtAPI'
        if args.simulator_arch and binary.exists():
            architectures = subprocess.check_output(['lipo', '-archs', str(binary)], text=True).split()
            if args.simulator_arch not in architectures:
                backup = Path.home() / '.cache/rigour-app-toolchain' / ('ios-5.38-' + str(time.time_ns()))
                backup.mkdir(parents=True)
                shutil.move(str(cache), str(backup / 'frameworks'))
                project_cache = Path(__file__).resolve().parents[1] / 'app/unpackage/cache/uts_standard_simulator'
                if project_cache.exists(): shutil.move(str(project_cache), str(backup / 'plugins'))
                print(f'模拟器架构切换为 {args.simulator_arch}；旧缓存已备份至 {backup}')
        print('5.38 官方链接与 CocoaPods 修复已包含，无需应用 5.26 补丁。')
        return
    if int(xcode.split()[1].split('.')[0]) < 27:
        print('Xcode < 27，无需此兼容修复。')
        return
    if version != '5.26.2026091802':
        raise RuntimeError('仅适用于项目已验证的 HBuilderX 5.26.2026091802。')
    changes = []
    for name, old, new in [('xcode_buildsetting.js', LINKER_OLD, LINKER_NEW), ('cocoapods.js', PODS_OLD, PODS_NEW)]:
        path = root / name
        original = path.read_bytes()
        changes.append((path, original, patched_bytes(original, old, new)))
    backup = Path.home() / '.cache/rigour-app-toolchain/hbuilderx-5.26-xcode27-backups'
    for path, original, updated in changes:
        if original == updated:
            print(f'已就绪：{path.name}')
            continue
        backup.mkdir(parents=True, exist_ok=True)
        saved = backup / (path.name + '.' + hashlib.sha256(original).hexdigest()[:12] + '.bak')
        if not saved.exists():
            saved.write_bytes(original)
        path.write_bytes(updated)
        print(f'已修复：{path.name}；原文件备份：{saved}')


if __name__ == '__main__':
    main()
