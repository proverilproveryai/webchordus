#pragma once

#include <memory>
#include <mutex>
#include <string>

namespace Steinberg { class IPlugView; }

namespace webchordus {
struct EditorEndpoint {
    std::mutex mutex;
    std::string url;
};
Steinberg::IPlugView* createEditor(std::shared_ptr<EditorEndpoint> endpoint);
}
