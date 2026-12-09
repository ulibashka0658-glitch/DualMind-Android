import java.io.IOException;
import java.net.URI;
import java.util.Objects;
import java.util.function.Predicate;

// Ownership for the synthetic QA listener. Validators must not block or call back into this class.
final class LoopbackCallbackLease implements AutoCloseable {
    static final class Handle {
        final int port;
        private Handle(int port) { this.port = port; }
    }

    private Handle owner;
    private LoopbackCallbackListener listener;
    private boolean destroyed;

    synchronized Handle start(int lifetimeMs, Predicate<URI> validate) throws IOException {
        if (destroyed || owner != null) throw new IllegalStateException("Callback session unavailable");
        listener = new LoopbackCallbackListener(lifetimeMs, Objects.requireNonNull(validate));
        owner = new Handle(listener.port());
        return owner;
    }

    synchronized boolean isListening(Handle handle) {
        return handle != null && handle == owner && listener.isListening();
    }

    synchronized URI take(Handle handle) {
        return handle != null && handle == owner ? listener.take() : null;
    }

    synchronized boolean cancel(Handle handle) throws IOException {
        if (handle == null || handle != owner) return false;
        release();
        return true;
    }

    private void release() throws IOException {
        final LoopbackCallbackListener current = listener;
        listener = null;
        owner = null;
        if (current != null) {
            try { current.close(); }
            catch (IOException | RuntimeException error) {
                // Refuse to start another listener after cleanup could not be verified.
                destroyed = true;
                throw error;
            }
        }
    }

    @Override public synchronized void close() throws IOException {
        destroyed = true;
        release();
    }
}
