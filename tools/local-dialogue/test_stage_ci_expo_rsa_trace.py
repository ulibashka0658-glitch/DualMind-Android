from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from stage_ci_expo_rsa_trace import EXPECTED, SOURCE, stage

ENV = {**EXPECTED, "DUALMIND_CI_ANDROID_RSA_EXPO": "1", "DUALMIND_CI_EXPO_CONTINUITY": "1"}
APP = """package com.danemadsen.maid.qa

class MainApplication : Application() {
  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
  }
}
"""


class StageRsaTraceTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.target = self.root / SOURCE
        self.target.parent.mkdir(parents=True)
        self.target.write_text(APP)

    def test_installs_exact_observer_before_react_and_rejects_repeated_staging(self):
        stage(self.root, ENV)
        result = self.target.read_text()
        self.assertLess(result.index("super.onCreate()"), result.index("ReactMarker.addListener"))
        self.assertLess(result.index("ReactMarker.addListener"), result.index("loadReactNative(this)"))
        self.assertIn('RUN_JS_BUNDLE_START -> "bundle-start"', result)
        self.assertIn('RUN_JS_BUNDLE_END -> "bundle-end"', result)
        with self.assertRaisesRegex(ValueError, "Unrecognized"):
            stage(self.root, ENV)
        self.assertEqual(self.target.read_text(), result)

    def test_skips_other_profiles_without_touching_generated_app(self):
        for key, value in [("DUALMIND_CI_ANDROID_RSA_EXPO", "0"), ("DUALMIND_ANDROID_QA", "0"),
                           ("GITHUB_REF", "refs/heads/main"), ("GITHUB_EVENT_NAME", "pull_request"),
                           ("DUALMIND_CI_ANDROID_RSA", "1"), ("DUALMIND_CI_EXPO_BUTTON", "1")]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "isolated RSA Expo QA"):
                stage(self.root, {**ENV, key: value})
            self.assertEqual(self.target.read_text(), APP)

    def test_declines_production_package_or_unknown_template(self):
        for source in [APP.replace("package com.danemadsen.maid.qa", "package com.danemadsen.maid"),
                       APP.replace("super.onCreate()", "otherBootstrap()")]:
            self.target.write_text(source)
            with self.assertRaisesRegex(ValueError, "Unrecognized"):
                stage(self.root, ENV)
            self.assertEqual(self.target.read_text(), source)
