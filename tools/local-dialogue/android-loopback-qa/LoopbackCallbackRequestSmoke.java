import java.net.URI;
import java.nio.charset.StandardCharsets;

final class LoopbackCallbackRequestSmoke {
    private static final int PORT = 1455;
    private static final String HOST = "Host: 127.0.0.1:1455\r\n";

    private static URI parse(String value) {
        return LoopbackCallbackRequest.parse(value.getBytes(StandardCharsets.US_ASCII), PORT);
    }

    private static String packet(String target, String headers) {
        return "GET " + target + " HTTP/1.1\r\n" + headers + "\r\n";
    }

    private static void rejected(String value) {
        if (parse(value) != null) throw new AssertionError("Unexpected callback request acceptance");
    }

    static void run() {
        String path = "/auth/callback?state=test&code=sample%2Btest";
        URI result = parse(packet(path, HOST + "Accept: text/html\r\n"));
        if (result == null || !result.toASCIIString().equals("http://127.0.0.1:1455" + path)) {
            throw new AssertionError("Canonical callback URI lost its raw query");
        }
        URI denied = parse(packet("/auth/callback?error=access_denied&state=test", "hOsT: 127.0.0.1:1455\r\n"));
        if (denied == null) throw new AssertionError("Denial callback rejected");
        rejected(packet(path, ""));
        rejected(packet(path, HOST + HOST));
        rejected(packet(path, "Host: localhost:1455\r\n"));
        rejected(packet(path, "Host: 127.0.0.1:1456\r\n"));
        rejected(packet(path, "Host : 127.0.0.1:1455\r\n"));
        rejected(packet(path, HOST + "Transfer-Encoding: chunked\r\n"));
        rejected(packet(path, HOST + "Content-Length: 1\r\n"));
        rejected(packet(path, HOST) + "body");
        rejected(packet(path, HOST).replace("GET ", "POST "));
        rejected(packet(path, HOST).replace("HTTP/1.1", "HTTP/1.0"));
        rejected(packet(path, HOST).replace("\r\n", "\n"));
        rejected(packet(path, HOST + "X-Test: value\nHost: 127.0.0.1:1455\r\n"));
        rejected(packet(path + "#fragment", HOST));
        rejected(packet(path.replace("%2B", "%GG"), HOST));
        rejected(packet("http://127.0.0.1:1455" + path, HOST));
        rejected(packet("/auth/callback?", HOST));
        rejected(packet(path, HOST + "X-Length: " + "x".repeat(4096) + "\r\n"));
        System.out.println("PASS: loopback callback request framing and raw query preservation");
    }
}
