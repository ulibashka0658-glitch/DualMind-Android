import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;

// Candidate Android callback ingress parser. It neither listens nor accepts OAuth state.
final class LoopbackCallbackRequest {
    private static final String PATH = "/auth/callback";
    private static final int MAX_BYTES = 4096;

    private LoopbackCallbackRequest() {}

    // Return the canonical callback URI for the existing one-time OAuth verifier.
    // Never log the input or the URI: the opaque query may contain an authorization code.
    static URI parse(byte[] packet, int port) {
        if (packet == null || packet.length == 0 || packet.length > MAX_BYTES || port < 1024 || port > 65535) {
            return null;
        }
        for (byte value : packet) {
            if (value != '\r' && value != '\n' && (value < 32 || value > 126)) return null;
        }
        String headers = new String(packet, StandardCharsets.US_ASCII);
        if (!headers.endsWith("\r\n\r\n") || headers.indexOf("\r\n\r\n") != headers.length() - 4) return null;
        String[] lines = headers.substring(0, headers.length() - 4).split("\r\n", -1);
        for (String line : lines) if (line.indexOf('\r') >= 0 || line.indexOf('\n') >= 0) return null;
        String[] request = lines[0].split(" ", -1);
        if (request.length != 3 || !request[0].equals("GET") || !request[2].equals("HTTP/1.1")
                || !request[1].startsWith(PATH + "?") || request[1].length() <= PATH.length() + 1) return null;

        String expectedHost = "127.0.0.1:" + port;
        int hosts = 0;
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon < 1) return null;
            String name = lines[i].substring(0, colon);
            if (!name.matches("[!#$%&'*+.^_`|~0-9A-Za-z-]+")) return null;
            if (name.equalsIgnoreCase("Host")) {
                if (++hosts != 1 || !lines[i].substring(colon + 1).trim().equals(expectedHost)) return null;
            } else if (name.equalsIgnoreCase("Transfer-Encoding") || name.equalsIgnoreCase("Content-Length")) {
                return null;
            }
        }
        if (hosts != 1) return null;
        try {
            URI uri = new URI("http://" + expectedHost + request[1]);
            if (uri.getRawFragment() != null || !PATH.equals(uri.getRawPath()) || uri.getRawQuery() == null) return null;
            return uri;
        } catch (URISyntaxException ignored) {
            return null;
        }
    }
}
