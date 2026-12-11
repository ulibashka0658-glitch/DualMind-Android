import java.math.BigInteger;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.RSAPublicKeySpec;

/** Test-only candidate for Android's built-in crypto. Call with already selected JWKS bytes. */
public final class ChatGptPlanRsaVerifier {
    private ChatGptPlanRsaVerifier() {}

    public static boolean verifyHex(String modulus, String exponent, String data, String signature) {
        return verify(hex(modulus, 512), hex(exponent, 4), hex(data, 16 * 1024), hex(signature, 512));
    }

    private static byte[] hex(String value, int maxBytes) {
        if (value == null || value.length() == 0 || value.length() > maxBytes * 2 || (value.length() & 1) != 0) {
            return null;
        }
        byte[] result = new byte[value.length() / 2];
        for (int i = 0; i < value.length(); i += 2) {
            int high = digit(value.charAt(i));
            int low = digit(value.charAt(i + 1));
            if (high < 0 || low < 0) return null;
            result[i / 2] = (byte) ((high << 4) | low);
        }
        return result;
    }

    private static int digit(char c) {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        return -1;
    }

    public static boolean verify(byte[] modulus, byte[] exponent, byte[] data, byte[] signature) {
        if (modulus == null || modulus.length < 256 || modulus.length > 512 || modulus[0] == 0
                || (modulus.length == 256 && modulus[0] >= 0)
                || exponent == null || exponent.length == 0 || exponent.length > 4 || exponent[0] == 0
                || (exponent[exponent.length - 1] & 1) == 0
                || (exponent.length == 1 && exponent[0] == 1)
                || data == null || data.length == 0 || data.length > 16 * 1024
                || signature == null || signature.length != modulus.length) return false;
        try {
            BigInteger n = new BigInteger(1, modulus);
            BigInteger e = new BigInteger(1, exponent);
            if (!n.testBit(0) || e.compareTo(n) >= 0) return false;
            Signature verifier = Signature.getInstance("SHA256withRSA");
            verifier.initVerify(KeyFactory.getInstance("RSA").generatePublic(new RSAPublicKeySpec(n, e)));
            verifier.update(data);
            return verifier.verify(signature);
        } catch (GeneralSecurityException ex) {
            return false;
        }
    }
}
