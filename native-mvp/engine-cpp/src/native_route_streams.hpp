#pragma once
#include "native_audio_core.hpp"

#include <chrono>
#include <thread>

namespace webrc::native {

// Devices never advance different copies of the looper. One duplex, output,
// or input callback owns it. Peers exchange only preallocated stereo blocks.
class NativeRouteStreams {
    using Clock = std::chrono::steady_clock;
    using Render = int (*)(void*, void*, unsigned, double, RtAudioStreamStatus, void*);
    static std::int64_t nowMs() noexcept {
        return std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now().time_since_epoch()).count();
    }
    struct Device;
    struct Port {
        DeskAudioRoute route;
        Device* device = nullptr;
        unsigned offset = 0U;
        std::atomic<unsigned> control{0};
        std::atomic<float> level{0};
        DeskRouteMatrix::Stereo hardware{}, mixer{};
        DeskClockQueue queue;
        std::string failure;

        void read(const float* input, unsigned stride, unsigned frames, DeskRouteControl ctl) noexcept {
            float peak = 0;
            for (unsigned i = 0; i < frames; ++i) {
                for (unsigned ch = 0; ch < 2; ++ch) {
                    const float s = input && (ctl.sides & (1U << ch))
                        ? input[i * stride + offset + (route.channelCount == 1 ? 0U : ch)] * ctl.gain : 0.0f;
                    const float v = std::isfinite(s) ? s : 0.0f;
                    hardware[i * 2 + ch] = v;
                    peak = std::max(peak, std::fabs(v));
                }
            }
            level.store(std::min(1.0f, peak), std::memory_order_relaxed);
        }
        void write(float* output, unsigned stride, const float* stereo, unsigned frames) noexcept {
            if (!output) return;
            for (unsigned i = 0; i < frames; ++i) {
                float* const dest = output + i * stride + offset;
                if (route.channelCount == 1U) {
                    dest[0] += (stereo[2U*i] + stereo[2U*i+1U]) * 0.5f;
                } else {
                    dest[0] += stereo[2U*i];
                    dest[1] += stereo[2U*i+1U];
                }
            }
        }
    };
    struct Device {
        NativeRouteStreams* owner = nullptr;
        std::string id, name;
        bool asio = false;
        unsigned frames = 0U;
        RtAudio::StreamParameters in{}, out{};
        std::vector<Port*> ports;
        std::unique_ptr<RtAudio> driver;
        std::atomic<std::int64_t> lastTick{0};
        std::string failure;

        void close() noexcept {
            if (!driver) return;
            if (!asio && driver->isStreamRunning()) driver->stopStream();
            if (driver->isStreamOpen()) driver->closeStream();
            driver.reset();
        }
        ~Device() { close(); }
        bool online(std::int64_t now) const noexcept {
            const auto tick = lastTick.load(std::memory_order_acquire);
            return tick != 0 && now - tick < 500;
        }
    };
    std::vector<std::unique_ptr<Port>> ports_;
    std::vector<std::unique_ptr<Device>> devices_;
    Device* primary_ = nullptr;
    unsigned sampleRate_ = 0, masterFrames_ = 128;
    Render render_ = nullptr;
    void* context_ = nullptr;
    std::thread fallback_;
    std::atomic<bool> stopping_{false}, enabled_{false};
    std::atomic_flag rendering_ = ATOMIC_FLAG_INIT;
    struct GroupChange {
        std::unique_ptr<DeskRouteFx>* owner = nullptr;
        std::unique_ptr<DeskRouteFx> prepared;
        std::array<unsigned, 32> controls{};
        std::atomic<bool> applied{false};
    };
    std::atomic<GroupChange*> pendingGroups_{nullptr};

    static int callback(void* out, void* in, unsigned frames, double, RtAudioStreamStatus flags, void* user) noexcept {
        auto& d = *static_cast<Device*>(user);
        auto& graph = *d.owner;
        auto* output = static_cast<float*>(out);
        auto* input = static_cast<const float*>(in);
        if (output) std::fill_n(output, static_cast<std::size_t>(frames) * d.out.nChannels, 0.0f);
        if (!frames || frames > DeskRouteMatrix::maxFrames || graph.stopping_.load(std::memory_order_acquire)) return 0;
        d.lastTick.store(nowMs(), std::memory_order_release);
        if (!graph.enabled_.load(std::memory_order_acquire)) return 0;
        if (&d == graph.primary_) {
            graph.render(input, output, frames, flags);
        } else {
            for (auto* p : d.ports) {
                const auto ctl = DeskRouteControl::unpack(p->control.load(std::memory_order_acquire));
                if (p->route.input) {
                    if (!ctl.sides) continue;
                    p->read(input, d.in.nChannels, frames, ctl);
                    p->queue.push(p->hardware.data(), frames);
                } else if (ctl.sides) {
                    p->queue.pull(p->hardware.data(), frames, 2U * std::max(frames, graph.masterFrames_));
                    p->write(output, d.out.nChannels, p->hardware.data(), frames);
                } else p->queue.discard();
            }
        }
        if (output) for (std::size_t i = 0; i < static_cast<std::size_t>(frames) * d.out.nChannels; ++i)
            output[i] = std::clamp(output[i], -1.0f, 1.0f);
        return 0;
    }

    void render(const float* input, float* output, unsigned frames, RtAudioStreamStatus flags) noexcept {
        // A returning hardware callback never races the holdover clock.
        if (rendering_.test_and_set(std::memory_order_acquire)) return;
        if (pendingGroups_.load(std::memory_order_acquire)) {
            if (auto* change = pendingGroups_.exchange(nullptr, std::memory_order_acq_rel)) {
                change->owner->swap(change->prepared);
                for (std::size_t i = 0; i < ports_.size(); ++i)
                    ports_[i]->control.store(change->controls[i], std::memory_order_release);
                change->applied.store(true, std::memory_order_release);
            }
        }
        matrix.clear(frames);
        unsigned bit = 0U;
        for (auto& p : ports_) {
            bit = bit ? bit << 1U : 1U;
            if (!p->route.input || !p->device) continue;
            const auto ctl = DeskRouteControl::unpack(p->control.load(std::memory_order_acquire));
            if (!ctl.sides) { p->queue.discard(); continue; }
            if (p->device->online(nowMs())) matrix.liveInputs |= bit;
            if (p->device == primary_) {
                p->read(input, primary_->in.nChannels, frames, ctl);
                matrix.capture(ctl, p->hardware.data(), frames);
            } else {
                p->queue.pull(p->mixer.data(), frames, 2U * std::max(frames, p->device->frames));
                matrix.capture(ctl, p->mixer.data(), frames);
            }
        }
        render_(matrix.master.data(), matrix.input.data(), frames, 0.0, flags, context_);
        for (auto& p : ports_) {
            if (p->route.input || !p->device) continue;
            const auto ctl = DeskRouteControl::unpack(p->control.load(std::memory_order_acquire));
            if (!ctl.sides) continue;
            const auto peak = matrix.render(ctl, p->mixer.data(), frames);
            p->level.store(peak, std::memory_order_relaxed);
            if (p->device == primary_) p->write(output, primary_->out.nChannels, p->mixer.data(), frames);
            else if (p->device->online(nowMs())) p->queue.push(p->mixer.data(), frames);
        }
        rendering_.clear(std::memory_order_release);
    }
    void holdover() noexcept {
        const auto block = std::chrono::nanoseconds(1000000000LL * masterFrames_ / sampleRate_);
        const auto threshold = std::max<std::int64_t>(50, block.count() * 3LL / 1000000);
        auto next = Clock::now();
        while (!stopping_.load(std::memory_order_acquire)) {
            if (primary_ && nowMs() - primary_->lastTick.load(std::memory_order_acquire) < threshold) {
                std::this_thread::sleep_for(std::chrono::milliseconds(10));
                next = Clock::now();
                continue;
            }
            render(nullptr, nullptr, masterFrames_, 0U);
            next = std::max(next + block, Clock::now());
            std::this_thread::sleep_until(next);
        }
    }
    static void extend(RtAudio::StreamParameters& params, unsigned start, unsigned count) {
        const unsigned end = std::max(params.firstChannel + params.nChannels, start + count);
        params.firstChannel = params.nChannels ? std::min(params.firstChannel, start) : start;
        params.nChannels = end - params.firstChannel;
    }
    void openDevice(Device& d, unsigned requested) {
        const auto api = d.asio ? RtAudio::WINDOWS_ASIO : RtAudio::WINDOWS_WASAPI;
        d.driver = std::make_unique<RtAudio>(api);
        if (d.driver->getCurrentApi() != api) { d.failure = "Backend unavailable."; return; }
        const auto ids = d.driver->getDeviceIds();
        const auto it = std::find_if(ids.begin(), ids.end(), [&](unsigned id) {
            return d.id == std::string(d.asio ? "ASIO:" : "WASAPI:") + std::to_string(id);
        });
        if (it == ids.end()) { d.failure = "Device is offline."; return; }
        const auto info = d.driver->getDeviceInfo(*it);
        if (!d.name.empty() && d.name != info.name) {
            d.failure = "Device name changed."; return;
        }
        // A missing pair on an interface must not silence its other pairs.
        d.ports.erase(std::remove_if(d.ports.begin(), d.ports.end(), [&](Port* p) {
            const auto& r = p->route;
            const auto channels = r.input ? info.inputChannels : info.outputChannels;
            if (r.channel - 1U + r.channelCount > channels) {
                p->failure = "Requested channels are unavailable.";
                p->device = nullptr;
                return true;
            }
            extend(r.input ? d.in : d.out, r.channel - 1U, r.channelCount);
            return false;
        }), d.ports.end());
        if (d.ports.empty()) { d.failure = "Requested channels are unavailable."; return; }
        d.in.deviceId = d.out.deviceId = *it;
        for (auto* p : d.ports)
            p->offset = p->route.channel - 1U - (p->route.input ? d.in : d.out).firstChannel;
        d.frames = requested || d.asio ? requested : 128U;
        RtAudio::StreamOptions options;
        options.flags = RTAUDIO_SCHEDULE_REALTIME | RTAUDIO_MINIMIZE_LATENCY;
        if (d.driver->openStream(d.out.nChannels ? &d.out : nullptr, d.in.nChannels ? &d.in : nullptr,
            RTAUDIO_FLOAT32, sampleRate_, &d.frames, callback, &d, &options) != RTAUDIO_NO_ERROR ||
            !d.frames || d.frames > DeskRouteMatrix::maxFrames || d.driver->startStream() != RTAUDIO_NO_ERROR) {
            d.failure = d.driver->getErrorText();
            if (d.failure.empty()) d.failure = "Failed to open device.";
            d.close();
        }
    }
public:
    DeskRouteMatrix matrix;
    ~NativeRouteStreams() {
        stopping_.store(true, std::memory_order_release);
        if (fallback_.joinable()) fallback_.join();
        for (auto& device : devices_) device->close();
    }
    template<class Prepare>
    bool update(const std::vector<DeskAudioRoute>& routes, std::unique_ptr<DeskRouteFx>& owner, Prepare prepare) {
        if (routes.size() != ports_.size()) return false;
        bool groupsChanged = false;
        for (std::size_t i = 0; i < ports_.size(); ++i) {
            const auto& p = *ports_[i];
            groupsChanged |= p.route.tracks != routes[i].tracks || (p.route.input && p.route.thru != routes[i].thru);
            if (!p.route.sameStream(routes[i]) ||
                (routes[i].connected && (!p.device || !p.device->online(nowMs())))) return false;
        }
        if (groupsChanged) {
            // Prepare new filter/delay state away from the audio thread and
            // transfer ownership together with the masks at one block edge.
            GroupChange change;
            change.owner = &owner;
            change.prepared = std::make_unique<DeskRouteFx>();
            if (!prepare(*change.prepared)) return false;
            for (std::size_t i = 0; i < ports_.size(); ++i)
                change.controls[i] = DeskRouteControl::pack(routes[i]);
            pendingGroups_.store(&change, std::memory_order_release);
            const auto deadline = Clock::now() + std::chrono::milliseconds(750);
            while (!change.applied.load(std::memory_order_acquire)) {
                if (Clock::now() >= deadline && pendingGroups_.exchange(nullptr, std::memory_order_acq_rel)) return false;
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            for (std::size_t i = 0; i < ports_.size(); ++i) {
                ports_[i]->route.tracks = routes[i].tracks;
                ports_[i]->route.thru = routes[i].thru;
            }
            return true;
        }
        for (std::size_t i = 0; i < ports_.size(); ++i)
            ports_[i]->control.store(DeskRouteControl::pack(routes[i]), std::memory_order_release);
        return true;
    }
    unsigned quantum() const noexcept { return masterFrames_; }
    bool hasHardware() const noexcept { return primary_ != nullptr; }

    bool start(const EngineConfig& config, Render renderFn, void* context, std::string& error) {
        sampleRate_ = config.sampleRate;
        masterFrames_ = config.bufferFrames ? config.bufferFrames : 128U;
        context_ = context;
        render_ = renderFn;
        for (const auto& route : *config.audioRoutes) {
            auto& p = *ports_.emplace_back(std::make_unique<Port>());
            p.route = route;
            p.control.store(DeskRouteControl::pack(route));
            if (!route.connected) continue;
            const auto it = std::find_if(devices_.begin(), devices_.end(), [&](const auto& d) {
                return d->id == route.deviceId;
            });
            if (it == devices_.end()) {
                auto& d = *devices_.emplace_back(std::make_unique<Device>());
                d.owner = this;
                d.id = route.deviceId; d.name = route.deviceName;
                d.asio = route.backend == "ASIO";
                p.device = &d;
            } else p.device = it->get();
            auto& d = *p.device;
            if (!route.deviceName.empty()) {
                if (d.name.empty()) d.name = route.deviceName;
                else if (d.name != route.deviceName) { error = "Conflicting route device names."; return false; }
            }
            d.ports.push_back(&p);
        }
        for (auto& d : devices_) {
            try { openDevice(*d, config.bufferFrames); }
            catch (const std::exception& e) { d->failure = e.what(); d->close(); }
        }
        // Only callbacks that actually arrived count as live clocks.
        const auto until = Clock::now() + std::chrono::milliseconds(3500);
        for (auto& d : devices_) {
            if (!d->failure.empty()) continue;
            while (!d->lastTick.load() && Clock::now() < until) std::this_thread::sleep_for(std::chrono::milliseconds(2));
            if (!d->online(nowMs())) { d->failure = "Device did not deliver audio."; d->close(); continue; }
            if (!primary_ || d->asio || (!primary_->asio && d->out.nChannels && !primary_->out.nChannels))
                primary_ = d.get();
        }
        // Keep the graph and the transport clock when every device is missing.
        // Rolling back here could send audio to an already unplugged route.
        if (primary_) masterFrames_ = primary_->frames;
        enabled_.store(true, std::memory_order_release);
        fallback_ = std::thread([this] { holdover(); });
        return true;
    }
    std::vector<DeskRouteStatus> status() const {
        std::vector<DeskRouteStatus> report;
        const auto now = nowMs();
        for (const auto& p : ports_) {
            const bool requested = p->control.load() != 0;
            const auto* d = p->device;
            const bool online = requested && d && d->online(now);
            report.push_back({p->route.portId, online, online ? p->level.load() : 0.0f,
                p->queue.underruns.load(), p->queue.overruns.load(), static_cast<double>(p->queue.driftPpm.load()),
                !requested || online ? "" : !p->failure.empty() ? p->failure :
                    d && !d->failure.empty() ? d->failure : "Device is offline."});
        }
        return report;
    }
};
} // namespace webrc::native
