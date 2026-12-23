cmake_minimum_required(VERSION 3.25)

set(CMAKE_OSX_ARCHITECTURES "arm64" CACHE STRING "macOS architectures")
set(CMAKE_OSX_DEPLOYMENT_TARGET "15.0" CACHE STRING "Minimum macOS version")
project(webchordus_vst3 VERSION 0.1.0 LANGUAGES C CXX OBJCXX)

if(NOT APPLE)
    message(FATAL_ERROR "The webchordus VST3 probe currently targets macOS.")
endif()

set(VST3_SDK_ROOT "$ENV{VST3_SDK_ROOT}" CACHE PATH "Path to a complete Steinberg VST3 SDK checkout")
if(NOT EXISTS "${VST3_SDK_ROOT}/public.sdk/source/vst/vstaudioeffect.h")
    message(FATAL_ERROR "Set VST3_SDK_ROOT to a complete Steinberg VST3 SDK 3.8 checkout, including its submodules.")
endif()

set(SMTG_ENABLE_VSTGUI_SUPPORT OFF CACHE BOOL "" FORCE)
set(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SMTG_ENABLE_VST3_HOSTING_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SMTG_CREATE_PLUGIN_LINK OFF CACHE BOOL "" FORCE)
set(SMTG_RUN_VST_VALIDATOR ON CACHE BOOL "" FORCE)
execute_process(COMMAND xcodebuild -version RESULT_VARIABLE xcode_status
    OUTPUT_QUIET ERROR_QUIET)
if(NOT xcode_status EQUAL 0 AND CMAKE_CXX_COMPILER_ID STREQUAL "AppleClang")
    # The SDK normally asks xcodebuild, which is unavailable with standalone Command Line Tools.
    string(REGEX MATCH "^[0-9]+" XCODE_VERSION "${CMAKE_CXX_COMPILER_VERSION}")
    set(ENV{XCODE_VERSION} "${XCODE_VERSION}")
endif()
add_subdirectory("${VST3_SDK_ROOT}" vst3sdk EXCLUDE_FROM_ALL)

list(APPEND CMAKE_MODULE_PATH "${VST3_SDK_ROOT}/cmake/modules")
include(SMTG_VST3_SDK)
smtg_setup_platform_toolset()
set(public_sdk_SOURCE_DIR "${VST3_SDK_ROOT}/public.sdk")

smtg_add_vst3plugin(webchordus_probe PACKAGE_NAME "webchordus Probe"
    SOURCES_LIST probe.cpp)
target_compile_features(webchordus_probe PRIVATE cxx_std_17)
target_include_directories(webchordus_probe PRIVATE "${VST3_SDK_ROOT}")
target_link_libraries(webchordus_probe PRIVATE sdk)
smtg_target_set_bundle(webchordus_probe
    BUNDLE_IDENTIFIER "org.webchordus.vst3.probe"
    COMPANY_NAME "webchordus")
get_target_property(probe_bundle webchordus_probe SMTG_PLUGIN_PACKAGE_PATH)
add_custom_command(TARGET webchordus_probe POST_BUILD
    COMMAND codesign --force --sign - "${probe_bundle}"
    COMMAND codesign --verify --strict "${probe_bundle}"
    VERBATIM)

include(CTest)
if(BUILD_TESTING)
    set(host_module "${public_sdk_SOURCE_DIR}/source/vst/hosting/module_mac.mm")
    add_executable(webchordus_probe_test probe-test.cpp "${host_module}"
        "${public_sdk_SOURCE_DIR}/source/common/memorystream.cpp")
    set_source_files_properties("${host_module}" PROPERTIES COMPILE_OPTIONS "-fobjc-arc")
    target_compile_features(webchordus_probe_test PRIVATE cxx_std_17)
    target_include_directories(webchordus_probe_test PRIVATE "${VST3_SDK_ROOT}")
    find_library(COCOA_FRAMEWORK Cocoa REQUIRED)
    target_link_libraries(webchordus_probe_test PRIVATE sdk_hosting "${COCOA_FRAMEWORK}")
    add_dependencies(webchordus_probe_test webchordus_probe)
    add_test(NAME webchordus_probe_event_output COMMAND webchordus_probe_test "${probe_bundle}")
    add_executable(webchordus_hardware_test hardware-test.cpp)
    target_compile_features(webchordus_hardware_test PRIVATE cxx_std_17)
    add_test(NAME webchordus_hardware COMMAND webchordus_hardware_test)
    add_executable(webchordus_performance_test performance-test.cpp)
    add_dependencies(webchordus_performance_test webchordus_hardware_test)
    target_compile_features(webchordus_performance_test PRIVATE cxx_std_17)
    add_test(NAME webchordus_performance COMMAND webchordus_performance_test)
endif()

option(WEBCHORDUS_PRODUCT "Build the playable webchordus instrument" OFF)
if(WEBCHORDUS_PRODUCT)
    include(FetchContent)
    FetchContent_Declare(civetweb
        URL https://codeload.github.com/civetweb/civetweb/tar.gz/refs/tags/v1.16
        URL_HASH SHA256=f0e471c1bf4e7804a6cfb41ea9d13e7d623b2bcc7bc1e2a4dd54951a24d60285
        SOURCE_SUBDIR webchordus-unused)
    FetchContent_MakeAvailable(civetweb)
    add_library(webchordus_http STATIC "${civetweb_SOURCE_DIR}/src/civetweb.c")
    target_include_directories(webchordus_http SYSTEM PUBLIC "${civetweb_SOURCE_DIR}/include")
    target_compile_definitions(webchordus_http PRIVATE NO_SSL NO_CGI USE_WEBSOCKET)
    set_target_properties(webchordus_http PROPERTIES POSITION_INDEPENDENT_CODE ON)

    find_library(WEBKIT_FRAMEWORK WebKit REQUIRED)
    find_library(COCOA_FRAMEWORK Cocoa REQUIRED)
    find_library(SECURITY_FRAMEWORK Security REQUIRED)
    smtg_add_vst3plugin(webchordus PACKAGE_NAME "webchordus"
        SOURCES_LIST plugin.cpp hardware.cpp bridge.mm editor.mm lan-name.cpp)
    target_compile_features(webchordus PRIVATE cxx_std_17)
    set_target_properties(webchordus PROPERTIES OBJCXX_STANDARD 17 OBJCXX_STANDARD_REQUIRED ON)
    target_compile_options(webchordus PRIVATE "$<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>")
    target_include_directories(webchordus PRIVATE "${VST3_SDK_ROOT}")
    target_link_libraries(webchordus PRIVATE sdk webchordus_http
        "${WEBKIT_FRAMEWORK}" "${COCOA_FRAMEWORK}" "${SECURITY_FRAMEWORK}" "-framework CoreMIDI")
    option(WEBCHORDUS_ARP_TRACE "Trace the first Arp steps around transport and recording starts" OFF)
    if(WEBCHORDUS_ARP_TRACE)
        target_compile_definitions(webchordus PRIVATE WEBCHORDUS_ARP_TRACE)
    endif()
    option(WEBCHORDUS_FAUST "Build native Faust Classic audio" OFF)
    if(WEBCHORDUS_FAUST)
        find_program(WEBCHORDUS_FAUST_COMPILER faust REQUIRED)
        execute_process(COMMAND "${WEBCHORDUS_FAUST_COMPILER}" --version
            OUTPUT_VARIABLE faust_version OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
        if(NOT faust_version MATCHES "FAUST Version 2\\.95\\.5([^0-9]|$)")
            message(FATAL_ERROR "Use Faust 2.95.5 for the native webchordus build: ${faust_version}")
        endif()
        execute_process(COMMAND "${WEBCHORDUS_FAUST_COMPILER}" -includedir
            OUTPUT_VARIABLE faust_headers OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
        if(NOT EXISTS "${faust_headers}/faust/dsp/dsp.h")
            message(FATAL_ERROR "The Faust SDK headers are missing from ${faust_headers}")
        endif()
        set(classic_dsp "${CMAKE_CURRENT_BINARY_DIR}/minichord-dsp.hpp")
        add_custom_command(OUTPUT "${classic_dsp}"
            COMMAND "${WEBCHORDUS_FAUST_COMPILER}" -lang cpp -cn MinichordDSP
                -a "${CMAKE_CURRENT_SOURCE_DIR}/classic.cpp.in" -I "${CMAKE_CURRENT_SOURCE_DIR}/../audio"
                -o "${classic_dsp}" "${CMAKE_CURRENT_SOURCE_DIR}/../audio/minichord.dsp"
            DEPENDS classic.cpp.in ../audio/minichord.dsp ../audio/voice.lib VERBATIM)
        target_sources(webchordus PRIVATE faust-synth.cpp "${classic_dsp}")
        target_include_directories(webchordus PRIVATE "${faust_headers}" "${CMAKE_CURRENT_BINARY_DIR}")
        target_compile_definitions(webchordus PRIVATE WEBCHORDUS_NATIVE_FAUST)
        if(BUILD_TESTING)
            add_executable(webchordus_faust_test faust-synth-test.cpp faust-synth.cpp "${classic_dsp}")
            target_compile_features(webchordus_faust_test PRIVATE cxx_std_17)
            target_include_directories(webchordus_faust_test PRIVATE "${faust_headers}"
                "${CMAKE_CURRENT_BINARY_DIR}" "${VST3_SDK_ROOT}")
            target_compile_definitions(webchordus_faust_test PRIVATE WEBCHORDUS_NATIVE_FAUST)
            add_test(NAME webchordus_faust COMMAND webchordus_faust_test)
        endif()
    endif()
    smtg_target_set_bundle(webchordus BUNDLE_IDENTIFIER "org.webchordus.vst3" COMPANY_NAME "webchordus")
    set_target_properties(webchordus PROPERTIES
        MACOSX_BUNDLE_GUI_IDENTIFIER "org.webchordus.vst3"
        MACOSX_BUNDLE_BUNDLE_NAME "webchordus"
        MACOSX_BUNDLE_BUNDLE_VERSION "${PROJECT_VERSION}"
        MACOSX_BUNDLE_SHORT_VERSION_STRING "${PROJECT_VERSION}")
    get_target_property(product_bundle webchordus SMTG_PLUGIN_PACKAGE_PATH)
    if(BUILD_TESTING)
        add_dependencies(webchordus_probe_test webchordus)
        add_test(NAME webchordus_product_state COMMAND webchordus_probe_test --state "${product_bundle}")
    endif()
    find_program(WEBCHORDUS_NODE node REQUIRED)
    add_custom_target(webchordus_bundle ALL
        COMMAND "${WEBCHORDUS_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/../scripts/package-vst3-web.mjs"
            "${product_bundle}/Contents/Resources/web"
        COMMAND "${CMAKE_COMMAND}" -E copy_if_different "${civetweb_SOURCE_DIR}/LICENSE.md"
            "${product_bundle}/Contents/Resources/CivetWeb-LICENSE.md"
        COMMAND codesign --force --sign - "${product_bundle}"
        COMMAND codesign --verify --strict "${product_bundle}"
        DEPENDS webchordus VERBATIM)
endif()
