import QtQuick
import Quickshell
import qs.Common
import qs.Modules.Settings.DisplayConfig
import qs.Services
pragma Singleton

Singleton {
    id: root

    readonly property bool autoEnabled: SettingsData.displayProfileAutoSelect
    readonly property string activeProfileId: {
        // DMS 1.5 stores active profiles in SettingsData; newer releases use SessionData.
        const activeProfiles = "activeDisplayProfile" in SessionData ? SessionData.activeDisplayProfile : SettingsData.activeDisplayProfile;
        return activeProfiles[CompositorService.compositor] || "";
    }
    readonly property string activeProfileName: {
        const profile = DisplayConfigState.validatedProfiles[root.activeProfileId];
        return profile ? profile.name : "";
    }
    readonly property var profiles: root._buildProfileList(DisplayConfigState.validatedProfiles, root.activeProfileId)
    property string lastError: ""
    property bool applying: false
    readonly property bool busy: applying || DisplayConfigState.profilesLoading

    function _buildProfileList(profilesById, activeId) {
        const profiles = [];
        for (const id in profilesById) {
            const profile = profilesById[id];
            if (!profile.name)
                continue;
            profiles.push({
                "name": profile.name,
                "outputs": Object.keys(profile.outputs),
                "active": id === activeId
            });
        }
        return profiles;
    }

    function setProfile(profileName) {
        if (root.busy || root.autoEnabled || profileName === root.activeProfileName)
            return;
        if (!profileName) {
            root.lastError = "Profile name is empty.";
            ToastService.showError("Display profile switch failed", root.lastError);
            return;
        }
        root.applying = true;
        root._runCommand("setProfile", [profileName], (stdout, exitCode) => {
            let error = root._commandError("setProfile", stdout, exitCode);
            if (!error && stdout.split(/\r?\n/).indexOf("PROFILE_SET_SUCCESS: " + profileName) === -1)
                error = "DMS did not confirm the profile switch: " + stdout.trim();
            root.applying = false;
            if (error) {
                root.lastError = error;
                ToastService.showError("Display profile switch failed", error);
                return;
            }
            root.lastError = "";
        }, 10000);
    }

    function toggleAuto() {
        if (root.busy)
            return;
        root.applying = true;
        root._runCommand("toggleAuto", [], (stdout, exitCode) => {
            let error = root._commandError("toggleAuto", stdout, exitCode);
            const match = stdout.match(/^Auto profile selection: (enabled|disabled)$/m);
            if (!error && !match)
                error = "DMS did not confirm automatic profile selection: " + stdout.trim();
            root.applying = false;
            if (error) {
                root.lastError = error;
                ToastService.showError("Auto profile selection failed", error);
                return;
            }
            root.lastError = "";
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

        if (root.profiles.length === 0)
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

}
