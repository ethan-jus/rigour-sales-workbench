import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('prepare_ios', Path(__file__).with_name('prepare-ios-toolchain.py'))
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


class ToolchainPatchTest(unittest.TestCase):
    def test_patch_preserves_newlines_and_surrounding_settings_and_is_idempotent(self):
        for old, new in [(prepare.LINKER_OLD, prepare.LINKER_NEW), (prepare.PODS_OLD, prepare.PODS_NEW)]:
            for newline in ['\n', '\r\n']:
                original = ('before' + newline + old + newline + 'after').encode()
                expected = ('before' + newline + new.replace('\n', newline) + newline + 'after').encode()
                result = prepare.patched_bytes(original, old, new)
                self.assertEqual(result, expected)
                self.assertEqual(prepare.patched_bytes(result, old, new), result)

    def test_unknown_or_ambiguous_vendor_code_is_not_patched(self):
        for original in [b'unknown', (prepare.LINKER_OLD * 2).encode()]:
            with self.assertRaises(RuntimeError):
                prepare.patched_bytes(original, prepare.LINKER_OLD, prepare.LINKER_NEW)


if __name__ == '__main__':
    unittest.main()
