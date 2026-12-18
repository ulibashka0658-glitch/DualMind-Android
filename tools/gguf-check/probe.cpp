#include "gguf.h"
int main(int argc, char **argv) {
    if (argc != 2) return 2;
    auto *ctx = lm_gguf_init_from_file(argv[1], {true, nullptr});
    if (!ctx) return 1;
    lm_gguf_free(ctx);
    return 0;
}
