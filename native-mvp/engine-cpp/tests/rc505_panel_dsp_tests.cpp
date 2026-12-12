// Standalone C++17 test. Link dsp_primitives.cpp and native_fdn16_reverb_processor.cpp.
#include "rc505_panel_dsp.hpp"
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <new>

namespace {
std::size_t allocations = 0;
void check(bool ok, int line) {
    if (!ok) { std::fprintf(stderr, "Panel DSP assertion failed on line %d\n", line); std::abort(); }
}
#define CHECK(expr) check((expr), __LINE__)
} // namespace

void* operator new(std::size_t bytes) {
    ++allocations;
    if (void* ptr = std::malloc(bytes ? bytes : 1)) return ptr;
    throw std::bad_alloc();
}
void operator delete(void* ptr) noexcept { std::free(ptr); }
void operator delete(void* ptr, std::size_t) noexcept { std::free(ptr); }

int main() {
    using namespace rc505panel;
    Processor dsp;
    CHECK(!dsp.prepare(0.0));
    CHECK(!dsp.set(defaults));
    CHECK(dsp.prepare(48000.0));
    CHECK(!dsp.inputActive() && !dsp.masterActive());
    std::array<float, 512> block{};
    for (std::size_t i = 0; i < block.size(); i += 2) {
        block[i] = 0.4f; block[i + 1] = -0.2f;
    }
    const auto original = block;
    const auto n = allocations;
    dsp.processInput(block.data(), 256);
    dsp.processMaster(block.data(), 256);
    CHECK(block == original);
    auto v = defaults;
    v[eqLevel] = 6; // EQ switch must be independent of stored values.
    CHECK(dsp.set(v));
    dsp.processInput(block.data(), 256);
    CHECK(block == original);
    v[eqSwitch] = 1;
    CHECK(dsp.set(v));
    dsp.processInput(block.data(), 256);
    CHECK(std::abs(block[0] - 0.7981049f) < 1.e-5f);
    CHECK(std::abs(block[1] + 0.3990524f) < 1.e-5f);
    auto invalid = v;
    invalid[highCut] = 629;
    CHECK(!dsp.set(invalid) && dsp.values() == v);
    invalid = v; invalid[masterInsert] = 2;
    CHECK(!dsp.set(invalid) && dsp.values() == v);
    invalid = v; invalid[inputComp] = 101;
    CHECK(!dsp.set(invalid) && dsp.values() == v);
    for (const Index index : {lowGain, highGain, lowMidGain, highMidGain, lowCut, highCut}) {
        v = defaults; v[eqSwitch] = 1;
        v[index] = index == lowCut ? 80 : (index == highCut ? 630 : 10);
        CHECK(dsp.set(v));
        block.fill(0); block[0] = 0.5f;
        dsp.processInput(block.data(), 256);
        CHECK(block[2] != 0);
        for (std::size_t i = 0; i < block.size(); i += 2) {
            CHECK(std::isfinite(block[i]) && block[i + 1] == 0);
        }
    }
    v = defaults; v[inputComp] = 100;
    CHECK(dsp.set(v));
    for (int i = 0; i < 30; ++i) { block = original; dsp.processInput(block.data(), 256); }
    CHECK(block[0] < 0.10f && block[0] > 0 && block[0] == -2.0f * block[1]);
    CHECK(dsp.set(defaults));
    v = defaults; v[inputNs] = 100;
    CHECK(dsp.set(v));
    for (int i = 0; i < 30; ++i) { block.fill(0.00001f); dsp.processInput(block.data(), 256); }
    CHECK(std::abs(block[0]) < 1.e-7f);
    v = defaults; v[masterComp] = 40;
    CHECK(dsp.set(v));
    block = original; dsp.processMaster(block.data(), 256);
    CHECK(block == original);
    v[masterInsert] = 1;
    CHECK(dsp.set(v));
    for (int i = 0; i < 30; ++i) { block = original; dsp.processMaster(block.data(), 256); }
    CHECK(block[0] < 0.10f && block[0] > 0 && block[0] == -2.0f * block[1]);
    v[masterComp] = 0; v[masterReverb] = 40;
    CHECK(dsp.set(v));
    block.fill(0); block[0]=0.5f;
    dsp.processMaster(block.data(), 256);
    double tail = 0;
    for (int i = 0; i < 40; ++i) {
        block.fill(0);
        dsp.processMaster(block.data(), 256);
        for (const float x : block) tail += static_cast<double>(x) * x;
    }
    CHECK(tail > 0.001 && std::isfinite(tail));
    v[masterInsert] = 0;
    CHECK(dsp.set(v));
    block = original; dsp.processMaster(block.data(), 256);
    CHECK(block == original && !dsp.inputActive() && !dsp.masterActive());
    CHECK(allocations == n);
    CHECK(dsp.prepare(44100.0) && dsp.values() == v);
    v[eqSwitch] = 1; v[highMidGain] = 20; v[highMidQ10] = 160;
    CHECK(dsp.set(v));
    block.fill(std::numeric_limits<float>::quiet_NaN());
    dsp.processInput(block.data(), 256);
    for (const float x : block) CHECK(std::isfinite(x));
    std::printf("Panel DSP PASS: 6 EQ filters, gain, COMP/NS, MAIN insert, tail energy %.6f, bypass, invalid revisions, callback allocations=0\n", tail);
}
