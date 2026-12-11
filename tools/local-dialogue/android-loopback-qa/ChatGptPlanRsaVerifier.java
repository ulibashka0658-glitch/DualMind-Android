import java.math.BigInteger;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.RSAPublicKeySpec;

/** Test-only candidate for Android's built-in crypto. Call with already selected JWKS bytes. */
public final class ChatGptPlanRsaVerifier {
    private ChatGptPlanRsaVerifier() {}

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
