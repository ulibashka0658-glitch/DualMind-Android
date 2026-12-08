package org.dualmind.loopbackqa

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class LoopbackBrowserQaModule : Module() {
  private val callbackCheck = LoopbackCallbackQaCheck()
  private val session = LoopbackBrowserQa.Session()

  private fun requireQa() {
    check(appContext.reactContext?.packageName == "com.danemadsen.maid.qa") {
      "Loopback browser fixture is Android QA only"
    }
  }

  override fun definition() = ModuleDefinition {
    Name("DualMindLoopbackBrowserQA")

    AsyncFunction("start") {
      requireQa()
      session.start(20_000).toString()
    }

    AsyncFunction("finish") {
      requireQa()
      session.finish()
    }

    AsyncFunction("checkCallback") {
      requireQa()
      runCatching { callbackCheck.run() }.getOrDefault(false)
    }

    OnDestroy {
      runCatching { callbackCheck.close() }
      runCatching { session.close() }
    }
  }
}
