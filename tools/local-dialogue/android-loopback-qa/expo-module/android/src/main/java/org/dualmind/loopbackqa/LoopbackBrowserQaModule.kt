package org.dualmind.loopbackqa

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class LoopbackBrowserQaModule : Module() {
  private val lock = Any()
  private var fixture: LoopbackBrowserQa? = null
  private var destroyed = false

  private fun requireQa() {
    check(appContext.reactContext?.packageName == "com.danemadsen.maid.qa" && !destroyed) {
      "Loopback browser fixture is Android QA only"
    }
  }

  private fun stopLocked() {
    val existing = fixture
    fixture = null
    existing?.close()
  }

  override fun definition() = ModuleDefinition {
    Name("DualMindLoopbackBrowserQA")

    AsyncFunction("start") {
      synchronized(lock) {
        requireQa()
        check(fixture == null) { "A loopback browser check already exists" }
        LoopbackBrowserQa(20_000).let { opened ->
          fixture = opened
          opened.start().toString()
        }
      }
    }

    AsyncFunction("finish") {
      synchronized(lock) {
        requireQa()
        val existing = fixture ?: return@synchronized false
        // close and callback completion share one lifecycle lock inside the server.
        stopLocked()
        existing.returned()
      }
    }

    OnDestroy {
      synchronized(lock) {
        destroyed = true
        runCatching { stopLocked() }
      }
    }
  }
}
