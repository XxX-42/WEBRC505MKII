#if defined(_WIN32) && !defined(NATIVE_BRIDGE_SIMULATION_ONLY)
#define WEBRC_WINMM_MIDI
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <mmsystem.h>
#endif

#include "native_midi_host.hpp"
#include "native_midi_clock.hpp"
#include "native_audio_core.hpp"
#include "httplib.h"
#include "nlohmann/json.hpp"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <thread>
#include <vector>

namespace webrc::native {
namespace {
using json = nlohmann::json;
using namespace midi;

double nowMs() noexcept {
    return std::chrono::duration<double, std::milli>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}

struct Port {
    std::string id, name;
    unsigned index;
};

#if defined(WEBRC_WINMM_MIDI)
std::string utf8(const wchar_t* name) {
    char result[MAXPNAMELEN * 4]{};
    WideCharToMultiByte(CP_UTF8, 0, name, -1, result, sizeof(result), nullptr, nullptr);
    return result;
}

template<typename Caps>
Port describe(const Caps& caps, unsigned index, bool input) {
    const auto name = utf8(caps.szPname);
    const auto id = (input ? "in:" : "out:") + std::to_string(index) + ":" +
        std::to_string(caps.wMid) + ":" + std::to_string(caps.wPid) + ":" + name;
    return {id, name, index};
}
#endif

std::vector<Port> ports(bool input) {
    std::vector<Port> result;
#if defined(WEBRC_WINMM_MIDI)
    const auto count = input ? midiInGetNumDevs() : midiOutGetNumDevs();
    for (unsigned i = 0; i < count; ++i) {
        MIDIINCAPSW in{};
        MIDIOUTCAPSW out{};
        if (input && midiInGetDevCapsW(i, &in, sizeof(in)) == MMSYSERR_NOERROR)
            result.push_back(describe(in, i, true));
        if (!input && midiOutGetDevCapsW(i, &out, sizeof(out)) == MMSYSERR_NOERROR)
            result.push_back(describe(out, i, false));
    }
#elif defined(NATIVE_BRIDGE_SIMULATION_ONLY)
    if (input) result.push_back({"sim:in", "SIMULATION ONLY A", 0});
    else result = {{"sim:out", "SIMULATION ONLY B", 0}, {"sim:echo", "SIMULATION ONLY A", 1}};
#else
    (void)input;
#endif
    return result;
}

struct Catalog {
    std::vector<Port> inputs = ports(true), outputs = ports(false);
    static const Port* find(const std::vector<Port>& list, const std::string& id) {
        for (const auto& port : list) if (id == port.id) return &port;
        return nullptr;
    }
    static json list(const std::vector<Port>& items) {
        auto result = json::array();
        for (const auto& item : items) result.push_back({{"id", item.id}, {"name", item.name}});
        return result;
    }
};

struct Event { std::uint8_t byte; double time; };

// The driver callback only filters short messages and writes to a bounded
// per-input SPSC queue. It never touches the core, the HTTP lock or WinMM.
struct Input {
    std::array<Event, 256> queue{};
    std::atomic<unsigned> write{0}, read{0}, dropped{0};

    void push(Event event) noexcept {
        const unsigned i = write.load(std::memory_order_relaxed);
        if (i - read.load(std::memory_order_acquire) >= queue.size()) { ++dropped; return; }
        queue[i % queue.size()] = event;
        write.store(i + 1, std::memory_order_release);
    }
    bool pop(Event& event) noexcept {
        const unsigned i = read.load(std::memory_order_relaxed);
        if (i == write.load(std::memory_order_acquire)) return false;
        event = queue[i % queue.size()];
        read.store(i + 1, std::memory_order_release);
        return true;
    }

#if defined(WEBRC_WINMM_MIDI)
    HMIDIIN handle = nullptr;
    double start = 0.;
    std::uint32_t previous = 0;

    static void CALLBACK callback(HMIDIIN, UINT type, DWORD_PTR context, DWORD_PTR data, DWORD_PTR stamp) {
        if (type != MIM_DATA && type != MIM_MOREDATA) return;
        const auto byte = static_cast<std::uint8_t>(data);
        if (byte != clockByte && byte != startByte && byte != stopByte) return;
        auto& self = *reinterpret_cast<Input*>(context);
        const auto elapsed = static_cast<std::uint32_t>(stamp);
        if (elapsed < self.previous && self.previous - elapsed > 0x80000000u)
            self.start += 4294967296.;
        self.previous = elapsed;
        self.push({byte, self.start + elapsed});
    }
    ~Input() {
        if (handle) { midiInStop(handle); midiInReset(handle); midiInClose(handle); }
    }
    bool open(const Port& port) {
        if (midiInOpen(&handle, port.index, reinterpret_cast<DWORD_PTR>(&callback),
                       reinterpret_cast<DWORD_PTR>(this), CALLBACK_FUNCTION) != MMSYSERR_NOERROR) return false;
        MIDIINCAPSW caps{};
        if (midiInGetDevCapsW(reinterpret_cast<UINT_PTR>(handle), &caps, sizeof(caps)) != MMSYSERR_NOERROR ||
            describe(caps, port.index, true).id != port.id) return false;
        start = nowMs();
        return midiInStart(handle) == MMSYSERR_NOERROR;
    }
#else
    bool open(const Port&) { return true; }
#endif
};

struct Output {
#if defined(WEBRC_WINMM_MIDI)
    HMIDIOUT handle = nullptr;
    ~Output() { if (handle) midiOutClose(handle); }
    bool open(const Port& port) {
        if (midiOutOpen(&handle, port.index, 0, 0, CALLBACK_NULL) != MMSYSERR_NOERROR) return false;
        MIDIOUTCAPSW caps{};
        return midiOutGetDevCapsW(reinterpret_cast<UINT_PTR>(handle), &caps, sizeof(caps)) == MMSYSERR_NOERROR &&
            describe(caps, port.index, false).id == port.id;
    }
    bool send(std::uint8_t byte) { return midiOutShortMsg(handle, byte) == MMSYSERR_NOERROR; }
#else
    bool open(const Port&) { return true; }
    bool send(std::uint8_t) { return true; }
#endif
};

struct Settings {
    std::string inputId, outputId, startMode = "off";
    bool receive = false, send = false;
};

void respond(httplib::Response& response, int status, const json& body) {
    response.status = status;
    response.set_header("Cache-Control", "no-store");
    response.set_content(body.dump(), "application/json");
}

} // namespace

struct NativeMidiHost::Impl {
    NativeAudioCore& engine;
    std::mutex mutex;
    std::condition_variable wake;
    std::string incarnation, error;
    bool quit = false, outputFault = false;
    std::unique_ptr<Input> input;
    std::unique_ptr<Output> output;
    Settings settings;
    Follower follower;
    Transmitter transmitter;
    std::uint64_t revision = 0, pulsesIn = 0, startsIn = 0, stopsIn = 0;
    std::uint64_t pulsesOut = 0, startsOut = 0, stopsOut = 0, rejected = 0;
    double appliedTempo = 0., lastTransportTime = -1000.;
    std::uint8_t lastTransport = 0;
    bool audioRunning = false;
#if defined(NATIVE_BRIDGE_SIMULATION_ONLY)
    std::array<Event, 256> sent{};
    std::size_t sentCount = 0;
#endif
    std::thread thread;

    explicit Impl(NativeAudioCore& core) : engine(core), thread([this]{ run(); }) {}

    ~Impl() {
        { std::lock_guard<std::mutex> lock(mutex); quit = true; }
        wake.notify_one();
        thread.join();
        finishOutput();
        if (appliedTempo > 0.) engine.setMidiTempo(0.);
    }

    void send(std::uint8_t byte) {
        if (outputFault) return;
        if (!output->send(byte)) {
            outputFault = true;
            error = "MIDI output failed. Check the device and reselect the port.";
            return;
        }
        if (byte == clockByte) ++pulsesOut;
        if (byte == startByte) ++startsOut;
        if (byte == stopByte) ++stopsOut;
#if defined(NATIVE_BRIDGE_SIMULATION_ONLY)
        sent[sentCount++ % sent.size()] = {byte, nowMs()};
#endif
    }

    void finishOutput() {
        // Pair only a Start actually sent by this host. No scheduled messages
        // remain on a disabled/replaced device and no global controller reset.
        if (output && transmitter.playing()) send(stopByte);
        transmitter = {};
    }

    void process() {
        const auto snapshot = engine.midiSnapshot();
        const auto now = nowMs();
        if (snapshot.audioRunning != audioRunning) {
            follower.resetPhase();
            appliedTempo = 0.;
            audioRunning = snapshot.audioRunning;
            lastTransport = 0;
        }
        if (input) {
            Event message{};
            while (input->pop(message)) {
                if (message.byte == clockByte) {
                    ++pulsesIn;
                    const auto position = snapshot.quarterNotes -
                        std::max(0., now - message.time) * snapshot.bpm / 60000.;
                    follower.pulse(message.time, position);
                    continue;
                }
                const bool start = message.byte == startByte;
                if (start) ++startsIn; else ++stopsIn;
                if (settings.startMode == "off" || !audioRunning) continue;
                if (lastTransport == message.byte && message.time - lastTransportTime < 80.) continue;
                if (engine.applyMidiTransport(start, settings.startMode == "all")) {
                    lastTransport = message.byte;
                    lastTransportTime = message.time;
                } else {
                    ++rejected;
                    error = "Audio core rejected the MIDI transport command.";
                }
            }
            follower.poll(now);
        }
        const double tempo = follower.command();
        if (audioRunning && std::abs(appliedTempo - tempo) >= .01) {
            if (engine.setMidiTempo(tempo)) appliedTempo = tempo;
        }
        if (output && !outputFault) {
            transmitter.advance(now, audioRunning, snapshot.transportRunning,
                                snapshot.quarterNotes, snapshot.bpm, [this](auto byte){ send(byte); });
        }
    }

    void run() {
#if defined(WEBRC_WINMM_MIDI)
        bool timer = false;
#endif
        std::unique_lock<std::mutex> lock(mutex);
        while (!quit) {
            const bool active = input || (output && !outputFault) || appliedTempo > 0.;
#if defined(WEBRC_WINMM_MIDI)
            if (active && !timer) timer = timeBeginPeriod(1) == TIMERR_NOERROR;
            if (!active && timer) { timeEndPeriod(1); timer = false; }
#endif
            if (!active) { wake.wait(lock); continue; }
            process();
            wake.wait_for(lock, std::chrono::milliseconds(1));
        }
#if defined(WEBRC_WINMM_MIDI)
        if (timer) timeEndPeriod(1);
#endif
    }

    json state(const Catalog& catalog) const {
        const auto snapshot = engine.midiSnapshot();
        auto problem = error;
        if (input && !Catalog::find(catalog.inputs, settings.inputId))
            problem = "Selected MIDI input disconnected.";
        if (output && !Catalog::find(catalog.outputs, settings.outputId))
            problem = "Selected MIDI output disconnected.";
        return {
            {"hostIncarnationId", incarnation}, {"revision", revision},
            {"inputs", Catalog::list(catalog.inputs)}, {"outputs", Catalog::list(catalog.outputs)},
            {"inputId", settings.inputId}, {"outputId", settings.outputId},
            {"receive", settings.receive}, {"send", settings.send}, {"startMode", settings.startMode},
            {"error", problem.empty() ? json(nullptr) : json(problem)},
            {"receiving", input && Catalog::find(catalog.inputs, settings.inputId)},
            {"transmitting", output && !outputFault && snapshot.audioRunning &&
                Catalog::find(catalog.outputs, settings.outputId)},
            {"audioRunning", snapshot.audioRunning}, {"transportRunning", snapshot.transportRunning},
            {"quarterNotes", snapshot.quarterNotes}, {"liveBpm", snapshot.bpm},
            {"clock", input ? follower.state() : "off"},
            {"bpm", follower.bpm() > 0. ? json(follower.bpm()) : json(nullptr)},
            {"pulsesIn", pulsesIn}, {"startsIn", startsIn}, {"stopsIn", stopsIn},
            {"pulsesOut", pulsesOut}, {"startsOut", startsOut}, {"stopsOut", stopsOut},
            {"skippedPulses", transmitter.skipped}, {"missingPulses", follower.missing},
            {"duplicatePulses", follower.duplicates}, {"droppedInput", input ? input->dropped.load() : 0U},
            {"transportRejected", rejected}
        };
    }

    std::string configure(const Settings& next, const Catalog& catalog) {
        const auto* in = Catalog::find(catalog.inputs, next.inputId);
        const auto* out = Catalog::find(catalog.outputs, next.outputId);
        // Open and validate every candidate before touching a live connection.
        // A send-only edit must never reset the receive PLL, or vice versa.
        const bool changeIn = next.receive != settings.receive || next.inputId != settings.inputId;
        const bool changeOut = next.send != settings.send || next.outputId != settings.outputId;
        // A disconnected peer must not prevent switching the other side OFF.
        // A new duplex connection still requires two identifiable endpoints.
        if (next.receive && !in && (changeIn || next.send)) return "Select an available MIDI input.";
        if (next.send && !out && (changeOut || next.receive)) return "Select an available MIDI output.";
        if (next.receive && next.send && in->name == out->name)
            return "MIDI input and output must be different devices to avoid feedback.";
        std::unique_ptr<Input> newIn;
        std::unique_ptr<Output> newOut;
        if (changeIn && next.receive) {
            newIn = std::make_unique<Input>();
            if (!newIn->open(*in)) return "Could not open the selected MIDI input.";
        }
        if (changeOut && next.send) {
            newOut = std::make_unique<Output>();
            if (!newOut->open(*out)) return "Could not open the selected MIDI output.";
        }
        if (!outputFault || changeOut) error.clear();
        if (changeOut) {
            finishOutput();
            output = std::move(newOut);
            outputFault = false;
        }
        if (changeIn) {
            input = std::move(newIn);
            follower = {};
            engine.setMidiTempo(0.);
            appliedTempo = 0.;
        }
        if (changeIn || next.startMode != settings.startMode) lastTransport = 0;
        settings = next;
        ++revision;
        wake.notify_one();
        return {};
    }

    void update(const httplib::Request& request, httplib::Response& response) {
        const auto body = json::parse(request.body, nullptr, false);
        if (!body.is_object() || body.size() != (body.contains("revision") ? 6U : 5U) ||
            !body.contains("inputId") || !body.at("inputId").is_string() ||
            !body.contains("outputId") || !body.at("outputId").is_string() ||
            !body.contains("receive") || !body.at("receive").is_boolean() ||
            !body.contains("send") || !body.at("send").is_boolean() ||
            !body.contains("startMode") || !body.at("startMode").is_string() ||
            (body.contains("revision") && !body.at("revision").is_number_unsigned())) {
            respond(response, 400, {{"error", "Invalid MIDI settings."}});
            return;
        }
        const Settings next{body.at("inputId").get<std::string>(), body.at("outputId").get<std::string>(),
            body.at("startMode").get<std::string>(), body.at("receive").get<bool>(), body.at("send").get<bool>()};
        if ((next.startMode != "off" && next.startMode != "rhythm" && next.startMode != "all") ||
            next.inputId.size() > 256 || next.outputId.size() > 256) {
            respond(response, 400, {{"error", "Invalid MIDI port ID or Start mode."}});
            return;
        }
        const Catalog catalog;
        std::lock_guard<std::mutex> lock(mutex);
        if ((body.contains("revision") && body.at("revision") != revision) ||
            (request.has_header("X-Native-Host-Incarnation") &&
             (request.get_header_value_count("X-Native-Host-Incarnation") != 1 ||
              request.get_header_value("X-Native-Host-Incarnation") != incarnation))) {
            respond(response, 409, {{"error", "MIDI settings changed. Refresh and retry."}});
            return;
        }
        const auto problem = configure(next, catalog);
        if (!problem.empty()) respond(response, 409, {{"error", problem}});
        else respond(response, 200, state(catalog));
    }
};

NativeMidiHost::NativeMidiHost(NativeAudioCore& engine) : impl_(std::make_unique<Impl>(engine)) {}
NativeMidiHost::~NativeMidiHost() = default;

void NativeMidiHost::registerRoutes(httplib::Server& server, const std::string& incarnation) {
    impl_->incarnation = incarnation;
    server.Get("/v1/midi/sync", [this](const httplib::Request&, httplib::Response& response) {
        const Catalog catalog;
        std::lock_guard<std::mutex> lock(impl_->mutex);
        respond(response, 200, impl_->state(catalog));
    });
    server.Post("/v1/midi/sync", [this](const httplib::Request& request, httplib::Response& response) {
        impl_->update(request, response);
    });

#if defined(NATIVE_BRIDGE_SIMULATION_ONLY)
    server.Post("/v1/test/simulation/midi", [this](const httplib::Request& request, httplib::Response& response) {
        const auto body = json::parse(request.body, nullptr, false);
        if (!body.is_object() || !body.contains("messages") || !body.at("messages").is_array() ||
            body.at("messages").size() > 128 || !body.contains("intervalMs") || !body.at("intervalMs").is_number()) {
            respond(response, 400, {{"error", "Expected at most 128 realtime bytes and intervalMs."}});
            return;
        }
        const auto& bytes = body.at("messages");
        const auto interval = body.at("intervalMs").get<double>();
        if (!(interval >= 0. && interval <= 100.) || !std::all_of(bytes.begin(), bytes.end(),
            [](const json& b) { return b == clockByte || b == startByte || b == stopByte; })) {
            respond(response, 400, {{"error", "Invalid MIDI simulation input."}});
            return;
        }
        std::unique_lock<std::mutex> lock(impl_->mutex);
        if (!impl_->input) {
            respond(response, 409, {{"error", "No simulated MIDI input selected."}});
            return;
        }
        // Pace the virtual port like a real MIDI source. Backdating a whole
        // beat against one pre-lock audio snapshot creates a false phase error.
        const auto revision = impl_->revision;
        const auto start = std::chrono::steady_clock::now();
        for (std::size_t i = 0; i < bytes.size(); ++i) {
            const auto offset = std::chrono::duration<double, std::milli>(interval * static_cast<double>(i));
            if (i && interval > 0.) {
                lock.unlock();
                std::this_thread::sleep_until(start + offset);
                lock.lock();
                if (!impl_->input || impl_->revision != revision) {
                    respond(response, 409, {{"error", "Simulated MIDI input changed."}});
                    return;
                }
            }
            const auto time = std::chrono::duration<double, std::milli>(start.time_since_epoch() + offset).count();
            impl_->input->push({bytes.at(i).get<std::uint8_t>(), time});
            impl_->wake.notify_one();
        }
        respond(response, 200, {{"accepted", bytes.size()}});
    });
    server.Get("/v1/test/simulation/midi", [this](const httplib::Request&, httplib::Response& response) {
        std::lock_guard<std::mutex> lock(impl_->mutex);
        auto messages = json::array();
        const auto count = impl_->sentCount;
        for (auto i = count - std::min(count, impl_->sent.size()); i < count; ++i) {
            const auto& event = impl_->sent[i % impl_->sent.size()];
            messages.push_back({{"byte", event.byte}, {"timeMs", event.time}});
        }
        respond(response, 200, {{"messages", messages}});
    });
#endif
}

} // namespace webrc::native
