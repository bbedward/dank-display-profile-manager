import QtQuick
import Quickshell
import qs.Common
import qs.Services
pragma Singleton

Singleton {
    id: root

    property var profiles: []
    property string activeProfileName: ""
    property bool autoEnabled: false
    property string lastError: ""
    property string lastRefreshText: ""
    property bool refreshing: false
    property bool applying: false

    readonly property bool busy: refreshing || applying
    property bool _refreshPending: false
    property var _widgets: []
    readonly property var _pollingWidgets: _widgets.filter(widget => widget.pollingEnabled)

    function registerWidget(widget) {
        root._widgets = root._widgets.concat([widget]);
        if (root._widgets.length === 1) {
            startupRefresh.remainingAttempts = 5;
            startupRefresh.start();
            root.refresh();
        }
    }

    function unregisterWidget(widget) {
        root._widgets = root._widgets.filter(candidate => candidate !== widget);
        if (root._widgets.length === 0)
            startupRefresh.stop();
    }

    function refresh() {
        if (root.busy) {
            root._refreshPending = true;
            return;
        }
        root._refreshPending = false;
        root.refreshing = true;
        root._runCommand("status", [], (stdout, exitCode) => {
            const error = root._commandError("status", stdout, exitCode);
            const status = root._parseStatus(stdout);
            if (error || !status) {
                root.lastError = error || "Unrecognized display profile status";
                root._finishRefresh();
                return;
            }
            root.autoEnabled = status.autoEnabled;
            if (root.autoEnabled) {
                root.profiles = [];
                root.activeProfileName = "";
                root.lastError = "";
                root.lastRefreshText = Qt.formatDateTime(new Date(), "HH:mm:ss");
                root._finishRefresh();
                return;
            }
            root._refreshProfiles();
        }, 5000);
    }

    function _refreshProfiles() {
        root._runCommand("listProfiles", [], (stdout, exitCode) => {
            const error = root._commandError("listProfiles", stdout, exitCode);
            if (error) {
                root.lastError = error;
            } else {
                const parsed = root._parseProfiles(stdout);
                root.profiles = parsed.profiles;
                root.activeProfileName = parsed.activeProfileName;
                root.lastError = parsed.profiles.length === 0 ? "No display profiles found" : "";
                root.lastRefreshText = Qt.formatDateTime(new Date(), "HH:mm:ss");
            }
            root._finishRefresh();
        }, 5000);
    }

    function _finishRefresh() {
        root.refreshing = false;
        if (!root.lastError)
            startupRefresh.stop();
        if (root._refreshPending)
            Qt.callLater(root.refresh);
    }

    function setProfile(profileName) {
        if (root.busy || root.autoEnabled || profileName === root.activeProfileName)
            return;
        if (!profileName) {
            root.lastError = "Profile name is empty.";
            ToastService.showError("Display profile switch failed", root.lastError);
            return;
        }
        postApplyRefresh.stop();
        root.applying = true;
        root._runCommand("setProfile", [profileName], (stdout, exitCode) => {
            let error = root._commandError("setProfile", stdout, exitCode);
            if (!error && stdout.split(/\r?\n/).indexOf("PROFILE_SET_SUCCESS: " + profileName) === -1)
                error = "DMS did not confirm the profile switch: " + stdout.trim();
            root.applying = false;
            if (error) {
                root._refreshPending = false;
                root.lastError = error;
                ToastService.showError("Display profile switch failed", error);
                return;
            }
            root.lastError = "";
            root.activeProfileName = profileName;
            root._markActive(profileName);
            postApplyRefresh.restart();
        }, 10000);
    }

    function toggleAuto() {
        if (root.busy)
            return;
        postApplyRefresh.stop();
        root.applying = true;
        root._runCommand("toggleAuto", [], (stdout, exitCode) => {
            let error = root._commandError("toggleAuto", stdout, exitCode);
            const match = stdout.match(/^Auto profile selection: (enabled|disabled)$/m);
            if (!error && !match)
                error = "DMS did not confirm automatic profile selection: " + stdout.trim();
            root.applying = false;
            if (error) {
                root._refreshPending = false;
                root.lastError = error;
                ToastService.showError("Auto profile selection failed", error);
                return;
            }
            root.autoEnabled = match[1] === "enabled";
            root.lastError = "";
            postApplyRefresh.restart();
        }, 10000);
    }

    function _runCommand(action, args, callback, timeoutMs) {
        // Keep arguments separate from shell code while collecting stderr as well as stdout.
        const command = ["sh", "-c", 'exec "$@" 2>&1', "displayProfileManager", "dms", "ipc", "outputs", action].concat(args);
        Proc.runCommand("displayProfileService." + action, command, callback, 50, timeoutMs);
    }

    function _commandError(action, stdout, exitCode) {
        if (exitCode !== 0 || /^ERROR:/m.test(stdout))
            return stdout.trim() || "dms ipc outputs " + action + " exited " + exitCode;
        return "";
    }

    function nextProfileName() {
        if (root.autoEnabled)
            return "";

        if (!root.profiles || root.profiles.length === 0)
            return "";

        const index = root.profiles.findIndex((profile) => {
            return profile.name === root.activeProfileName;
        });
        const nextIndex = index < 0 ? 0 : (index + 1) % root.profiles.length;
        return root.profiles[nextIndex].name;
    }

    function outputsLabel(profile) {
        if (!profile || !profile.outputs || profile.outputs.length === 0)
            return "No outputs";

        return profile.outputs.join(", ");
    }

    function _markActive(profileName) {
        const next = [];
        for (let i = 0; i < root.profiles.length; i++) {
            const profile = root.profiles[i];
            next.push({
                "name": profile.name,
                "outputs": profile.outputs,
                "active": profile.name === profileName
            });
        }
        root.profiles = next;
    }

    function _parseProfiles(stdout) {
        const parsedProfiles = [];
        let activeProfileName = "";
        const lines = stdout.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line.length === 0)
                continue;

            const match = line.match(/^(.+?)\s*->\s*(.+)$/);
            if (!match)
                continue;

            const profileMatch = match[1].trim().match(/^(.+?)(?:\s+\[([^\]]+)\])?$/);
            if (!profileMatch)
                continue;

            const name = profileMatch[1].trim();
            const tags = profileMatch[2] ? profileMatch[2].split(",").map((tag) => {
                return tag.trim();
            }) : [];
            const active = tags.indexOf("active") !== -1;
            const outputs = root._parseOutputs(match[2].trim());
            parsedProfiles.push({
                "name": name,
                "outputs": outputs,
                "active": active
            });
            if (active)
                activeProfileName = name;

        }
        return {
            "profiles": parsedProfiles,
            "activeProfileName": activeProfileName
        };
    }

    function _parseStatus(stdout) {
        let autoEnabled = null;
        const lines = stdout.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            const separator = line.indexOf(":");
            if (separator < 0)
                continue;

            const key = line.substring(0, separator).trim();
            const value = line.substring(separator + 1).trim();
            if (key === "auto" && /^(on|off)$/i.test(value))
                autoEnabled = value.toLowerCase() === "on";

        }
        return autoEnabled === null ? null : {
            "autoEnabled": autoEnabled
        };
    }

    function _parseOutputs(rawOutputs) {
        try {
            const parsed = JSON.parse(rawOutputs);
            if (Array.isArray(parsed))
                return parsed.map((output) => {
                return String(output);
            });

        } catch (e) {
        }
        const stripped = rawOutputs.replace(/^\[/, "").replace(/\]$/, "");
        if (stripped.trim().length === 0)
            return [];

        return stripped.split(",").map((output) => {
            return output.trim().replace(/^["']|["']$/g, "");
        }).filter((output) => {
            return output.length > 0;
        });
    }

    Timer {
        interval: root._pollingWidgets.length > 0 ? Math.min.apply(Math, root._pollingWidgets.map(widget => widget.pollIntervalSeconds)) * 1000 : 15000
        running: root._pollingWidgets.length > 0
        repeat: true
        onTriggered: root.refresh()
    }

    Timer {
        id: startupRefresh

        property int remainingAttempts: 5

        interval: 1000
        repeat: true
        onTriggered: {
            if (root.busy)
                return;
            remainingAttempts -= 1;
            root.refresh();
            if (remainingAttempts <= 0)
                stop();
        }
    }

    Timer {
        id: postApplyRefresh

        interval: 400
        onTriggered: root.refresh()
    }

}
