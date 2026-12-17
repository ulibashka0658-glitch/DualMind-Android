package org.dualmind.loopbackqa

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.browser.customtabs.CustomTabsServiceConnection
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicLong

/** Main-thread controller for the local QA fixture; never accepts a caller URL. */
internal class LoopbackVisibleBrowser {
  private val main = Handler(Looper.getMainLooper())
  private var current: Attempt? = null
  private var destroyed = false

  private inner class Attempt(
    activity: Activity,
    val id: String,
    val budget: LoopbackBrowserQa.StartBudget,
    val resolve: (Boolean) -> Unit
  ) {
    val cutoff = budget.cutoffMillis()
    val context: Context = activity.applicationContext
    val owner = WeakReference(activity)
    val shownAt = AtomicLong(0)
    val callback = LoopbackAndroidTabVisibility(cutoff) { shownAt.compareAndSet(0, SystemClock.elapsedRealtimeNanos()) }
    var fixture: LoopbackBrowserQa? = null
    var bound = false
    var released = false
    var dispatched = false
    var resolved = false
    val timeout = Runnable {
      if (current === this) {
        release()
        if (!dispatched) current = null
        complete(false)
      }
    }
    val connection = object : CustomTabsServiceConnection() {
      override fun onCustomTabsServiceConnected(name: ComponentName, client: CustomTabsClient) {
        if (current !== this@Attempt || released) return
        val activity = owner.get()
        if (activity == null || activity.isFinishing || activity.isDestroyed ||
          budget.expired(SystemClock.elapsedRealtime())
        ) {
          fail(this@Attempt)
          return
        }
        try {
          val tab = client.newSession(callback) ?: error("No Custom Tabs session")
          if (budget.expired(SystemClock.elapsedRealtime())) {
            fail(this@Attempt)
            return
          }
          val local = LoopbackBrowserQa(cutoff * 1_000_000L, true, SystemClock::elapsedRealtimeNanos)
          fixture = local
          val browserIntent = CustomTabsIntent.Builder(tab).build()
          val uri = Uri.parse(local.start().toString())
          if (budget.expired(SystemClock.elapsedRealtime())) {
            fail(this@Attempt)
            return
          }
          browserIntent.launchUrl(activity, uri)
          dispatched = true
          callback.recordDispatch(true)
          complete(true)
        } catch (_: Exception) {
          fail(this@Attempt)
        }
      }

      override fun onServiceDisconnected(name: ComponentName) {
        if (current === this@Attempt && !released && !dispatched) fail(this@Attempt)
      }
    }

    fun complete(ok: Boolean) {
      if (resolved) return
      resolved = true
      resolve(ok)
    }

    fun release() {
      if (released) return
      released = true
      main.removeCallbacks(timeout)
      callback.close()
      runCatching { fixture?.stop() }
      if (bound) runCatching { context.unbindService(connection) }
      bound = false
    }
  }

  private fun fail(attempt: Attempt) {
    if (current === attempt) current = null
    attempt.release()
    attempt.complete(false)
  }

  fun start(activity: Activity?, id: String, resolve: (Boolean) -> Unit) {
    // Time waiting in the main queue counts toward the same QA attempt budget.
    val budget = LoopbackBrowserQa.StartBudget(SystemClock.elapsedRealtime())
    main.post {
      if (destroyed || current != null || activity == null || activity.isFinishing ||
        activity.isDestroyed || budget.expired(SystemClock.elapsedRealtime()) ||
        !id.matches(Regex("[0-9]{1,16}"))
      ) {
        resolve(false)
        return@post
      }
      val attempt = Attempt(activity, id, budget, resolve)
      current = attempt
      try {
        val provider = CustomTabsClient.getPackageName(attempt.context, null)
        if (provider == null || budget.expired(SystemClock.elapsedRealtime())) {
          fail(attempt)
          return@post
        }
        attempt.bound = CustomTabsClient.bindCustomTabsService(attempt.context, provider, attempt.connection)
        if (attempt.bound) main.postDelayed(attempt.timeout, budget.remainingMillis(SystemClock.elapsedRealtime()))
        else fail(attempt)
      } catch (_: Exception) {
        fail(attempt)
      }
    }
  }

  /** Read the current attempt without releasing it or exposing its callback. */
  fun observe(id: String, resolve: (Map<String, Any?>) -> Unit) {
    main.post {
      val attempt = current?.takeIf { it.id == id }
      val closedAt = attempt?.fixture?.listenerClosedAtNanos()?.takeIf { it != 0L }
      val offsetMs = if (attempt != null && closedAt != null) {
        (closedAt - attempt.cutoff * 1_000_000L) / 1_000_000.0
      } else {
        null
      }
      resolve(mapOf(
        "available" to (attempt?.fixture != null),
        "portClosed" to (closedAt != null),
        "closedOffsetMs" to offsetMs,
      ))
    }
  }

  fun finish(id: String, resolve: (Map<String, Boolean>) -> Unit) {
    main.post {
      val attempt = current?.takeIf { it.id == id }
      if (attempt == null) {
        resolve(mapOf("shown" to false, "returned" to false, "portClosed" to false, "passed" to false))
        return@post
      }
      val shownAt = attempt.shownAt.get()
      val returnedAt = attempt.fixture?.completedReturnAtNanos() ?: 0L
      val closed = attempt.fixture?.isClosed() == true
      fail(attempt)
      resolve(mapOf(
        "shown" to (shownAt != 0L),
        "returned" to (returnedAt != 0L),
        "portClosed" to closed,
        "passed" to (shownAt != 0L && returnedAt != 0L && returnedAt - shownAt >= 0L && closed),
      ))
    }
  }

  fun cancel(id: String) {
    main.post { current?.takeIf { it.id == id }?.let(::fail) }
  }

  fun destroy() {
    main.post {
      destroyed = true
      current?.let(::fail)
    }
  }
}
