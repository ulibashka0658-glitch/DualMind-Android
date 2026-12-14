package org.dualmind.loopbackqa;

import android.os.Bundle;
import android.os.SystemClock;
import androidx.browser.customtabs.CustomTabsCallback;

/** One callback per QA Custom Tabs session. */
final class LoopbackAndroidTabVisibility extends CustomTabsCallback implements AutoCloseable {
    private final LoopbackTabVisibility visibility;
    private final long cutoffMillis;
    private boolean pending;
    private final Runnable onVisible;

    LoopbackAndroidTabVisibility(long cutoffMillis) {
        this(cutoffMillis, () -> {});
    }

    LoopbackAndroidTabVisibility(long cutoffMillis, Runnable onVisible) {
        this.onVisible = onVisible;
        this.cutoffMillis = cutoffMillis; // SystemClock.elapsedRealtime() deadline of the original attempt.
        visibility = new LoopbackTabVisibility(SystemClock::elapsedRealtime, cutoffMillis);
    }

    synchronized void recordDispatch(boolean accepted) {
        if (visibility.onDispatchResult(accepted)) markVisible();
        if (!accepted) close();
    }

    @Override public synchronized void onNavigationEvent(int event, Bundle extras) {
        // Only the AndroidX enum is forwarded; ignore extra data supplied by the browser.
        if (visibility.onNavigationEvent(event)) markVisible();
    }

    private void markVisible() {
        pending = true;
        onVisible.run();
    }

    synchronized boolean takeVisibility() {
        if (SystemClock.elapsedRealtime() >= cutoffMillis) close();
        boolean seen = pending;
        pending = false;
        return seen;
    }

    @Override public synchronized void close() {
        pending = false;
        visibility.close();
    }
}
