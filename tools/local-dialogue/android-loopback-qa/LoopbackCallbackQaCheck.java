import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

// Synthetic Android QA only: no browser, OAuth provider, tokens, or network beyond loopback.
final class LoopbackCallbackQaCheck implements AutoCloseable {
    static final class Ticket {
        private Ticket() {}
    }

    private final LoopbackCallbackLease lease = new LoopbackCallbackLease();
    private Ticket pending;
    private LoopbackCallbackLease.Handle active;
    private boolean destroyed;

    // Reserve without opening the socket so cancellation can win before scheduled work starts.
    synchronized Ticket reserve() {
        if (destroyed || pending != null) return null;
        pending = new Ticket();
        return pending;
    }

    synchronized boolean cancel(Ticket ticket) throws IOException {
        if (ticket == null || ticket != pending) return false;
        final LoopbackCallbackLease.Handle handle = active;
        pending = null;
        active = null;
        if (handle != null) {
            try { lease.cancel(handle); }
            catch (IOException | RuntimeException error) {
                destroyed = true;
                throw error;
            }
        }
        return true;
    }

    boolean run() throws IOException, InterruptedException {
        final Ticket ticket = reserve();
        return ticket != null && run(ticket);
    }

    boolean run(Ticket ticket) throws IOException, InterruptedException {
        String state = UUID.randomUUID().toString();
        String expected = "state=" + state + "&code=dualmind-qa";
        final LoopbackCallbackLease.Handle handle;
        synchronized (this) {
            if (ticket == null || ticket != pending || active != null || destroyed) return false;
            try {
                handle = lease.start(7000, uri -> expected.equals(uri.getRawQuery()));
                active = handle;
            } catch (IOException | RuntimeException error) {
                pending = null;
                throw error;
            }
        }
        try {
            int port = handle.port;
            if (!request(port, "state=invalid&code=dualmind-qa").startsWith("HTTP/1.1 400")
                    || !lease.isListening(handle) || lease.take(handle) != null) return false;
            String response = request(port, expected);
            if (!response.startsWith("HTTP/1.1 200") || response.contains(expected)) return false;
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(1);
            while (lease.isListening(handle) && deadline - System.nanoTime() > 0) Thread.sleep(5);
            if (lease.isListening(handle)) return false;
            URI accepted = lease.take(handle);
            return accepted != null && accepted.getPort() == port
                    && expected.equals(accepted.getRawQuery()) && lease.take(handle) == null;
        } finally {
            cancel(ticket);
        }
    }

    private static String request(int port, String query) throws IOException {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress("127.0.0.1", port), 1500);
            socket.setSoTimeout(1500);
            String request = "GET /auth/callback?" + query + " HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\n\r\n";
            socket.getOutputStream().write(request.getBytes(StandardCharsets.US_ASCII));
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            for (int i = 0; i < 512; i++) {
                int value = socket.getInputStream().read();
                if (value < 0) return new String(bytes.toByteArray(), StandardCharsets.US_ASCII);
                bytes.write(value);
            }
            return "";
        }
    }

    @Override public synchronized void close() throws IOException {
        destroyed = true;
        pending = null;
        active = null;
        lease.close();
    }
}
