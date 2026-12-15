package org.dualmind.loopbackqa

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID
import java.util.concurrent.Executors

class LoopbackBrowserQaModule : Module() {
  private val callbackCheck = LoopbackCallbackQaCheck()
  private val visibleBrowser = LoopbackVisibleBrowser()
  private val session = LoopbackBrowserQa.Session()
  private val callbackLock = Any()
  private val callbackWorker = Executors.newSingleThreadExecutor()
  private var callback: CallbackOperation? = null
  private var destroyed = false

  private class CallbackOperation(val id: String, val ticket: LoopbackCallbackQaCheck.Ticket) {
    var running = false
  }

  private fun cancelCallback(operation: CallbackOperation) {
    try { callbackCheck.cancel(operation.ticket) }
    finally { if (callback === operation) callback = null }
  }

  private fun requireQa() {
    check(appContext.reactContext?.packageName == "com.danemadsen.maid.qa") {
      "Loopback browser fixture is Android QA only"
    }
  }

  override fun definition() = ModuleDefinition {
    Name("DualMindLoopbackBrowserQA")

    AsyncFunction("verifyRs256Fixture") { modulus: String, exponent: String, data: String, signature: String ->
      requireQa()
      ChatGptPlanRsaVerifier.verifyHex(modulus, exponent, data, signature)
    }

    AsyncFunction("start") {
      requireQa()
      session.start(20_000).toString()
    }

    AsyncFunction("finish") {
      requireQa()
      session.finish()
    }

    AsyncFunction("startVisible") { id: String, promise: Promise ->
      requireQa()
      visibleBrowser.start(appContext.currentActivity, id) { promise.resolve(it) }
    }

    AsyncFunction("observeVisible") { id: String, promise: Promise ->
      requireQa()
      visibleBrowser.observe(id) { promise.resolve(it) }
    }

    AsyncFunction("finishVisible") { id: String, promise: Promise ->
      requireQa()
      visibleBrowser.finish(id) { promise.resolve(it) }
    }

    AsyncFunction("cancelVisible") { id: String ->
      requireQa()
      visibleBrowser.cancel(id)
    }

    AsyncFunction("reserveCallbackCheck") {
      requireQa()
      synchronized(callbackLock) {
        if (destroyed || callback != null) null
        else callbackCheck.reserve()?.let {
          CallbackOperation(UUID.randomUUID().toString(), it).also { operation -> callback = operation }.id
        }
      }
    }

    AsyncFunction("runCallbackCheck") { id: String, promise: Promise ->
      requireQa()
      synchronized(callbackLock) {
        val operation = callback
        if (destroyed || operation == null || operation.id != id || operation.running) {
          promise.resolve(false)
        } else {
          operation.running = true
          // Do not block the Expo module queue used by cancellation.
          callbackWorker.execute {
            val passed = runCatching { callbackCheck.run(operation.ticket) }.getOrDefault(false)
            val publish = synchronized(callbackLock) {
              val current = !destroyed && callback === operation
              if (callback === operation) callback = null
              current
            }
            promise.resolve(publish && passed)
          }
        }
      }
    }

    AsyncFunction("cancelCallbackCheck") { id: String ->
      requireQa()
      synchronized(callbackLock) {
        val operation = callback
        if (operation == null || operation.id != id) false
        else {
          cancelCallback(operation)
          true
        }
      }
    }

    OnDestroy {
      visibleBrowser.destroy()
      synchronized(callbackLock) {
        destroyed = true
        callback = null
        runCatching { callbackCheck.close() }
        callbackWorker.shutdown()
      }
      runCatching { session.close() }
    }
  }
}
