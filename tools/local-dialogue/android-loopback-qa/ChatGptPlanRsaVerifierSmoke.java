import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.interfaces.RSAPublicKey;
import java.util.Arrays;

class ChatGptPlanRsaVerifierSmoke {
    private static byte[] unsigned(BigInteger integer) {
        byte[] source = integer.toByteArray();
        return source[0] == 0 ? Arrays.copyOfRange(source, 1, source.length) : source;
    }

    private static String hex(byte[] value) {
        StringBuilder out = new StringBuilder(value.length * 2);
        for (byte b : value) {
            out.append(Character.forDigit((b & 0xff) >>> 4, 16)).append(Character.forDigit(b & 0xf, 16));
        }
        return out.toString();
    }

    private static void check(boolean passed) {
        if (!passed) throw new AssertionError("RSA verifier fixture failed");
    }

    public static void main(String[] args) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        var pair = generator.generateKeyPair();
        var key = (RSAPublicKey) pair.getPublic();
        byte[] n = unsigned(key.getModulus());
        byte[] e = unsigned(key.getPublicExponent());
        byte[] data = "local.header-and-payload".getBytes(StandardCharsets.US_ASCII);
        Signature signer = Signature.getInstance("SHA256withRSA");
        signer.initSign(pair.getPrivate());
        signer.update(data);
        byte[] signature = signer.sign();
        check(ChatGptPlanRsaVerifier.verify(n, e, data, signature));
        check(ChatGptPlanRsaVerifier.verifyHex(hex(n), hex(e), hex(data), hex(signature)));
        check(!ChatGptPlanRsaVerifier.verifyHex(hex(n), hex(e), "0g", hex(signature)));
        check(!ChatGptPlanRsaVerifier.verifyHex(hex(n), hex(e), "00".repeat(16 * 1024 + 1), hex(signature)));
        check(!ChatGptPlanRsaVerifier.verify(n, e, new byte[16 * 1024 + 1], signature));
        check(!ChatGptPlanRsaVerifier.verify(new byte[128], e, data, new byte[128]));
        check(!ChatGptPlanRsaVerifier.verify(n, new byte[] {1}, data, signature));
        check(!ChatGptPlanRsaVerifier.verify(n, e, data, Arrays.copyOf(signature, signature.length - 1)));
        check(!ChatGptPlanRsaVerifier.verify(unsigned(((RSAPublicKey) generator.generateKeyPair().getPublic()).getModulus()),
                e, data, signature));
        data[0] ^= 1;
        check(!ChatGptPlanRsaVerifier.verify(n, e, data, signature));
        data[0] ^= 1;
        signature[signature.length - 1] ^= 1;
        check(!ChatGptPlanRsaVerifier.verify(n, e, data, signature));
        System.out.println("PASS: built-in JVM RS256 verification accepts only the matching signed fixture");
    }
}
