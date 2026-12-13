import java.util.concurrent.atomic.AtomicLong;

final class LoopbackTabVisibilitySmoke {
    private static final int NAVIGATION_STARTED = 1;
    private static final int TAB_SHOWN = 5;
    private static final int TAB_HIDDEN = 6;

    private static void require(boolean valid) {
        if (!valid) throw new AssertionError("Unexpected QA browser visibility result");
    }

    public static void main(String[] args) {
        AtomicLong clock = new AtomicLong(100);
        try (LoopbackTabVisibility normal = new LoopbackTabVisibility(clock::get, 150)) {
            require(!normal.onDispatchResult(true));
            require(!normal.onNavigationEvent(NAVIGATION_STARTED));
            require(!normal.onNavigationEvent(TAB_HIDDEN));
            require(normal.onNavigationEvent(TAB_SHOWN));
            require(!normal.onNavigationEvent(TAB_SHOWN));
            require(!normal.onDispatchResult(true));
        }
        try (LoopbackTabVisibility early = new LoopbackTabVisibility(clock::get, 150)) {
            require(!early.onNavigationEvent(TAB_SHOWN));
            require(early.onDispatchResult(true));
            require(!early.onNavigationEvent(TAB_SHOWN));
        }
        try (LoopbackTabVisibility refused = new LoopbackTabVisibility(clock::get, 150)) {
            require(!refused.onNavigationEvent(TAB_SHOWN));
            require(!refused.onDispatchResult(false));
            require(!refused.onDispatchResult(true));
            require(!refused.onNavigationEvent(TAB_SHOWN));
        }
        LoopbackTabVisibility canceled = new LoopbackTabVisibility(clock::get, 150);
        require(!canceled.onDispatchResult(true));
        canceled.close();
        try (LoopbackTabVisibility fresh = new LoopbackTabVisibility(clock::get, 150)) {
            require(!fresh.onDispatchResult(true));
            require(!canceled.onNavigationEvent(TAB_SHOWN));
            require(!fresh.onNavigationEvent(TAB_HIDDEN));
            require(fresh.onNavigationEvent(TAB_SHOWN));
        }
        try (LoopbackTabVisibility expired = new LoopbackTabVisibility(clock::get, 150)) {
            clock.set(149);
            require(!expired.onNavigationEvent(TAB_SHOWN));
            clock.set(150);
            require(!expired.onDispatchResult(true));
            require(!expired.onNavigationEvent(TAB_SHOWN));
        }
        try (LoopbackTabVisibility expired = new LoopbackTabVisibility(clock::get, 151)) {
            require(!expired.onDispatchResult(true));
            clock.set(151);
            require(!expired.onNavigationEvent(TAB_SHOWN));
        }
        System.out.println("PASS: JVM QA requires both dispatch and tab visibility within the same attempt");
    }
}
