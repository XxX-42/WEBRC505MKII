#include "native_route_matrix.hpp"
#include <cassert>
#include <memory>
#include <iostream>

using namespace webrc::native;

int main() {
    auto m = std::make_unique<DeskRouteMatrix>();
    m->clear(2);
    DeskAudioRoute route;
    route.connected = true; route.tracks = 1; route.gain = .5f;
    const auto p = DeskRouteControl::unpack(DeskRouteControl::pack(route));
    assert(p.gain == .5f && p.sides == 3 && p.tracks == 1 && p.thru && p.rhythm);
    const float mic[4]{.1f, .1f, .2f, .2f};
    const float keys[4]{.5f, -.5f, .25f, -.25f};
    m->capture(p, mic, 2);
    m->capture({2U, 3U, false, false, 1.0f}, keys, 2);
    assert(m->distinct == 31U && m->customThru);
    for (unsigned i=0; i<4; ++i) {
        assert(m->input[i] == mic[i] + keys[i]);
        assert(m->thru[i] == mic[i]);
        assert(m->records[0][i] == mic[i]);
        assert(m->records[1][i] == keys[i]);
        assert(m->records[2][i] == 0.0f);
        m->stems[0][i] = mic[i]; m->stems[1][i] = keys[i];
        m->monitor[i] = .25f; m->rhythm[i] = .1f;
    }
    float out[4]{};
    const auto peak = m->render({2U, 2U, false, false, .5f}, out, 2);
    assert(peak == .25f && out[0] == 0.0f && out[1] == -.25f);
    m->render(p, out, 2);
    assert(std::fabs(out[0] - .225f) < 1e-6f);
    route.connected = false;
    assert(DeskRouteControl::pack(route) == 0U);

    auto queue = std::make_unique<DeskClockQueue>();
    float data[130];
    std::fill_n(data, 130, .5f);
    float samples[128];
    queue->push(data, 64);
    assert(!queue->pull(samples, 64, 128));
    // Independent clocks with a source running 156 parts per million fast.
    for (unsigned block = 0; block < 20000; ++block) {
        queue->push(data, block % 100 == 0 ? 65U : 64U);
        assert(queue->pull(samples, 64, 128));
        assert(samples[0] == .5f && samples[127] == .5f);
    }
    assert(queue->underruns.load() == 0 && queue->overruns.load() == 0);
    assert(queue->driftPpm.load() > 20 && queue->driftPpm.load() < 350);
    queue->discard();
    assert(!queue->pull(samples,64,128) && samples[127] == 0.0f);
    std::cout << "Desk routing and drift compensation passed.\n";
}
