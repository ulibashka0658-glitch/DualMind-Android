import java.io.IOException;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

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

    private static LoopbackCallbackLease.Handle compete(LoopbackCallbackLease lease, CountDownLatch start)
            throws Exception {
        require(start.await(2, TimeUnit.SECONDS));
        try { return lease.start(7000, uri -> false); }
        catch (IllegalStateException busy) { return null; }
    }

    private static void concurrentOwnership() throws Exception {
        ExecutorService threads = Executors.newFixedThreadPool(2);
        try (LoopbackCallbackLease lease = new LoopbackCallbackLease()) {
            CountDownLatch start = new CountDownLatch(1);
            Future<LoopbackCallbackLease.Handle> x = threads.submit(() -> compete(lease, start));
            Future<LoopbackCallbackLease.Handle> y = threads.submit(() -> compete(lease, start));
            start.countDown();
            LoopbackCallbackLease.Handle a = x.get(2, TimeUnit.SECONDS);
            LoopbackCallbackLease.Handle b = y.get(2, TimeUnit.SECONDS);
            require((a == null) != (b == null));
            LoopbackCallbackLease.Handle active = a != null ? a : b;
            CountDownLatch cancel = new CountDownLatch(1);
            Future<Boolean> first = threads.submit(() -> {
                require(cancel.await(2, TimeUnit.SECONDS));
                return lease.cancel(active);
            });
            Future<Boolean> second = threads.submit(() -> {
                require(cancel.await(2, TimeUnit.SECONDS));
                return lease.cancel(active);
            });
            cancel.countDown();
            require(first.get(3, TimeUnit.SECONDS) != second.get(3, TimeUnit.SECONDS));
            LoopbackCallbackLease.Handle retry = lease.start(7000, uri -> false);
            require(!lease.cancel(active) && lease.isListening(retry));
        } finally {
            threads.shutdownNow();
        }
    }

    private static void failedCleanupBlocksRestart() throws Exception {
        AtomicReference<Thread> worker = new AtomicReference<>();
        CountDownLatch validating = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try (LoopbackCallbackLease lease = new LoopbackCallbackLease()) {
            LoopbackCallbackLease.Handle handle = lease.start(7000, uri -> {
                worker.set(Thread.currentThread());
                validating.countDown();
                try { release.await(4, TimeUnit.SECONDS); }
                catch (InterruptedException stopped) { Thread.currentThread().interrupt(); }
                return false;
            });
            try (Socket client = new Socket("127.0.0.1", handle.port)) {
                String request = "GET /auth/callback?state=synthetic HTTP/1.1\r\nHost: 127.0.0.1:"
                        + handle.port + "\r\n\r\n";
                client.getOutputStream().write(request.getBytes(StandardCharsets.US_ASCII));
                require(validating.await(2, TimeUnit.SECONDS));
                Thread.currentThread().interrupt();
                try {
                    lease.cancel(handle);
                    throw new AssertionError("Interrupted socket cleanup reported success");
                } catch (IOException expected) {
                    require(expected.getCause() instanceof InterruptedException);
                } finally {
                    Thread.interrupted();
                    release.countDown();
                }
                final Thread previousWorker = worker.get();
                require(previousWorker != null);
                previousWorker.join(2500);
                require(!previousWorker.isAlive());
                refusesStart(lease);
            } finally {
                release.countDown();
            }
        }
    }

    static void run() throws Exception {
        concurrentOwnership();
        failedCleanupBlocksRestart();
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
        System.out.println("PASS: callback lease identity, stale cancel and collection, duplicate start, expiry, concurrent ownership and failed cleanup");
    }
}
