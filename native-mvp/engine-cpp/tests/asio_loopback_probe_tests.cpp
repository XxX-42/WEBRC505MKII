#include "asio_loopback_probe.hpp"

#include <iostream>

namespace {

bool checkLoopback(unsigned int bufferFrames, std::size_t expectedDelay, float gain) {
    constexpr unsigned int sampleRate = 48000U;
    webrc::native::AsioLoopbackProbe probe(sampleRate, bufferFrames);
    const auto stagedDelay = expectedDelay + bufferFrames;
    std::vector<float> history(sampleRate * 2U, 0.0f);
    std::vector<float> input(bufferFrames);
    std::vector<float> output(bufferFrames);

    for (std::size_t position = 0; !probe.finished() && position + bufferFrames <= history.size();
         position += bufferFrames) {
        for (std::size_t frame = 0; frame < bufferFrames; ++frame) {
            const auto index = position + frame;
            const auto source = index >= stagedDelay ? history[index - stagedDelay] : 0.0f;
            input[frame] = gain * source + 0.03f; // Include a DC offset to reject constant input.
        }
        probe.process(output.data(), input.data(), bufferFrames, false);
        std::copy(output.begin(), output.end(), history.begin() + position);
    }
    if (!probe.finished() || probe.failed()) return false;
    const auto measured = probe.delayFrames();
    return gain == 0.0f ? !measured : measured == expectedDelay;
}

} // namespace

int main() {
    if (!checkLoopback(64U, 437U, 0.4f) ||
        !checkLoopback(512U, 1301U, -0.25f) ||
        !checkLoopback(64U, 437U, 0.0f)) {
        std::cerr << "ASIO loopback mismeasured the signal or accepted a missing return.\n";
        return 1;
    }
}
