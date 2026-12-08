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
    private LoopbackCallbackListener active;
    private boolean destroyed;

    boolean run() throws IOException, InterruptedException {
        String state = UUID.randomUUID().toString();
        String expected = "state=" + state + "&code=dualmind-qa";
        final LoopbackCallbackListener listener;
        synchronized (this) {
            if (destroyed || active != null) return false;
            listener = new LoopbackCallbackListener(7000, uri -> expected.equals(uri.getRawQuery()));
            active = listener;
        }
        try {
            int port = listener.port();
            if (!request(port, "state=invalid&code=dualmind-qa").startsWith("HTTP/1.1 400")
                    || !listener.isListening() || listener.take() != null) return false;
            String response = request(port, expected);
            if (!response.startsWith("HTTP/1.1 200") || response.contains(expected)) return false;
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(1);
            while (listener.isListening() && deadline - System.nanoTime() > 0) Thread.sleep(5);
            synchronized (this) {
                if (destroyed || listener.isListening()) return false;
                URI accepted = listener.take();
                return accepted != null && accepted.getPort() == port
                        && expected.equals(accepted.getRawQuery()) && listener.take() == null;
            }
        } finally {
            try { listener.close(); }
            finally { synchronized (this) { if (active == listener) active = null; } }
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

    @Override public void close() throws IOException {
        final LoopbackCallbackListener current;
        synchronized (this) {
            destroyed = true;
            current = active;
        }
        if (current != null) current.close();
    }
}
