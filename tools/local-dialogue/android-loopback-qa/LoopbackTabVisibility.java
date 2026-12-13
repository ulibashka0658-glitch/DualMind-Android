import java.util.Objects;
import java.util.function.LongSupplier;

/** One instance per QA Custom Tabs session. Never opens a tab or accepts an OAuth return. */
final class LoopbackTabVisibility implements AutoCloseable {
    private static final int TAB_SHOWN = 5; // androidx.browser.customtabs.CustomTabsCallback
    private final LongSupplier elapsedMillis;
    private final long cutoffMillis;
    private boolean dispatched;
    private boolean shown;
    private boolean reported;
    private boolean closed;

    LoopbackTabVisibility(LongSupplier elapsedMillis, long cutoffMillis) {
        this.elapsedMillis = Objects.requireNonNull(elapsedMillis);
        this.cutoffMillis = cutoffMillis; // Same monotonic clock and cutoff as the original QA attempt.
    }

    /** Dispatch acceptance is necessary but does not confirm visibility. */
    synchronized boolean onDispatchResult(boolean accepted) {
        if (!live()) return false;
        if (!accepted) {
            close();
            return false;
        }
        dispatched = true;
        return reportOnce();
    }

    /** Must be called only by this attempt's own session callback. Ignores all but TAB_SHOWN. */
    synchronized boolean onNavigationEvent(int event) {
        if (!live() || event != TAB_SHOWN) return false;
        shown = true;
        return reportOnce();
    }

    private boolean live() {
        if (!closed && elapsedMillis.getAsLong() >= cutoffMillis) close();
        return !closed;
    }

    private boolean reportOnce() {
        if (reported || !dispatched || !shown) return false;
        reported = true;
        return true;
    }

    @Override public synchronized void close() {
        closed = true;
    }
}
