import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.regex.*;

class LoopbackBrowserQaSmoke {
    static void require(boolean good) { if (!good) throw new AssertionError("Browser fixture check failed"); }
    static HttpResponse<String> get(HttpClient http, URI uri) throws Exception {
        return http.send(HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(2)).GET().build(), HttpResponse.BodyHandlers.ofString());
    }
    public static void main(String[] args) throws Exception {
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
            require(get(http, callback).statusCode() == 200 && qa.returned());
            require(get(http, callback).statusCode() == 400);
        }
        try (LoopbackBrowserQa expiring = new LoopbackBrowserQa(120)) {
            long until = System.nanoTime() + 1_000_000_000L;
            while (!expiring.isClosed() && System.nanoTime() < until) Thread.sleep(10);
            require(expiring.isClosed() && !expiring.returned());
        }
        System.out.println("PASS: loopback, one-time return, and expiry");
    }
}
