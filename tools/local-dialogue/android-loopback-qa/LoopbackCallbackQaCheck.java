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
    private boolean destroyed, canceled;

    // Reserve without opening the socket so cancellation can win before scheduled work starts.
    synchronized Ticket reserve() {
        if (destroyed || pending != null) return null;
        canceled = false;
        pending = new Ticket();
        return pending;
    }

    synchronized boolean cancel(Ticket ticket) throws IOException {
        if (!isCurrent(ticket)) return false;
        canceled = true;
        // An in-flight probe may still connect to the numeric port. Publish no new
        // reservation until its finally block has drained all client requests.
        if (active == null) pending = null;
        else stopListener(active);
        return true;
    }

    private synchronized boolean isCurrent(Ticket ticket) {
        return !destroyed && !canceled && ticket != null && pending == ticket;
    }

    private void stopListener(LoopbackCallbackLease.Handle handle) throws IOException {
        try { lease.cancel(handle); }
        catch (IOException | RuntimeException error) {
            destroyed = true;
            throw error;
        }
    }

    private synchronized boolean finish(Ticket ticket) throws IOException {
        if (pending != ticket) return false;
        final boolean publish = isCurrent(ticket);
        try {
            if (active != null) stopListener(active);
        } finally {
            active = null;
            pending = null;
        }
        return publish;
    }

    boolean run() throws IOException, InterruptedException {
        final Ticket ticket = reserve();
        return ticket != null && run(ticket);
    }

    boolean run(Ticket ticket) throws IOException, InterruptedException {
        return run(ticket, () -> {});
    }

    boolean run(Ticket ticket, Runnable beforeValidRequest) throws IOException, InterruptedException {
        String state = UUID.randomUUID().toString();
        String expected = "state=" + state + "&code=dualmind-qa";
        final LoopbackCallbackLease.Handle handle;
        synchronized (this) {
            if (!isCurrent(ticket) || active != null) return false;
            try {
                handle = lease.start(7000, uri -> expected.equals(uri.getRawQuery()));
                active = handle;
            } catch (IOException | RuntimeException error) {
                pending = null;
                throw error;
            }
        }
        boolean successful;
        boolean publish;
        try {
            successful = probe(ticket, handle, expected, beforeValidRequest);
        } finally {
            publish = finish(ticket);
        }
        return publish && successful;
    }

    private boolean probe(Ticket ticket, LoopbackCallbackLease.Handle handle, String expected,
                      Runnable beforeValidRequest) throws IOException, InterruptedException {
        int port = handle.port;
        if (!isCurrent(ticket) || !request(port, "state=invalid&code=dualmind-qa").startsWith("HTTP/1.1 400")
                || !lease.isListening(handle) || lease.take(handle) != null) return false;
        beforeValidRequest.run();
        if (!isCurrent(ticket)) return false;
        String response = request(port, expected);
        if (!response.startsWith("HTTP/1.1 200") || response.contains(expected)) return false;
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(1);
        while (lease.isListening(handle) && deadline - System.nanoTime() > 0) Thread.sleep(5);
        if (lease.isListening(handle)) return false;
        URI accepted = lease.take(handle);
        return accepted != null && accepted.getPort() == port
                && expected.equals(accepted.getRawQuery()) && lease.take(handle) == null;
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
