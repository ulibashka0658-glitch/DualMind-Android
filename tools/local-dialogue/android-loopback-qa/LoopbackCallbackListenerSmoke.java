import java.net.Socket;
import java.net.SocketException;
import java.net.URI;
import java.nio.charset.StandardCharsets;

final class LoopbackCallbackListenerSmoke {
    private static final String VALID = "state=fixture&code=sample%2Btest";

    private static void require(boolean good) {
        if (!good) throw new AssertionError("Callback transport check failed");
    }

    private static void awaitStopped(LoopbackCallbackListener listener) throws Exception {
        long limit = System.nanoTime() + 2_500_000_000L;
        while (listener.isListening() && System.nanoTime() < limit) Thread.sleep(5);
        require(!listener.isListening());
    }

    private static String request(int port, String query) throws Exception {
        try (Socket socket = new Socket("127.0.0.1", port)) {
            socket.setSoTimeout(2500);
            String message = "GET /auth/callback?" + query + " HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\n\r\n";
            socket.getOutputStream().write(message.getBytes(StandardCharsets.US_ASCII));
            return new String(socket.getInputStream().readAllBytes(), StandardCharsets.US_ASCII);
        }
    }

    static void run() throws Exception {
        try (LoopbackCallbackListener listener = new LoopbackCallbackListener(7000,
                uri -> VALID.equals(uri.getRawQuery()))) {
            int port = listener.port();
            require(listener.take() == null);
            require(request(port, "state=wrong&code=sample").startsWith("HTTP/1.1 400"));
            require(listener.isListening() && listener.take() == null);
            String response = request(port, VALID);
            require(response.startsWith("HTTP/1.1 200") && !response.contains("sample%2Btest"));
            awaitStopped(listener);
            URI result = listener.take();
            require(result != null && result.getPort() == port && VALID.equals(result.getRawQuery()));
            require(listener.take() == null);
            try {
                request(port, VALID);
                throw new AssertionError("Listener accepted a replay after closing");
            } catch (SocketException expected) { /* Port is closed. */ }
        }
        try (LoopbackCallbackListener listener = new LoopbackCallbackListener(600, uri -> true)) {
            awaitStopped(listener);
            require(listener.take() == null);
        }
        try (LoopbackCallbackListener listener = new LoopbackCallbackListener(7000, uri -> true);
             Socket socket = new Socket("127.0.0.1", listener.port())) {
            socket.getOutputStream().write("GET /auth/callback?".getBytes(StandardCharsets.US_ASCII));
            listener.close();
            socket.setSoTimeout(1500);
            try { require(socket.getInputStream().read() == -1); }
            catch (SocketException expected) { /* Pending connection reset. */ }
            require(listener.take() == null);
        }
        System.out.println("PASS: loopback callback transport, one-time collection, expiry and cancellation");
    }
}
