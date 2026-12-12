#pragma once
#include "native_route_matrix.hpp"
#include "native_fx_catalog.hpp"
#include <memory>

namespace webrc::native {

// One stateful processor per distinct bus. Identical sends share the same
// rendered samples; no clone exists for a complete or an empty selection.
class DeskRouteFx {
    struct Group {
        unsigned mask;
        std::size_t source;
        NativeEffectBank bank;
        DeskRouteMatrix::Stereo wet{};
        Group(unsigned maskValue, std::size_t index) : mask(maskValue), source(index) {}
    };
    using Groups = std::vector<std::unique_ptr<Group>>;
    std::array<Groups, 2> groups_;
    std::array<Group*, 6> inputBus_{};
public:
    void configure(const std::vector<DeskAudioRoute>& routes) {
        std::array<unsigned, 6> sources{};
        unsigned all = 0;
        const auto findOrCreate = [&](unsigned path, unsigned mask, std::size_t source) {
            for (auto& group : groups_[path]) if (group->mask == mask) return group.get();
            return groups_[path].emplace_back(std::make_unique<Group>(mask, source)).get();
        };
        unsigned bit = 1;
        for (const auto& route : routes) {
            if (route.input) {
                all |= bit;
                for (unsigned track = 0; track < 5; ++track)
                    if (route.tracks & (1U << track)) sources[track] |= bit;
                if (route.thru) sources[5] |= bit;
            } else if (route.tracks && route.tracks != 31U) {
                findOrCreate(1U, route.tracks, 0U);
            }
            bit <<= 1U;
        }
        for (std::size_t i = 0; i < sources.size(); ++i)
            if (sources[i] && sources[i] != all) inputBus_[i] = findOrCreate(0U, sources[i], i);
    }
    template<class Slots>
    bool prepare(unsigned path, const Slots& slots, unsigned rate, float tempo, float quarters,
                 const std::array<bool, 4>* changed = nullptr) {
        for (auto& group : groups_[path]) {
            auto& bank = group->bank;
            if (!bank.prepare(rate)) return false;
            for (std::size_t i = 0; i < slots.size(); ++i) {
                const auto& spec = slots[i];
                if ((changed && !(*changed)[i]) || spec.effectId.empty()) continue;
                const auto slot = static_cast<NativeEffectSlot>(i);
                if (!bank.setEffect(slot, spec.effectId)) return false;
                auto* processor = bank.processor(slot);
                processor->attachVocoderCarriers();
                if (path == 1 && i == 0) processor->attachSourceTransport();
                if (!processor->setTempoBpm(tempo) || !processor->setQuarterNotesPerMeasure(quarters)) return false;
                if ((spec.effectId == "beat_repeat" || spec.effectId == "reverse_reverb" || spec.effectId == "auto_riff") &&
                    spec.parameters.find("bpm") == spec.parameters.end() && !bank.setParameter(slot, "bpm", tempo)) return false;
                const auto variant = spec.parameters.find("official_variant");
                if (variant != spec.parameters.end() && !bank.setParameter(slot, variant->first, variant->second)) return false;
                for (const auto& [id, value] : spec.parameters)
                    if (id != "official_variant" && !bank.setParameter(slot, id, value)) return false;
                if (!bank.setBypassed(slot, spec.bypassed)) return false;
            }
        }
        return true;
    }
    void swapSlots(unsigned path, DeskRouteFx& next, const std::array<bool, 4>& changed) noexcept {
        for (std::size_t i = 0; i < groups_[path].size(); ++i)
            groups_[path][i]->bank.swapPreparedSlots(next.groups_[path][i]->bank, changed);
    }
    template<class Visit> void visit(unsigned path, Visit fn) noexcept {
        for (auto& group : groups_[path]) fn(group->bank);
    }
    void processInputs(DeskRouteMatrix& matrix, std::size_t offset, unsigned frames, bool mute) noexcept {
        for (auto& group : groups_[0]) {
            const auto* source = group->source == 5 ? matrix.thru.data() : matrix.records[group->source].data();
            auto* samples = group->wet.data() + offset;
            if (mute || !(group->mask & matrix.liveInputs)) std::fill_n(samples, 2U * frames, 0.0f);
            else std::copy_n(source + offset, 2U * frames, samples);
            group->bank.processInPlaceNoPeak(samples, frames, 2U);
        }
    }
    const float* input(const DeskRouteMatrix& matrix, std::size_t track, bool wet) const noexcept {
        auto* group = inputBus_[track];
        if (wet && group && (group->mask & matrix.liveInputs)) return group->wet.data();
        return track == 5 ? matrix.thru.data() : matrix.records[track].data();
    }
    void processOutputs(DeskRouteMatrix& matrix, std::size_t offset, unsigned frames,
                        const std::array<bool, 5>& wet, float gain) noexcept {
        for (auto& group : groups_[1]) {
            auto* samples = group->wet.data() + offset;
            std::fill_n(samples, frames * 2U, 0.0f);
            for (unsigned t = 0; t < 5; ++t)
                if (wet[t] && (group->mask & (1U << t)))
                    for (unsigned i = 0; i < 2U * frames; ++i) samples[i] += matrix.stems[t][offset + i];
            group->bank.processInPlaceNoPeak(samples, frames, 2U);
            for (unsigned t = 0; t < 5; ++t)
                if (!wet[t] && (group->mask & (1U << t)))
                    for (unsigned i = 0; i < 2U * frames; ++i) samples[i] += matrix.stems[t][offset + i];
            for (unsigned i = 0; i < 2U * frames; ++i) samples[i] *= gain;
            matrix.selected[group->mask] = group->wet.data();
        }
    }
};
} // namespace webrc::native
