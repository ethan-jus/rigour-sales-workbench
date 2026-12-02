#!/usr/bin/env python3
"""Apply the local HBuilderX 5.26 compatibility fixes for Xcode 27; never publish."""
import hashlib
import os
from pathlib import Path
import plistlib
import subprocess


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
    cli = Path(os.environ.get('HBUILDERX_CLI', '/Applications/HBuilderX.app/Contents/MacOS/cli'))
    contents = cli.parent.parent
    version = plistlib.loads((contents / 'Info.plist').read_bytes())['CFBundleShortVersionString']
    xcode = subprocess.check_output(['xcodebuild', '-version'], text=True).splitlines()[0]
    pod = subprocess.check_output(['bash', '--login', '-c', 'pod --version'], text=True).strip()
    print(f'HBuilderX {version}; {xcode}; CocoaPods {pod}')
    if int(xcode.split()[1].split('.')[0]) < 27:
        print('Xcode < 27，无需此兼容修复。')
        return
    if version != '5.26.2026091802':
        raise RuntimeError('仅适用于项目已验证的 HBuilderX 5.26.2026091802。')
    root = contents / 'HBuilderX/plugins/uts-development-ios/dependences/buildFramework'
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
