#include "tempo_playback.hpp"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <type_traits>
#include <vector>

using webrc::native::TempoPlayback;

namespace {

void check(bool pass, const char* detail) {
    if (!pass) {
        std::fprintf(stderr, "tempo_playback_test failed: %s\n", detail);
        std::exit(1);
    }
}

constexpr double tau = 6.283185307179586;
std::vector<float> tone(unsigned int rate) {
    std::vector<float> pcm(rate * 2);
    for (unsigned int i = 0; i < rate; ++i) {
        pcm[2 * i] = static_cast<float>(0.8 * std::sin(tau * 440 * i / rate));
        pcm[2 * i + 1] = static_cast<float>(0.4 * std::sin(tau * 330 * i / rate));
    }
    return pcm;
}

struct Crossings {
    double first = 0, last = 0;
    unsigned int count = 0;
    float previous = 0;
    void add(float sample, unsigned int frame) {
        check(std::isfinite(sample), "finite sample");
        if (sample > 0 && previous <= 0) {
            last = frame - 1.0 - previous / (sample - previous);
            if (count == 0) first = last;
            ++count;
        }
        previous = sample;
    }
    double cents(double expected, unsigned int rate) const {
        check(count > 2, "audible tone");
        return 1200 * std::log2((count - 1) * static_cast<double>(rate) / (last - first) / expected);
    }
};

void sound(unsigned int rate, double ratio, bool keep) {
    auto pcm = tone(rate);
    const auto duration = static_cast<unsigned int>(std::ceil(rate / ratio));
    TempoPlayback reader;
    check(reader.set(ratio, keep, false), "valid rate");
    std::size_t head = 0;
    Crossings left, right;
    float l = 0, r = 0;
    for (unsigned int i = 0; i < duration; ++i) {
        reader.read(pcm.data(), rate, 2, rate, head, false, l, r);
        left.add(l, i);
        right.add(r, i);
        if (ratio == 1.0) check(l == pcm[2 * i] && r == pcm[2 * i + 1], "exact 1x bypass");
        check(reader.advance(head, rate, false) == (i + 1 == duration), "wrap frame");
    }
    const auto last = l;
    reader.read(pcm.data(), rate, 2, rate, head, false, l, r);
    const auto seam = std::abs(last - l);
    const auto centsL = left.cents(440 * (keep ? 1.0 : ratio), rate);
    const auto centsR = right.cents(330 * (keep ? 1.0 : ratio), rate);
    std::printf("%u %s %.5fx %u frames error %.2f/%.2f cents seam %.5f\n",
        rate, keep ? "XFADE" : "PITCH", ratio, duration, centsL, centsR, seam);
    check(std::abs(centsL) < 10 && std::abs(centsR) < 10, "tone pitch");
    check(seam < 0.13f, "seam amplitude");
}

void switching() {
    TempoPlayback reader;
    check(!reader.set(0, true, false) && !reader.set(-1, true, false) &&
        !reader.set(std::numeric_limits<double>::quiet_NaN(), true, false) &&
        !reader.set(std::numeric_limits<double>::infinity(), true, true), "invalid rate");
    check(reader.ratio() == 1.0 && !reader.pending(), "invalid leaves state unchanged");
    std::size_t head = 0;
    reader.advance(head, 7, false);
    reader.set(2, false, true);
    reader.set(0.5, true, true);
    check(reader.pending() && reader.ratio() == 1, "last requested waits for edge");
    for (int i = 0; i < 5; ++i) check(!reader.advance(head, 7, false), "no early edge");
    check(reader.ratio() == 1 && reader.advance(head, 7, false) && head == 0 &&
        reader.ratio() == 0.5 && !reader.pending(), "queued switch at wrap");
    reader.advance(head, 7, false);
    check(reader.position(head) == 0.5, "fractional head");
    reader.set(1, false, true);
    reader.set(2, false, false);
    reader.advance(head, 7, false);
    check(!reader.pending() && reader.position(head) == 2.5, "immediate supersedes pending");
    reader.set(0.5, true, true);
    reader.reset();
    check(!reader.pending() && reader.ratio() == 0.5 && reader.position(0) == 0, "restart");
    head = 0;
    for (int i = 0; i < 13; ++i) check(!reader.advance(head, 7, true), "one shot exact duration");
    check(reader.advance(head, 7, true) && head == 7, "one shot end sentinel");
    reader.reset();
    head = 0;
    reader.set(2, false, false);
    reader.set(0.5, false, true);
    for (int i = 0; i < 4; ++i) reader.advance(head, 7, false);
    check(reader.position(head) == 0.25, "half frame of elapsed time past edge at new rate");
}

void pulses(unsigned int rate) {
    std::vector<float> pcm(rate * 2, 0);
    pcm[0] = 0.75f;
    pcm[1] = -0.25f;
    for (const auto speed : {0.5, 1.0, 2.0}) {
        for (const bool reverse : {false, true}) {
            TempoPlayback reader;
            reader.set(speed, true, false);
            std::size_t head = 0;
            if (reverse) {
                std::swap(pcm[0], pcm[2 * rate - 2]);
                std::swap(pcm[1], pcm[2 * rate - 1]);
            }
            for (unsigned int i = 0; i <= rate / speed; ++i) {
                float l = 0, r = 0;
                reader.read(pcm.data(), rate, 2, rate, head, reverse, l, r);
                if (i == 0 || i == rate / speed) check(l == 0.75f && r == -0.25f, "pulse without latency");
                else check(l == 0 && r == 0, "no repeated attack");
                reader.advance(head, rate, false);
            }
            if (reverse) {
                std::swap(pcm[0], pcm[2 * rate - 2]);
                std::swap(pcm[1], pcm[2 * rate - 1]);
            }
        }
    }
}

void midLoopHits(unsigned int rate) {
    std::vector<float> pcm(rate, 0);
    const unsigned int attack = rate / 2 + 113;
    pcm[attack] = 0.9f;
    for (const auto speed : {0.5, 2.0, 123.45 / 120.0}) {
        TempoPlayback reader;
        reader.set(speed, true, false);
        std::size_t head = 0;
        unsigned int hits = 0;
        for (unsigned int i = 0; i < rate / speed; ++i) {
            float l = 0, r = 0;
            reader.read(pcm.data(), rate, 1, rate, head, false, l, r);
            const auto expected = static_cast<unsigned int>(std::ceil(attack / speed));
            if (l != 0) {
                check(l == 0.9f && r == l && i == expected, "preserve onset after silence");
                ++hits;
            }
            reader.advance(head, rate, false);
        }
        check(hits == 1, "no missed or repeated hit");
    }
}

void leaveXfade(unsigned int rate) {
    auto pcm = tone(rate);
    TempoPlayback reader;
    std::size_t head = 0;
    reader.set(0.5, true, false);
    float previous = 0;
    for (unsigned int i = 0; i < 24000; ++i) {
        if (i == 18724) reader.set(1, false, false);
        float l = 0, r = 0;
        reader.read(pcm.data(), rate, 2, rate, head, false, l, r);
        check(std::abs(l - previous) < 0.08f, "no click leaving pitch lock");
        if (i > 19000) check(l == pcm[2 * head], "unity bypass after transition");
        previous = l;
        reader.advance(head, rate, false);
    }
}

void timing() {
    for (const auto ratio : {123.45 / 120.0, 120.0 / 123.45, 40.0 / 120.0, 2.0, 0.5}) {
        TempoPlayback reader;
        reader.set(ratio, true, false);
        std::size_t head = 0;
        unsigned int wraps = 0;
        for (unsigned int i = 1; i <= 1000000; ++i) {
            wraps += reader.advance(head, 97, false);
            check(std::abs(wraps * 97.0 + reader.position(head) - i * ratio) < 1e-7, "no cumulative drift");
        }
    }
}

void shortLoops() {
    for (std::size_t n = 1; n <= 127; ++n) {
        std::vector<float> loop(n, 0.25f);
        TempoPlayback reader;
        std::size_t head = 0;
        for (unsigned int i = 0; i < 4096; ++i) {
            if (i % 53 == 0) reader.set(0.03125 + (i % 32), true, i % 2 == 0);
            float l = 0, r = 0;
            reader.read(loop.data(), n, 1, 44100, head, true, l, r);
            check(l == 0.25f && r == l, "tiny mono reverse");
            reader.advance(head, n, false);
            check(head < n, "bounded cursor");
        }
    }
}

void fiveTracks() {
    static_assert(std::is_trivially_copyable_v<TempoPlayback>);
    constexpr unsigned int rate = 48000, block = 128;
    auto pcm = tone(rate);
    std::array<TempoPlayback, 5> tracks;
    std::array<std::size_t, 5> heads{};
    TempoPlayback reference;
    reference.set(0.5, true, false);
    std::size_t referenceHead = 0;
    std::array<double, 1500> elapsed{};
    double sum = 0;
    for (std::size_t k = 0; k < elapsed.size(); ++k) {
        const auto begin = std::chrono::steady_clock::now();
        for (std::size_t j = 0; j < tracks.size(); ++j) {
            auto& track = tracks[j];
            track.set(j == 0 ? 0.5 : 0.5 + 0.375 * j + (k % 11) * 0.001, true, false);
            for (unsigned int i = 0; i < block; ++i) {
                float l = 0, r = 0;
                track.read(pcm.data(), rate, 2, rate, heads[j], false, l, r);
                sum += l + r;
                track.advance(heads[j], rate, false);
            }
        }
        elapsed[k] = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - begin).count();
        for (unsigned int i = 0; i < block; ++i) {
            float l = 0, r = 0;
            reference.read(pcm.data(), rate, 2, rate, referenceHead, false, l, r);
            reference.advance(referenceHead, rate, false);
        }
        check(referenceHead == heads[0], "independent track phase");
        auto preview = tracks[0], expected = reference;
        float a = 0, b = 0, c = 0, d = 0;
        preview.read(pcm.data(), rate, 2, rate, heads[0], false, a, b);
        expected.read(pcm.data(), rate, 2, rate, referenceHead, false, c, d);
        check(a == c && b == d, "other tracks and duplicate settings preserve XFADE history");
    }
    check(std::isfinite(sum) && std::abs(sum) > 1e-5, "finite five-track output");
    std::sort(elapsed.begin(), elapsed.end());
    constexpr double budgetUs = 1e6 * block / rate;
    const auto late = std::count_if(elapsed.begin(), elapsed.end(), [=](double us) { return us > budgetUs; });
    std::printf("5 readers / %u frames, wall time us p99 %.2f p99.9 %.2f max %.2f over budget %zu/%zu\n",
        block, elapsed[1484], elapsed[1498], elapsed.back(), static_cast<std::size_t>(late), elapsed.size());
}
} // namespace

int main() {
    for (unsigned int rate : {44100U, 48000U}) {
        for (auto speed : {0.5, 1.0, 2.0, 123.45 / 120}) {
            sound(rate, speed, false);
            sound(rate, speed, true);
        }
        pulses(rate);
        midLoopHits(rate);
        leaveXfade(rate);
    }
    switching();
    timing();
    shortLoops();
    fiveTracks();
    return 0;
}
