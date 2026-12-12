#pragma once

#include "native_audio_core.hpp"
#include "nlohmann/json.hpp"
#include <algorithm>
#include <iterator>
#include <unordered_map>
#include <stdexcept>

#if defined(_WIN32) && !defined(NATIVE_BRIDGE_SIMULATION_ONLY)
#include <windows.h>
#include <objbase.h>

#ifdef RTAUDIO_API_ASIO
#include "asiosys.h"
#include "asio.h"
#include "asiolist.h"
#include "iasiodrv.h"
#endif

#endif

namespace webrc::native {

inline EngineConfig parseBridgeEngineConfig(const nlohmann::json& body) {
    const auto backend = backendFromString(body.value("backend", "WASAPI"));
    if (!backend) throw std::invalid_argument("Unsupported backend.");

    EngineConfig config;
    config.backend = *backend;
    if (body.contains("outputBackend")) {
        config.outputBackend = backendFromString(body.at("outputBackend").get<std::string>());
        if (!config.outputBackend) throw std::invalid_argument("Unsupported output backend.");
    }
    config.inputChannel = body.value("inputChannel", 1U);
    config.inputChannelCount = body.value("inputChannelCount", 0U);
    config.outputChannel = body.value("outputChannel", 1U);
    config.outputChannelCount = body.value("outputChannelCount", 0U);
    config.inputDeviceName = body.value("inputDeviceName", "");
    config.outputDeviceName = body.value("outputDeviceName", "");
    config.inputDeviceId = body.value("inputDeviceId", "");
    config.outputDeviceId = body.value("outputDeviceId", "");
    config.sampleRate = body.value("sampleRate", 48000U);
    config.bufferFrames = body.value("bufferFrames", 128U);
    // Initial input routes default to INPUT THRU. The host preserves an existing
    // switch when a partial reconfiguration omits the field.
    config.monitoringEnabled = body.value("monitoringEnabled", !config.inputDeviceId.empty());
    config.nativeLooperStorageBudgetBytes = body.value(
        "nativeLooperStorageBudgetBytes", LooperCore::kDefaultAggregateLoopStorageBudgetBytes);
    return config;
}

#ifdef RTAUDIO_API_ASIO
struct AsioChannelLayout {
    std::string name;
    unsigned int maxInputChannels = 0;
    unsigned int maxOutputChannels = 0;
    std::vector<std::string> inputChannelNames;
    std::vector<std::string> outputChannelNames;
};

inline std::string asioChannelName(const ASIOChannelInfo& channel) {
    const auto size = static_cast<int>(std::find(std::begin(channel.name), std::end(channel.name), '\0') -
        std::begin(channel.name));
    wchar_t wide[sizeof channel.name]{};
    const auto length = MultiByteToWideChar(CP_ACP, 0, channel.name, size, wide, static_cast<int>(std::size(wide)));
    if (length <= 0) return {};
    const auto bytes = WideCharToMultiByte(CP_UTF8, 0, wide, length, nullptr, 0, nullptr, nullptr);
    std::string name(static_cast<std::size_t>(bytes), '\0');
    if (!WideCharToMultiByte(CP_UTF8, 0, wide, length, name.data(), bytes, nullptr, nullptr)) return {};
    return name;
}

inline void readAsioChannelNames(AsioDriverList& drivers, AsioChannelLayout& device) {
    for (long index = 0; index < drivers.asioGetNumDev(); ++index) {
        char driverName[128]{};
        if (drivers.asioGetDriverName(index, driverName, static_cast<long>(sizeof driverName)) != ASE_OK || device.name != driverName) {
            continue;
        }
        void* instance = nullptr;
        if (drivers.asioOpenDriver(index, &instance) != ASE_OK || !instance) break;
        const auto closeDriver = [&drivers, index](IASIO*) { drivers.asioCloseDriver(index); };
        const std::unique_ptr<IASIO, decltype(closeDriver)> driver(static_cast<IASIO*>(instance), closeDriver);
        if (!driver->init(GetForegroundWindow())) break;
        const auto readNames = [&driver](std::vector<std::string>& names, unsigned int count, bool input) {
            names.resize(count);
            for (unsigned int channel = 0; channel < count; ++channel) {
                ASIOChannelInfo info{};
                info.channel = static_cast<long>(channel);
                info.isInput = input;
                if (driver->getChannelInfo(&info) == ASE_OK) names[channel] = asioChannelName(info);
            }
        };
        readNames(device.inputChannelNames, device.maxInputChannels, true);
        readNames(device.outputChannelNames, device.maxOutputChannels, false);
        break;
    }
}

#endif

// Only called on NativeStreamOwner. Never open another ASIO instance
// while streaming. Keep the channel names paired with the same device IDs
// used by the engine for validation and opening the stream.
inline nlohmann::json describeAudioRoutes(const DeviceCatalog& catalog) {
    using Json = nlohmann::json;
    Json inputs = Json::array(), outputs = Json::array();
#ifdef RTAUDIO_API_ASIO
    AsioDriverList drivers;
    std::unordered_map<std::string, AsioChannelLayout> layouts;
#endif
    const auto append = [&](const auto& groups, bool input, Json& entries) {
        for (const auto& [backend, devices] : groups) {
            for (const auto& device : devices) {
                const bool asio = backend == "ASIO";
                const auto channels = input ? device.maxInputChannels : device.maxOutputChannels;
                if (!channels) continue;
                Json row{{"id", asio ? "ASIO:" + device.name : device.id}, {"deviceId", device.id},
                    {"name", device.name}, {"backend", backend}, {"channels", channels},
                    {"sampleRates", device.sampleRates}};
#ifdef RTAUDIO_API_ASIO
                if (asio) {
                    auto [it, inserted] = layouts.try_emplace(device.id);
                    auto& layout = it->second;
                    if (inserted) {
                        layout.name = device.name;
                        layout.maxInputChannels = device.maxInputChannels;
                        layout.maxOutputChannels = device.maxOutputChannels;
                        readAsioChannelNames(drivers, layout);
                    }
                    row["channelNames"] = input ? layout.inputChannelNames : layout.outputChannelNames;
                }
#endif
                entries.push_back(std::move(row));
            }
        }
    };
    append(catalog.inputsByBackend, true, inputs);
    append(catalog.outputsByBackend, false, outputs);
#ifdef RTAUDIO_API_ASIO
    for (int i = 0; i < drivers.asioGetNumDev(); ++i) {
        char name[128]{};
        if (drivers.asioGetDriverName(i, name, static_cast<int>(sizeof name)) != ASE_OK || !name[0]) continue;
        if (std::any_of(layouts.begin(), layouts.end(), [&](const auto& entry) { return entry.second.name == name; })) continue;
        const Json unavailable{{"id", std::string("ASIO:") + name}, {"name", name}, {"backend", "ASIO"},
            {"channels", 0U}, {"available", false}};
        inputs.push_back(unavailable);
        outputs.push_back(unavailable);
    }
#endif
    return {{"ok", true}, {"inputs", std::move(inputs)}, {"outputs", std::move(outputs)}};
}

} // namespace webrc::native
