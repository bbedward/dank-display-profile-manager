import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

for (const legacy of [false, true]) {
    test(`QML bindings follow ${legacy ? 'DMS 1.5 SettingsData' : 'SessionData'} without commands`, () => {
        const directory = mkdtempSync(join(tmpdir(), 'display-profile-reactivity-'));
        function write(path, contents) {
            writeFileSync(join(directory, path), contents);
        }
        function singleton(module, name, properties) {
            write(`${module}/${name}.qml`, `pragma Singleton\nimport QtQuick\nQtObject { ${properties} }\n`);
        }
        try {
            for (const path of ['Common', 'Services', 'Modules/Settings/DisplayConfig', 'Plugin', 'runtime'])
                mkdirSync(join(directory, path), { recursive: true, mode: 0o700 });
            write('Common/qmldir', 'singleton SettingsData 1.0 SettingsData.qml\nsingleton SessionData 1.0 SessionData.qml\nsingleton Proc 1.0 Proc.qml\n');
            write('Services/qmldir', 'singleton CompositorService 1.0 CompositorService.qml\nsingleton ToastService 1.0 ToastService.qml\n');
            write('Modules/Settings/DisplayConfig/qmldir', 'singleton DisplayConfigState 1.0 DisplayConfigState.qml\n');
            write('Plugin/qmldir', 'singleton DisplayProfileService 1.0 DisplayProfileService.qml\n');
            copyFileSync(new URL('../DisplayProfileService.qml', import.meta.url), join(directory, 'Plugin/DisplayProfileService.qml'));
            singleton('Common', 'SettingsData', `property bool displayProfileAutoSelect: false; ${legacy ? 'property var activeDisplayProfile: ({})' : ''}`);
            singleton('Common', 'SessionData', legacy ? '' : 'property var activeDisplayProfile: ({})');
            singleton('Common', 'Proc', 'property int calls: 0; function runCommand() { calls++; }');
            singleton('Services', 'CompositorService', 'property string compositor: "niri"');
            singleton('Services', 'ToastService', 'function showError(title, message) {}');
            singleton('Modules/Settings/DisplayConfig', 'DisplayConfigState', 'property var validatedProfiles: ({}); property bool profilesLoading: false');
            const state = legacy ? 'SettingsData' : 'SessionData';
            write('shell.qml', `
import QtQuick
import Quickshell
import qs.Common
import qs.Services
import qs.Modules.Settings.DisplayConfig
import qs.Plugin
ShellRoot {
    function check(condition, message) {
        if (!condition) throw new Error(message);
    }
    Timer {
        property int step: 0
        interval: 25
        running: true
        repeat: true
        onTriggered: {
            try {
                switch (step++) {
                case 0:
                    check(DisplayProfileService.profiles.length === 0, "initial empty profiles");
                    check(DisplayProfileService.activeProfileName === "", "initial empty active profile");
                    DisplayConfigState.validatedProfiles = {
                        home: { name: "Home", outputs: { "eDP-1": {} } },
                        work: { name: "Work", outputs: { "DP-3": {} } },
                        unnamed: { name: "", outputs: { "DP-4": {} } }
                    };
                    ${state}.activeDisplayProfile = { niri: "home", hyprland: "work" };
                    break;
                case 1:
                    check(DisplayProfileService.profiles.length === 2, "profile list arrives after startup");
                    check(DisplayProfileService.activeProfileName === "Home", "active ID resolves to name");
                    check(DisplayProfileService.profiles[0].active, "active marker");
                    SettingsData.displayProfileAutoSelect = true;
                    DisplayConfigState.profilesLoading = true;
                    ${state}.activeDisplayProfile = { niri: "work", hyprland: "home" };
                    break;
                case 2:
                    check(DisplayProfileService.autoEnabled, "external auto toggle");
                    check(DisplayProfileService.busy, "DMS loading state");
                    check(DisplayProfileService.activeProfileName === "Work", "external profile switch");
                    check(DisplayProfileService.profiles[1].active && !DisplayProfileService.profiles[0].active, "active markers update");
                    DisplayConfigState.validatedProfiles = { work: { name: "Office", outputs: { "HDMI-A-1": {} } } };
                    SettingsData.displayProfileAutoSelect = false;
                    DisplayConfigState.profilesLoading = false;
                    break;
                case 3:
                    check(!DisplayProfileService.autoEnabled && !DisplayProfileService.busy, "auto and loading reset");
                    check(DisplayProfileService.activeProfileName === "Office", "profile rename");
                    check(DisplayProfileService.profiles[0].outputs[0] === "HDMI-A-1", "outputs update");
                    CompositorService.compositor = "hyprland";
                    break;
                case 4:
                    check(DisplayProfileService.activeProfileName === "", "missing active profile on another compositor");
                    check(!DisplayProfileService.profiles[0].active, "no stale active marker");
                    DisplayConfigState.validatedProfiles = {};
                    break;
                case 5:
                    check(DisplayProfileService.profiles.length === 0, "profile deletion");
                    check(Proc.calls === 0, "state updates must not spawn commands");
                    console.log("REACTIVITY PASSED");
                    Qt.quit();
                }
            } catch (error) {
                console.error("REACTIVITY FAILED: " + error);
                Qt.quit();
            }
        }
    }
}
`);
            const env = { ...process.env, QT_QPA_PLATFORM: 'offscreen', QT_QPA_PLATFORMTHEME: 'generic', XDG_RUNTIME_DIR: join(directory, 'runtime'), QT_LOGGING_RULES: 'qml.debug=true;qml.warning=true;qml.critical=true' };
            delete env.DISPLAY;
            delete env.WAYLAND_DISPLAY;
            const result = spawnSync('qs', ['-p', directory, '--no-color', '--log-rules', 'qml.debug=true;qml.warning=true;qml.critical=true'], { env, encoding: 'utf8', timeout: 10000 });
            const output = result.stdout + result.stderr;
            assert.equal(result.error, undefined, output);
            assert.equal(result.status, 0, output);
            assert.match(output, /REACTIVITY PASSED/, output);
            assert.doesNotMatch(output, /REACTIVITY FAILED|ReferenceError|TypeError|Binding loop/, output);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
}
