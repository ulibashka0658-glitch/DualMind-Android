import java.net.URI;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.net.http.*;
import java.time.Duration;
import java.util.regex.*;

class LoopbackBrowserQaSmoke {
    static void require(boolean good) { if (!good) throw new AssertionError("Browser fixture check failed"); }
    static HttpResponse<String> get(HttpClient http, URI uri) throws Exception {
        return http.send(HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(2)).GET().build(), HttpResponse.BodyHandlers.ofString());
    }
    static void awaitActive(LoopbackBrowserQa qa) throws Exception {
        long until = System.nanoTime() + 1_000_000_000L;
        while (!qa.hasActiveConnection() && System.nanoTime() < until) Thread.sleep(2);
        require(qa.hasActiveConnection());
    }
    static void send(Socket socket, String request) throws Exception {
        socket.getOutputStream().write(request.getBytes(StandardCharsets.US_ASCII));
        socket.getOutputStream().flush();
    }
    static String raw(URI uri, String headers) throws Exception {
        try (Socket socket = new Socket("127.0.0.1", uri.getPort())) {
            socket.setSoTimeout(1500);
            send(socket, "GET " + uri.getRawPath() + "?" + uri.getRawQuery() + " HTTP/1.1\r\n" + headers + "\r\n");
            return new String(socket.getInputStream().readAllBytes(), StandardCharsets.US_ASCII);
        }
    }
    static void refusesStart(LoopbackBrowserQa.Session session) throws Exception {
        try {
            session.start(7000);
            throw new AssertionError("Unexpected second listener");
        } catch (IllegalStateException expected) { /* Refused. */ }
    }
    static void verifySession(HttpClient http) throws Exception {
        try (LoopbackBrowserQa.Session session = new LoopbackBrowserQa.Session()) {
            require(!session.finish());
            URI expired = session.start(1500);
            require(get(http, expired).statusCode() == 200);
            try (Socket partial = new Socket("127.0.0.1", expired.getPort())) {
                send(partial, "GET /auth/callback?");
                partial.setSoTimeout(3500);
                require(partial.getInputStream().read() == -1);
            }
            refusesStart(session);
            require(!session.finish() && !session.finish());

            URI retry = session.start(7000);
            require(!retry.getPath().equals(expired.getPath()));
            refusesStart(session);
            HttpResponse<String> page = get(http, retry);
            Matcher link = Pattern.compile("href=\"([^\"]+)\"").matcher(page.body());
            require(page.statusCode() == 200 && link.find());
            require(get(http, retry.resolve(link.group(1))).statusCode() == 200);
            require(session.finish() && !session.finish());

            URI active = session.start(7000);
            try (Socket partial = new Socket("127.0.0.1", active.getPort())) {
                send(partial, "GET /auth/callback?");
                session.close();
                partial.setSoTimeout(1500);
                try { require(partial.getInputStream().read() == -1); }
                catch (java.net.SocketException expected) { /* Socket reset on close. */ }
            }
            refusesStart(session);
            try {
                session.finish();
                throw new AssertionError("Collected after destruction");
            } catch (IllegalStateException expected) { /* Refused. */ }
        }
        System.out.println("PASS: session expiry, retry, single collection and destroy");
    }
    private static void verifyCloseAfterReturn(HttpClient http) throws Exception {
        try (LoopbackBrowserQa qa = new LoopbackBrowserQa(7000, true)) {
            URI start = qa.start();
            HttpResponse<String> page = get(http, start);
            require(page.statusCode() == 200);
            require(page.body().contains("name=\"viewport\"") && page.body().contains("min-height:56px"));
            require(page.headers().firstValue("Content-Security-Policy").orElse("").contains("default-src 'none'"));
            require(!page.body().contains("<script") && !page.body().contains("https://"));
            Matcher link = Pattern.compile("href=\"([^\"]+)\"").matcher(page.body());
            require(link.find());
            require(get(http, start.resolve("/auth/callback?qa_state=wrong")).statusCode() == 400);
            require(!qa.returned() && !qa.isClosed() && !qa.completedReturn());
            URI callback = start.resolve(link.group(1));
            long before = System.nanoTime();
            require(get(http, callback).statusCode() == 200);
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(1);
            while (!qa.completedReturn() && System.nanoTime() < until) Thread.sleep(5);
            require(qa.completedReturn() && qa.returned() && qa.isClosed());
            require(qa.completedReturnAtNanos() != 0 && qa.completedReturnAtNanos() - before >= 0);
            try {
                get(http, callback);
                throw new AssertionError("Listener was still reachable after return");
            } catch (java.net.ConnectException expected) { /* Port already closed. */ }
        }
        try (LoopbackBrowserQa qa = new LoopbackBrowserQa(7000, true)) {
            qa.close();
            require(qa.isClosed() && !qa.completedReturn() && qa.completedReturnAtNanos() == 0);
        }
        System.out.println("PASS: browser fixture confirms one flushed response and closes its port");
    }
    private static void verifySharedDeadline(long offsetNanos, boolean expected) throws Exception {
        long cutoff = TimeUnit.SECONDS.toNanos(2);
        java.util.concurrent.atomic.AtomicLong clock = new java.util.concurrent.atomic.AtomicLong(cutoff / 2);
        try (LoopbackBrowserQa qa = new LoopbackBrowserQa(cutoff, true, clock::get)) {
            URI uri = qa.start();
            require(!qa.isClosed() && qa.listenerClosedAtNanos() == 0L);
            try (Socket client = new Socket("127.0.0.1", uri.getPort())) {
                client.setSoTimeout(2000);
                String state = uri.getPath().substring("/qa-start/".length());
                send(client, "GET /auth/callback?qa_state=" + state + " HTTP/1.1\r\nHost: "
                        + uri.getAuthority() + "\r\n\r");
                awaitActive(qa);
                clock.set(cutoff + offsetNanos);
                send(client, "\n");
                String response = new String(client.getInputStream().readAllBytes(), StandardCharsets.US_ASCII);
                require(response.startsWith("HTTP/1.1 200") == expected);
            }
            long waitUntil = System.nanoTime() + TimeUnit.SECONDS.toNanos(2);
            while (!qa.isClosed() && System.nanoTime() < waitUntil) Thread.sleep(2);
            require(qa.isClosed() && qa.returned() == expected && qa.completedReturn() == expected);
            require(qa.completedReturnAtNanos() == (expected ? cutoff + offsetNanos : 0L));
            require(qa.listenerClosedAtNanos() == cutoff + offsetNanos);
            clock.incrementAndGet();
            qa.close();
            require(qa.listenerClosedAtNanos() == cutoff + offsetNanos);
            try (Socket unexpected = new Socket("127.0.0.1", uri.getPort())) {
                throw new AssertionError("Port still listening");
            } catch (java.net.ConnectException expectedClosed) { /* Refused after success or expiry. */ }
        }
    }

    public static void main(String[] args) throws Exception {
        var queuedBudget = new LoopbackBrowserQa.StartBudget(10_000L);
        require(queuedBudget.cutoffMillis() == 30_000L);
        require(queuedBudget.remainingMillis(29_999L) == 1L);
        require(!queuedBudget.expired(29_999L));
        require(queuedBudget.expired(30_000L));
        require(queuedBudget.expired(30_001L));
        require(queuedBudget.remainingMillis(30_001L) == 0L);
        System.out.println("PASS: browser start budget keeps original cutoff across queue and preparation");
        verifySharedDeadline(-1L, true);
        verifySharedDeadline(0L, false);
        System.out.println("PASS: shared deadline accepts one return before cutoff and rejects exact cutoff");
        LoopbackCallbackRequestSmoke.run();
        LoopbackCallbackListenerSmoke.run();
        LoopbackCallbackLeaseSmoke.run();
        try (LoopbackCallbackQaCheck check = new LoopbackCallbackQaCheck()) {
            require(check.run() && check.run());
            check.close();
            require(!check.run());
        }
        System.out.println("PASS: native QA callback self-check, repeat and destroy");
        try (LoopbackCallbackQaCheck check = new LoopbackCallbackQaCheck()) {
            LoopbackCallbackQaCheck.Ticket a = check.reserve();
            require(a != null && check.reserve() == null);
            require(check.cancel(a) && !check.cancel(a));
            LoopbackCallbackQaCheck.Ticket b = check.reserve();
            require(b != null && b != a);
            require(!check.run(a) && !check.cancel(a));
            require(check.run(b) && !check.run(b) && !check.cancel(b));
            LoopbackCallbackQaCheck.Ticket c = check.reserve();
            require(c != null);
            check.close();
            require(!check.run(c) && !check.cancel(c) && check.reserve() == null);
        }
        System.out.println("PASS: QA reservation, cancel before dispatch, stale cleanup and destroy");
        try (LoopbackCallbackQaCheck check = new LoopbackCallbackQaCheck()) {
            java.util.concurrent.CountDownLatch between = new java.util.concurrent.CountDownLatch(1);
            java.util.concurrent.CountDownLatch resume = new java.util.concurrent.CountDownLatch(1);
            java.util.concurrent.ExecutorService worker = java.util.concurrent.Executors.newSingleThreadExecutor();
            LoopbackCallbackQaCheck.Ticket old = check.reserve();
            require(old != null);
            try {
                java.util.concurrent.Future<Boolean> result = worker.submit(() -> check.run(old, () -> {
                    between.countDown();
                    try {
                        require(resume.await(3, TimeUnit.SECONDS));
                    } catch (InterruptedException stopped) {
                        Thread.currentThread().interrupt();
                        throw new AssertionError(stopped);
                    }
                }));
                require(between.await(2, TimeUnit.SECONDS));
                require(check.cancel(old) && !check.cancel(old) && check.reserve() == null);
                resume.countDown();
                require(!result.get(3, TimeUnit.SECONDS));
                LoopbackCallbackQaCheck.Ticket next = check.reserve();
                require(next != null && !check.cancel(old) && check.run(next));
            } finally {
                resume.countDown();
                worker.shutdownNow();
            }
        }
        System.out.println("PASS: canceled QA probe drains before a fresh reservation");
        HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
                .connectTimeout(Duration.ofSeconds(1)).build();
        try (LoopbackBrowserQa qa = new LoopbackBrowserQa(7000)) {
            require(qa.start().getHost().equals("127.0.0.1"));
            HttpResponse<String> page = get(http, qa.start());
            require(page.statusCode() == 200 && !qa.returned());
            require(page.headers().firstValue("Cache-Control").orElse("").equals("no-store"));
            Matcher link = Pattern.compile("href=\"([^\"]+)\"").matcher(page.body());
            require(link.find());
            require(get(http, qa.start().resolve("/auth/callback?qa_state=wrong")).statusCode() == 400 && !qa.returned());
            URI callback = qa.start().resolve(link.group(1));
            require(raw(callback, "Host: wrong\r\n").startsWith("HTTP/1.1 400"));
            require(raw(callback, "Host: " + callback.getAuthority() + "\r\nHost: " + callback.getAuthority()
                    + "\r\n").startsWith("HTTP/1.1 400"));
            require(http.send(HttpRequest.newBuilder(callback).timeout(Duration.ofSeconds(2))
                    .POST(HttpRequest.BodyPublishers.noBody()).build(), HttpResponse.BodyHandlers.discarding())
                    .statusCode() == 400);
            HttpRequest hit = HttpRequest.newBuilder(callback).timeout(Duration.ofSeconds(2)).GET().build();
            CompletableFuture<HttpResponse<Void>> first = http.sendAsync(hit, HttpResponse.BodyHandlers.discarding());
            CompletableFuture<HttpResponse<Void>> second = http.sendAsync(hit, HttpResponse.BodyHandlers.discarding());
            int a = first.get(2, TimeUnit.SECONDS).statusCode(), b = second.get(2, TimeUnit.SECONDS).statusCode();
            require(((a == 200 && b == 400) || (a == 400 && b == 200)) && qa.returned());
            require(get(http, callback).statusCode() == 400);
        }
        try (LoopbackBrowserQa expiring = new LoopbackBrowserQa(120, true)) {
            URI oldPage = expiring.start();
            long until = System.nanoTime() + 1_000_000_000L;
            while (!expiring.isClosed() && System.nanoTime() < until) Thread.sleep(10);
            require(expiring.isClosed() && !expiring.returned() && !expiring.completedReturn());
            require(expiring.completedReturnAtNanos() == 0);
            try {
                get(http, oldPage);
                throw new AssertionError("Listener was still reachable after expiry");
            } catch (java.net.ConnectException expected) { /* Port already closed. */ }
        }
        System.out.println("PASS: expired browser fixture closes its port without recording a return");
        try (LoopbackBrowserQa closing = new LoopbackBrowserQa(7000);
             Socket partial = new Socket("127.0.0.1", closing.start().getPort())) {
            send(partial, "GET /auth/callback?");
            awaitActive(closing);
            long start = System.nanoTime();
            closing.close();
            require(System.nanoTime() - start < 1_000_000_000L);
            require(closing.isClosed() && !closing.returned());
        }
        try (LoopbackBrowserQa expiring = new LoopbackBrowserQa(500);
             Socket partial = new Socket("127.0.0.1", expiring.start().getPort())) {
            send(partial, "GET /auth/callback?");
            awaitActive(expiring);
            partial.setSoTimeout(1500);
            require(partial.getInputStream().read() == -1);
            require(!expiring.returned());
        }
        verifySession(http);
        verifyCloseAfterReturn(http);
        System.out.println("PASS: loopback, one-time return, invalid HTTP, blocked headers, expiry and close");
    }
}
