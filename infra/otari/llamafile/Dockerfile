# Runtime for Mozilla llamafile 0.10 with NVIDIA GPUs.
# - trixie: Mozilla's ggml-cuda.so needs glibc 2.38 or later.
# - gcc + libc6-dev: llamafile is a Cosmopolitan binary, and on Linux it loads native
#   libraries (ggml-cuda.so) through a helper it compiles with the system C compiler.
#   Without one, it reports "dlopen() isn't supported on this platform" and runs on CPU.
# The model and ggml-cuda.so are mounted at /models; nothing is baked into the image.
FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc libc6-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /models
