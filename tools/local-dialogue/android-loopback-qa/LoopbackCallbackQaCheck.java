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
    private final LoopbackCallbackLease lease = new LoopbackCallbackLease();

    boolean run() throws IOException, InterruptedException {
        String state = UUID.randomUUID().toString();
        String expected = "state=" + state + "&code=dualmind-qa";
        final LoopbackCallbackLease.Handle handle;
        try { handle = lease.start(7000, uri -> expected.equals(uri.getRawQuery())); }
        catch (IllegalStateException unavailable) { return false; }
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
            lease.cancel(handle);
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

    @Override public void close() throws IOException { lease.close(); }
}
