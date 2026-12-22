# Disable native CPU detection so the binary runs on any x86-64 CPU, not just the CI runner's.
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)

# GGML_NATIVE=OFF does not select a portable baseline on its own: ggml then
# enables SSE4.2, AVX, AVX2, BMI2, FMA and F16C by default, and MSVC turns
# AVX2 into /arch:AVX2 plus the GGML_AVX2/GGML_FMA/GGML_F16C defines for the
# whole ggml-cpu target. This static build has no runtime dispatch between
# instruction-set variants, so a release binary built that way executes AVX2
# in the first quantized kernel it reaches and dies on pre-Haswell CPUs with
# the Windows exception code 0xC000001D. Pin the shipped baseline to AVX plus
# F16C, the level Intel Ivy Bridge and AMD Piledriver introduced in 2012, and
# leave every wider extension off so the same binary runs on any supported CPU.
#
# F16C is the one extension worth raising the floor for. Whisper's weights are
# f16, so every dot product converts them, and without F16C ggml falls back to
# a scalar bit-twiddle per element. Measured on a 2 core, 4 thread host against
# an otherwise identical release build: Tiny on a 2.8 s clip 7.50 s -> 1.08 s,
# Tiny on a 40.7 s clip 18.96 s -> 2.91 s, Base on a 2.8 s clip 18.33 s ->
# 2.31 s. That is the difference between a dictation that never finishes inside
# the finalization bound and one that does. src/cpu_requirements.rs checks the
# feature at startup, so a CPU that has AVX but not F16C, which is Sandy Bridge
# and Bulldozer only, is refused with a message instead of faulting mid-request.
set(GGML_AVX2 OFF CACHE BOOL "" FORCE)
set(GGML_AVX_VNNI OFF CACHE BOOL "" FORCE)
set(GGML_BMI2 OFF CACHE BOOL "" FORCE)
set(GGML_FMA OFF CACHE BOOL "" FORCE)
set(GGML_F16C ON CACHE BOOL "" FORCE)
set(GGML_AVX512 OFF CACHE BOOL "" FORCE)
set(GGML_AVX512_VBMI OFF CACHE BOOL "" FORCE)
set(GGML_AVX512_VNNI OFF CACHE BOOL "" FORCE)
set(GGML_AVX512_BF16 OFF CACHE BOOL "" FORCE)
# MSVC has no F16C switch and ggml only declares GGML_F16C for compilers that
# are not MSVC (ggml/CMakeLists.txt), treating the feature as implied by AVX2.
# With AVX2 pinned off, __AVX2__ stays undefined, so ggml never defines
# __F16C__ either (ggml-cpu-impl.h) and every f16 weight conversion stays
# scalar. The set above is inert here; defining the macro directly is what
# compiles the kernels Linux gets. src/cpu_requirements.rs still refuses a CPU
# without F16C at startup, so no supported CPU executes an instruction it
# lacks.
# This file is read twice, before and after CMake detects the target system, and
# CMAKE_SYSTEM_NAME is empty on the first pass. The sentinel keeps the macro from
# being appended twice. This file is only wired to the Windows x64 leg.
if(NOT MAUS_MSVC_F16C_MACRO)
  set(MAUS_MSVC_F16C_MACRO TRUE)
  set(CMAKE_C_FLAGS_INIT "${CMAKE_C_FLAGS_INIT} /D__F16C__")
  set(CMAKE_CXX_FLAGS_INIT "${CMAKE_CXX_FLAGS_INIT} /D__F16C__")
endif()

set(GGML_AMX_TILE OFF CACHE BOOL "" FORCE)
set(GGML_AMX_INT8 OFF CACHE BOOL "" FORCE)
set(GGML_AMX_BF16 OFF CACHE BOOL "" FORCE)
