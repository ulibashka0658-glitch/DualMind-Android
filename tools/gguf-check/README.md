# GGUF import compatibility check

From the repository root, install the locked dependencies with Yarn Classic and run:

```sh
python3 -B tools/gguf-check/check.py
```

The check needs Linux on a little-endian host, Python 3.11+, GCC/G++ with C++17 and JDK 11+. It compiles the production Java import guard and the C++ metadata reader from the installed llama.rn 0.12.6 sources in a temporary directory. It does not use a phone, download weights or invoke inference.

Each fixture is read by both implementations. Valid little-endian v2 and v3 metadata must be accepted. A bad marker, unsupported version, swapped version field or short fixed header must be rejected. Two fixtures have an intact prefix followed by a truncated string or an appended full response. Only the metadata reader should reject those fixtures. A passing prefix check therefore cannot certify an entire model.

The check fails on compilation errors, unexpected exits, timeouts, changed files and mismatches. Revisit the version matrix and compilation inputs whenever yarn.lock changes llama.rn. This host test does not exercise Android ART, the document picker or JavaScript.
