# ggml refuses MSVC on ARM (`ggml/src/ggml-cpu/CMakeLists.txt` fails the
# configure with "MSVC is not supported for ARM, use clang"), so the ARM64 leg
# compiles whisper.cpp with the clang the runner image carries. MSVC still
# supplies the headers and import libraries through vcvarsall arm64.

# A runner probes whatever CPU it happens to have, which bakes the runner's
# feature set into a binary users run elsewhere. Pin the architecture baseline
# instead, the ARM counterpart of the AVX baseline windows-ci-toolchain.cmake
# pins for x86-64.
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_CPU_ARM_ARCH "armv8-a" CACHE STRING "" FORCE)
