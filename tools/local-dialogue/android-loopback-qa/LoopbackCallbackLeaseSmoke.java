import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;

final class LoopbackCallbackLeaseSmoke {
    private static void require(boolean valid) {
        if (!valid) throw new AssertionError("Callback lease check failed");
    }

    private static String send(int port, String query) throws Exception {
        try (Socket client = new Socket("127.0.0.1", port)) {
            client.setSoTimeout(2000);
            String request = "GET /auth/callback?" + query + " HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\n\r\n";
            client.getOutputStream().write(request.getBytes(StandardCharsets.US_ASCII));
            return new String(client.getInputStream().readAllBytes(), StandardCharsets.US_ASCII);
        }
    }

    private static void refusesStart(LoopbackCallbackLease lease) throws Exception {
        try {
            lease.start(7000, uri -> false);
        } catch (IllegalStateException expected) { return; }
        throw new AssertionError("Second callback listener started");
    }

    static void run() throws Exception {
        try (LoopbackCallbackLease lease = new LoopbackCallbackLease()) {
            LoopbackCallbackLease.Handle a = lease.start(7000, uri -> false);
            refusesStart(lease);
            require(lease.cancel(a) && !lease.cancel(a));
            final String valid = "state=session-b&code=synthetic";
            LoopbackCallbackLease.Handle b = lease.start(7000, uri -> valid.equals(uri.getRawQuery()));
            require(a != b && !lease.cancel(a) && lease.take(a) == null);
            require(send(b.port, "state=session-a&code=synthetic").startsWith("HTTP/1.1 400"));
            require(send(b.port, valid).startsWith("HTTP/1.1 200"));
            long end = System.nanoTime() + 1_000_000_000L;
            URI received = null;
            while (received == null && System.nanoTime() < end) {
                require(lease.take(a) == null);
                received = lease.take(b);
                if (received == null) Thread.sleep(5);
            }
            require(received != null && valid.equals(received.getRawQuery()));
            require(lease.take(b) == null && lease.cancel(b) && !lease.cancel(b));
            lease.close();
            refusesStart(lease);
        }
        try (LoopbackCallbackLease lease = new LoopbackCallbackLease()) {
            LoopbackCallbackLease.Handle expired = lease.start(100, uri -> false);
            long limit = System.nanoTime() + 2_000_000_000L;
            while (lease.isListening(expired) && System.nanoTime() < limit) Thread.sleep(5);
            require(!lease.isListening(expired) && lease.take(expired) == null);
            refusesStart(lease); // Expiry closes the socket; the caller still owns cleanup.
            require(lease.cancel(expired));
            LoopbackCallbackLease.Handle next = lease.start(7000, uri -> false);
            require(!lease.cancel(expired) && lease.isListening(next) && lease.cancel(next));
        }
        System.out.println("PASS: callback lease identity, stale cancel and collection, duplicate start, expiry cleanup and destroy");
    }
}
