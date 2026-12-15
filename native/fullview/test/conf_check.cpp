/* SPDX-License-Identifier: GPL-3.0-or-later */
/* cluster-render's own settings code (native/cluster-render/src: settings.cpp,
 * config.cpp, holds.cpp, log.cpp) reading a local conf the way the service
 * does at its start: `-c` with the shipped cluster-render.conf
 * (load_option), whose local_conf line is pointed at the file to check,
 * then iDrive 7's targets (load_targets). Prints the raw values of
 * panel_yield_slots and panel_yield_ms, then the panel target's yield
 * slots and time as the service takes them; on an error, the error, exit 2
 * (the service's exit for a settings fault).
 *
 *   conf_check <shipped cluster-render.conf> <local conf> <scratch file> */
#include <cstdio>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "settings.h"

int main(int argc, char **argv)
{
    if (argc != 4) {
        std::fprintf(stderr, "usage: conf_check <cluster-render.conf> <local conf> <scratch file>\n");
        return 1;
    }
    std::ifstream in(argv[1]);
    std::stringstream ss;
    ss << in.rdbuf();
    std::string text = ss.str();
    const std::string line = "local_conf = /var/opt/cluster-render/cluster-render.local.conf";
    const size_t at = text.find(line);
    if (at == std::string::npos) {
        std::printf("error: no \"%s\" in %s\n", line.c_str(), argv[1]);
        return 1;
    }
    text.replace(at, line.size(), std::string("local_conf = ") + argv[2]);
    std::ofstream(argv[3]) << text;

    cld::Config cfg;
    crs::define_keys(&cfg);
    bool ceiling = false;
    std::string err;
    if (!crs::load_option(&cfg, true, argv[3], &ceiling, &err)) {
        std::printf("error: %s\n", err.c_str());
        return 2;
    }
    std::printf("panel_yield_slots=%s\n", cfg.str("panel_yield_slots").c_str());
    std::printf("panel_yield_ms=%s\n", cfg.str("panel_yield_ms").c_str());
    std::vector<crs::TargetSpec> targets;
    if (!crs::load_targets(cfg, 7, &targets, &err)) {
        std::printf("error: %s\n", err.c_str());
        return 2;
    }
    for (const crs::TargetSpec &t : targets) {
        if (t.name != "panel")
            continue;
        std::printf("panel yield_slots=");
        for (size_t i = 0; i < t.yield_slots.size(); i++)
            std::printf("%s0x%llx", i ? "," : "", (unsigned long long)t.yield_slots[i]);
        std::printf(" yield_ms=%d\n", t.yield_ms);
    }
    return 0;
}
