#include "native_midi_clock.hpp"

#include <cstdio>
#include <cstdlib>
#include <string_view>
#include <vector>

using namespace webrc::native::midi;

static void check(bool valid, const char* message) {
    if (!valid) { std::fprintf(stderr, "%s\n", message); std::exit(EXIT_FAILURE); }
}

int main() {
    Follower rx;
    constexpr auto step = pulseMsBpm / 120.;
    auto at = 0.;
    check(rx.state() == std::string_view("waiting"), "empty receiver must wait");
    for (int i = 0; i <= 120; ++i) {
        at = step * i;
        if (i == 67) continue;
        rx.pulse(std::round(at), at / 500.);
        if (i == 40) rx.pulse(at + 1., at / 500.);
    }
    check(rx.state() == std::string_view("locked") && std::abs(rx.bpm() - 120.) < .1,
          "quantized 120 BPM, one duplicate and a missing pulse");
    check(rx.missing == 1 && rx.duplicates == 1, "drop and duplicate counters");
    rx.poll(at + 249.);
    check(rx.state() == std::string_view("locked"), "early dropout");
    rx.poll(at + 251.);
    check(rx.state() == std::string_view("hold") && rx.command() == rx.bpm(), "hold stable BPM");
    at += 1500.;
    rx.pulse(at, 8.);
    check(rx.state() == std::string_view("relocking"), "recovery window");
    for (int i = 1; i <= 96; ++i) {
        auto last = rx.bpm();
        at += pulseMsBpm / 100.;
        rx.pulse(at, 8. + i / 24.);
        check(std::abs(rx.bpm() - last) <= .75001, "tempo changed abruptly on recovery");
    }
    check(rx.state() == std::string_view("locked") && std::abs(rx.bpm() - 100.) < .01, "relock");
    Follower phase;
    for (int i = 0; i < 48; ++i) phase.pulse(i * step, (i + .25) / 24.);
    check(phase.command() < 120. && phase.command() > 118., "phase should nudge, not seek");

    Follower slip;
    double local = 0.;
    for (int i = 0; i < 28800; ++i) {
        slip.pulse(i * step, local / pulsesPerQuarter);
        if (i == 256) local -= 2.;
        local += slip.bpm() ? slip.command() / 120. : 1.;
    }
    check(std::abs(local - 28800.) < .01, "recover whole pulse drift without a new MIDI Start");
    slip.resetPhase();
    slip.pulse(28800. * step, 0.);
    check(std::abs(slip.command() - 120.) < .01, "new stream must not inherit the old cursor");

    // The sender delivered every clock. Five late timestamps followed by
    // short intervals must not accumulate five imaginary pulses of phase.
    Follower jitter;
    double rendered = 0., previous = 0.;
    constexpr double period = pulseMsBpm / 128.;
    for (int i = 0; i <= 30720; ++i) {
        const double delay = i >= 100 && i <= 500 && i % 100 == 0 ? 15. :
                             i == 600 ? period : 0.;
        const double arrival = std::round(i * period + delay);
        const double rate = jitter.bpm() ? jitter.command() : 128.;
        rendered += (arrival - previous) * rate / 60000.;
        if (i == 3000) rendered -= 2.; // ASIO cursor paused while F8 continued
        jitter.pulse(arrival, rendered);
        previous = arrival;
    }
    check(jitter.missing >= 5 && jitter.duplicates > 0, "exercise both interval outliers");
    check(std::abs(rendered * pulsesPerQuarter - 30720.) < .1,
          "batched F8 delivery must not add or discard phase ticks");

    Transmitter tx;
    std::vector<std::uint8_t> messages;
    auto send = [&](std::uint8_t byte) { messages.push_back(byte); };
    for (int ms = 0; ms < 1000; ++ms)
        tx.advance(ms, true, ms < 500, (ms / 4 * 4) / 500., 120., send);
    check(messages.size() == 50 && messages[0] == startByte && messages[1] == clockByte &&
          messages[25] == stopByte, "24 PPQN with one start/stop, clock continues while stopped");
    tx.advance(2000., true, false, 4., 120., send);
    tx.advance(2001., true, false, 4., 120., send);
    check(messages.size() == 51 && tx.skipped == 48, "no catch-up burst after a late wakeup");
    tx.advance(2500., true, false, 4., 120., send);
    tx.advance(3000., true, false, 4., 120., send);
    check(messages.size() == 52, "interpolate at most one pulse on a stalled stream");
    tx.advance(4000., true, true, 8., 120., send);
    tx.advance(4001., false, false, 0., 120., send);
    tx.advance(4002., false, false, 0., 120., send);
    check(messages.back() == stopByte && messages.size() == 55, "stop once on audio loss");

    // Simulate a 1 ms sender, 4 ms callback, and fractional BPM for 60 s.
    Transmitter fractional;
    std::vector<double> errors;
    for (int ms = 0; ms < 60000; ++ms) {
        constexpr auto bpm = 123.45;
        fractional.advance(ms, true, false, (ms / 4 * 4) * bpm / 60000., bpm,
            [&](std::uint8_t byte) {
                check(byte == clockByte, "F8 only");
                errors.push_back(std::abs(ms - static_cast<double>(errors.size()) * pulseMsBpm / bpm));
            });
    }
    check(errors.size() == 2963 && fractional.skipped == 0, "fractional BPM drift");
    std::sort(errors.begin(), errors.end());
    check(errors.back() < 1.001, "clock jitter");
    std::printf("Simulated F8 timing ms: p50 %.3f p99 %.3f max %.3f, %zu pulses, no skips\n",
                errors[errors.size()/2], errors[errors.size()*99/100], errors.back(), errors.size());
}
