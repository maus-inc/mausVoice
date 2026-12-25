# Included by windows-ci-toolchain.cmake through CMAKE_PROJECT_INCLUDE, because
# the Visual Studio generator ignores CMAKE_C_FLAGS and its _INIT form. ggml
# only declares GGML_F16C for compilers that are not MSVC (ggml/CMakeLists.txt),
# treating the feature as implied by AVX2, and with AVX2 pinned off __AVX2__ is
# undefined, so ggml never defines __F16C__ either (ggml-cpu-impl.h) and every
# f16 weight conversion stays scalar. src/cpu_requirements.rs still refuses a
# CPU without F16C at startup, so no supported CPU executes an instruction it
# lacks.
add_compile_definitions(__F16C__)
