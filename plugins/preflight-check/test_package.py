"""Verify the packaged entry point using WebODM's plugin import convention."""
import importlib
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from zipfile import ZipFile


class PluginPackageTest(unittest.TestCase):
    def test_zip_exposes_plugin_class(self):
        root = Path(__file__).resolve().parent
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / 'plugin.zip'
            subprocess.run([sys.executable, str(root / 'package.py'), str(archive)], check=True)
            with ZipFile(archive) as package:
                self.assertIsNone(package.testzip())
                package.extractall(Path(tmp) / 'plugins')

            # WebODM imports plugins.<directory> and accesses its Plugin attribute.
            (Path(tmp) / 'plugins' / '__init__.py').write_text('', encoding='utf-8')
            app = types.ModuleType('app')
            plugin_api = types.ModuleType('app.plugins')
            plugin_api.PluginBase = type('PluginBase', (), {})
            old_app = sys.modules.get('app')
            old_api = sys.modules.get('app.plugins')
            sys.modules['app'] = app
            sys.modules['app.plugins'] = plugin_api
            sys.path.insert(0, tmp)
            try:
                module = importlib.import_module('plugins.preflight-check')
                plugin = module.Plugin()
                self.assertIsInstance(plugin, plugin_api.PluginBase)
                self.assertEqual(plugin.include_js_files(), ['build/preflight.js'])
            finally:
                sys.path.remove(tmp)
                for key in ('plugins.preflight-check.plugin', 'plugins.preflight-check', 'plugins'):
                    sys.modules.pop(key, None)
                for key, value in (('app', old_app), ('app.plugins', old_api)):
                    if value is None:
                        sys.modules.pop(key, None)
                    else:
                        sys.modules[key] = value


if __name__ == '__main__':
    unittest.main()
