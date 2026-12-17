import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.TimeUnit;

// Synthetic browser QA only. No OAuth code, tokens, external requests or Android wiring.
final class LoopbackBrowserQa implements AutoCloseable {
    // Shared by the JVM smoke test and Android QA dispatcher.
    static final class StartBudget {
        private final long cutoffMillis;

        StartBudget(long requestedAtMillis) {
            cutoffMillis = requestedAtMillis + 20_000L;
        }

        long cutoffMillis() { return cutoffMillis; }
        long remainingMillis(long nowMillis) { return Math.max(0L, cutoffMillis - nowMillis); }
        boolean expired(long nowMillis) { return remainingMillis(nowMillis) == 0L; }
    }

    private static final int MAX_BYTES = 4096, MAX_REQUESTS = 12;
    private static final String PAGE_START = "<!doctype html><html lang=\"en\"><head>"
            + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
            + "<title>DualMind QA</title><style>"
            + "body{font:18px system-ui,sans-serif;background:#141821;color:#f8fafc;margin:24px}"
            + "a{display:flex;align-items:center;justify-content:center;min-height:56px;padding:0 16px;"
            + "max-width:28rem;border-radius:12px;background:#dbeafe;color:#172554;font-weight:bold}"
            + "</style></head><body>";
    private final ServerSocket server = new ServerSocket();
    private final Object lifecycle = new Object();
    private Socket active;
    private boolean closing, didReturn, delivered;
    private long acceptedAtNanos;
    private boolean closedAfterDeliveredReturn;
    private long listenerClosedAtNanos;
    private final boolean closeAfterReturn;
    private final String state, host;
    private final long deadline;
    private final Thread worker;

    LoopbackBrowserQa(int lifetimeMs) throws IOException {
        this(lifetimeMs, false);
    }

    private final java.util.function.LongSupplier now;

    LoopbackBrowserQa(int lifetimeMs, boolean closeAfterReturn) throws IOException {
        this(deadlineFrom(lifetimeMs), closeAfterReturn, System::nanoTime);
    }

    private static long deadlineFrom(int lifetimeMs) {
        if (lifetimeMs < 1 || lifetimeMs > 20000) throw new IllegalArgumentException("Invalid lifetime");
        return System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(lifetimeMs);
    }

    LoopbackBrowserQa(long cutoffNanos, boolean closeAfterReturn, java.util.function.LongSupplier now) throws IOException {
        this.closeAfterReturn = closeAfterReturn;
        this.now = now;
        this.deadline = cutoffNanos;
        remaining(deadline);
        byte[] random = new byte[16];
        new SecureRandom().nextBytes(random);
        StringBuilder key = new StringBuilder(32);
        for (byte value : random) {
            key.append(Character.forDigit((value & 255) >>> 4, 16));
            key.append(Character.forDigit(value & 15, 16));
        }
        state = key.toString();
        try { server.bind(new InetSocketAddress(InetAddress.getByAddress(new byte[]{127,0,0,1}), 0), 4); }
        catch (IOException e) { server.close(); throw e; }
        host = "127.0.0.1:" + server.getLocalPort();
        worker = new Thread(this::serve, "dualmind-browser-fixture");
        worker.setDaemon(true);
        worker.start();
    }

    URI start() { return URI.create("http://" + host + "/qa-start/" + state); }
    boolean returned() { synchronized (lifecycle) { return didReturn; } }
    boolean completedReturn() { synchronized (lifecycle) { return delivered && server.isClosed() && active == null; } }
    long completedReturnAtNanos() { synchronized (lifecycle) { return closedAfterDeliveredReturn && completedReturn() ? acceptedAtNanos : 0L; } }
    void stop() throws IOException { stopSockets(); }
    boolean hasActiveConnection() { synchronized (lifecycle) { return active != null; } }
    boolean isClosed() { return server.isClosed(); }
    long listenerClosedAtNanos() { synchronized (lifecycle) { return listenerClosedAtNanos; } }

    // Owns one result until it is collected, even if the listener has expired.
    static final class Session implements AutoCloseable {
        private LoopbackBrowserQa fixture;
        private boolean destroyed;

        synchronized URI start(int lifetimeMs) throws IOException {
            if (destroyed || fixture != null) throw new IllegalStateException("Browser check unavailable");
            LoopbackBrowserQa opened = new LoopbackBrowserQa(lifetimeMs, true);
            try {
                URI url = opened.start();
                fixture = opened;
                return url;
            } catch (RuntimeException error) {
                try { opened.close(); } catch (IOException cleanup) { error.addSuppressed(cleanup); }
                throw error;
            }
        }

        synchronized boolean finish() throws IOException {
            if (destroyed) throw new IllegalStateException("Browser check destroyed");
            LoopbackBrowserQa existing = fixture;
            fixture = null;
            if (existing == null) return false;
            existing.close();
            return existing.completedReturn();
        }

        @Override public synchronized void close() throws IOException {
            destroyed = true;
            LoopbackBrowserQa existing = fixture;
            fixture = null;
            if (existing != null) existing.close();
        }
    }

    private int remaining(long end) throws SocketTimeoutException {
        long left = end - now.getAsLong();
        if (left <= 0) throw new SocketTimeoutException();
        return (int) Math.max(1, TimeUnit.NANOSECONDS.toMillis(left));
    }

    private void serve() {
        try {
            for (int i = 0; i < MAX_REQUESTS; i++) {
                server.setSoTimeout(remaining(deadline));
                try (Socket socket = server.accept()) {
                    synchronized (lifecycle) {
                        if (closing) return;
                        active = socket;
                    }
                    try { handle(socket); } catch (IOException ignored) { /* Test client left. */ }
                    finally { synchronized (lifecycle) { active = null; } }
                }
                if (closeAfterReturn && returned()) {
                    synchronized (lifecycle) {
                        if (delivered && !closing) {
                            stopSockets();
                            closedAfterDeliveredReturn = true;
                        }
                    }
                    break;
                }
            }
        } catch (IOException ignored) { /* Closed or expired. */ }
        finally { try { stopSockets(); } catch (IOException ignored) {} }
    }

    private void handle(Socket socket) throws IOException {
        long cutoff = Math.min(deadline, now.getAsLong() + TimeUnit.SECONDS.toNanos(2));
        InputStream input = new BufferedInputStream(socket.getInputStream());
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        int tail = 0;
        while (data.size() < MAX_BYTES) {
            socket.setSoTimeout(remaining(cutoff));
            int value = input.read();
            if (value < 0 || value > 127) return;
            data.write(value);
            tail = (tail << 8) | value;
            if (tail == 0x0d0a0d0a) break;
        }
        if (tail != 0x0d0a0d0a) return;
        String[] lines = new String(data.toByteArray(), StandardCharsets.US_ASCII).split("\\r\\n");
        int hosts = 0;
        for (int i = 1; i < lines.length; i++) {
            if (lines[i].regionMatches(true, 0, "Host:", 0, 5)) {
                if (!host.equals(lines[i].substring(5).trim())) { reply(socket, false, "Not accepted"); return; }
                hosts++;
            }
        }
        if (hosts != 1) { reply(socket, false, "Not accepted"); return; }
        if (lines[0].equals("GET /qa-start/" + state + " HTTP/1.1") && !returned()) {
            reply(socket, true, PAGE_START + "<h1>DualMind QA</h1><p>Local browser test. No account is used.</p>"
                    + "<a href=\"/auth/callback?qa_state=" + state + "\">Return to test</a></body></html>");
        } else if (lines[0].equals("GET /auth/callback?qa_state=" + state + " HTTP/1.1")
                && acceptReturn()) {
            reply(socket, true, PAGE_START + "<h1>Return received. Go back to DualMind QA.</h1></body></html>");
            synchronized (lifecycle) { delivered = true; }
        } else {
            reply(socket, false, "Not accepted");
        }
    }

    private boolean acceptReturn() {
        synchronized (lifecycle) {
            long observed = now.getAsLong();
            if (closing || didReturn || deadline - observed <= 0) return false;
            acceptedAtNanos = observed;
            didReturn = true;
            return true;
        }
    }

    private void stopSockets() throws IOException {
        synchronized (lifecycle) {
            closing = true;
            try {
                if (!server.isClosed()) {
                    server.close();
                    listenerClosedAtNanos = now.getAsLong();
                }
            } finally { if (active != null) active.close(); }
        }
    }

    private static void reply(Socket socket, boolean ok, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.US_ASCII);
        String headers = "HTTP/1.1 " + (ok ? "200 OK" : "400 Bad Request")
                + "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer"
                + "\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
                + "\r\nContent-Type: text/html; charset=us-ascii\r\nConnection: close\r\nContent-Length: "
                + bytes.length + "\r\n\r\n";
        OutputStream output = socket.getOutputStream();
        output.write(headers.getBytes(StandardCharsets.US_ASCII));
        output.write(bytes);
        output.flush();
    }

    @Override public void close() throws IOException {
        stopSockets();
        try { worker.join(2200); }
        catch (InterruptedException error) { Thread.currentThread().interrupt(); throw new IOException(error); }
        if (worker.isAlive()) throw new IOException("Fixture worker did not stop");
    }
}
