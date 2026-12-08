import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Objects;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;

// Standalone callback transport prototype. Not registered in the Android app.
final class LoopbackCallbackListener implements AutoCloseable {
    private static final int MAX_BYTES = 4096;
    private static final int MAX_REQUESTS = 12;
    private final Object lock = new Object();
    private final ServerSocket server;
    private final Thread worker;
    private final long deadline;
    private final Predicate<URI> validate;
    private Socket active;
    private URI pending;
    private boolean closed, canceled;

    // The validator must be nonblocking and must not log, store, or exchange the query.
    LoopbackCallbackListener(int lifetimeMs, Predicate<URI> validate) throws IOException {
        if (lifetimeMs < 1 || lifetimeMs > 180_000) throw new IllegalArgumentException("Invalid lifetime");
        this.validate = Objects.requireNonNull(validate);
        server = new ServerSocket();
        try { server.bind(new InetSocketAddress(InetAddress.getByAddress(new byte[]{127,0,0,1}), 0), 4); }
        catch (IOException error) { server.close(); throw error; }
        deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(lifetimeMs);
        worker = new Thread(this::serve, "dualmind-callback-fixture");
        worker.setDaemon(true);
        worker.start();
    }

    int port() { return server.getLocalPort(); }
    boolean isListening() { return !server.isClosed(); }

    // Collection is one use, after the listener has stopped accepting connections.
    URI take() {
        synchronized (lock) {
            if (!closed || canceled) return null;
            URI result = pending;
            pending = null;
            return result;
        }
    }

    private static int remaining(long end) throws SocketTimeoutException {
        long left = end - System.nanoTime();
        if (left <= 0) throw new SocketTimeoutException();
        return (int) Math.max(1, TimeUnit.NANOSECONDS.toMillis(left));
    }

    private static byte[] readRequest(Socket socket, long until) throws IOException {
        InputStream input = socket.getInputStream();
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        int tail = 0;
        for (int i = 0; i < MAX_BYTES; i++) {
            socket.setSoTimeout(remaining(until));
            int value = input.read();
            if (value < 0) return null;
            buffer.write(value);
            tail = (tail << 8) | value;
            if (tail == 0x0d0a0d0a) return buffer.toByteArray();
        }
        return null;
    }

    private void serve() {
        try {
            for (int i = 0; i < MAX_REQUESTS; i++) {
                server.setSoTimeout(remaining(deadline));
                try (Socket socket = server.accept()) {
                    synchronized (lock) {
                        if (closed) return;
                        active = socket;
                    }
                    try {
                        long cutoff = Math.min(deadline, System.nanoTime() + TimeUnit.SECONDS.toNanos(2));
                        URI received = LoopbackCallbackRequest.parse(readRequest(socket, cutoff), port());
                        if (received != null && validate.test(received)) {
                            synchronized (lock) {
                                if (closed || deadline - System.nanoTime() <= 0) return;
                                pending = received;
                            }
                            reply(socket, true);
                            return;
                        }
                        reply(socket, false);
                    } catch (IOException ignored) { /* Client left; raw request is never logged. */ }
                    finally { synchronized (lock) { active = null; } }
                    synchronized (lock) { if (pending != null) return; }
                }
            }
        } catch (IOException | RuntimeException ignored) {
            // Neither socket failures nor validator failures disclose the raw callback.
        } finally {
            synchronized (lock) { try { stopLocked(); } catch (IOException ignored) {} }
        }
    }

    private static void reply(Socket socket, boolean ok) throws IOException {
        String body = ok ? "Return received." : "Return not accepted.";
        String response = "HTTP/1.1 " + (ok ? "200 OK" : "400 Bad Request")
                + "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n"
                + "Content-Type: text/plain; charset=us-ascii\r\nConnection: close\r\nContent-Length: "
                + body.length() + "\r\n\r\n" + body;
        socket.getOutputStream().write(response.getBytes(StandardCharsets.US_ASCII));
        socket.getOutputStream().flush();
    }

    private void stopLocked() throws IOException {
        closed = true;
        try { server.close(); }
        finally { if (active != null) active.close(); }
    }

    @Override public void close() throws IOException {
        synchronized (lock) {
            canceled = true;
            pending = null;
            stopLocked();
        }
        try { worker.join(2200); }
        catch (InterruptedException error) { Thread.currentThread().interrupt(); throw new IOException(error); }
        if (worker.isAlive()) throw new IOException("Callback worker did not stop");
    }
}
