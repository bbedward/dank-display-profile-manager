import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import vm from 'node:vm';

const serviceSource = readFileSync(new URL('../DisplayProfileService.qml', import.meta.url), 'utf8');

function loadFunctions(source, context) {
    vm.createContext(context);
    vm.runInContext(source.match(/^    function [\s\S]*?^    }/gm).join('\n'), context);
    for (const [name, value] of Object.entries(context)) {
        if (typeof value === 'function') context.root[name] = value;
    }
}

function createService() {
    const requests = [];
    const errors = [];
    const root = {
        profiles: [{ name: 'work', outputs: ['DP-3'], active: true }],
        activeProfileName: 'work', autoEnabled: false, lastError: '',
        profilesLoading: false, applying: false,
        get busy() { return this.profilesLoading || this.applying; }
    };
    loadFunctions(serviceSource, {
        root,
        Proc: { runCommand(id, command, callback, debounceMs, timeoutMs) { requests.push({ id, command, callback, timeoutMs }); } },
        ToastService: { showError(title, message) { errors.push({ title, message }); } }
    });
    return {
        root, requests, errors,
        respond(stdout, exitCode = 0) {
            const request = requests.shift();
            assert.ok(request, 'expected a pending command');
            request.callback(stdout, exitCode);
        }
    };
}

test('profile list uses IDs for active state and preserves names and outputs', () => {
    const s = createService();
    const profiles = s.root._buildProfileList({
        a: { name: 'home [matched] -> "desk"', outputs: { 'eDP-1': {}, 'DP-3': {} } },
        b: { name: 'work', outputs: { 'DP-3': {} } },
        c: { name: '', outputs: { 'HDMI-A-1': {} } }
    }, 'b');
    assert.deepEqual(JSON.parse(JSON.stringify(profiles)), [
        { name: 'home [matched] -> "desk"', outputs: ['eDP-1', 'DP-3'], active: false },
        { name: 'work', outputs: ['DP-3'], active: true }
    ]);
    assert.equal(s.root._buildProfileList({}, 'missing').length, 0);
    assert.equal(s.requests.length, 0);
});

test('zero-exit DMS errors and unconfirmed switches never mark a profile active', () => {
    for (const output of ['ERROR: Profile not found: home', 'ERROR: Auto profile selection is enabled. Use toggleAuto first', '']) {
        const s = createService();
        s.root.setProfile('home');
        s.respond(output);
        assert.equal(s.root.activeProfileName, 'work');
        assert.ok(s.root.lastError);
        assert.equal(s.errors.length, 1);
        assert.equal(s.root.busy, false);
    }
});

test('nonzero command failures preserve actionable diagnostics', () => {
    const s = createService();
    s.root.setProfile('home');
    s.respond('permission denied', 1);
    assert.equal(s.root.lastError, 'permission denied');
    assert.equal(s.errors[0].message, 'permission denied');
});

test('switches and auto toggles cannot overlap DMS loading or another action', () => {
    const s = createService();
    s.root.profilesLoading = true;
    s.root.setProfile('home');
    s.root.toggleAuto();
    assert.equal(s.requests.length, 0);
    s.root.profilesLoading = false;
    s.root.setProfile('home');
    s.root.setProfile('other');
    s.root.toggleAuto();
    assert.equal(s.requests.length, 1);
    assert.equal(s.requests[0].command.at(-1), 'home');
});

test('switch guards reject automatic selection, the active profile, and empty names', () => {
    const s = createService();
    s.root.autoEnabled = true;
    s.root.setProfile('home');
    s.root.autoEnabled = false;
    s.root.setProfile('work');
    s.root.setProfile('');
    assert.equal(s.requests.length, 0);
    assert.equal(s.errors.length, 1);
});

test('successful actions leave state updates to DMS and issue no verification commands', () => {
    const s = createService();
    s.root.lastError = 'previous error';
    s.root.setProfile('home');
    s.respond('PROFILE_SET_SUCCESS: home\n');
    assert.equal(s.root.activeProfileName, 'work');
    assert.equal(s.root.profiles[0].active, true);
    assert.equal(s.root.lastError, '');
    assert.equal(s.root.busy, false);
    s.root.toggleAuto();
    s.respond('Auto profile selection: enabled\n');
    assert.equal(s.root.autoEnabled, false);
    assert.equal(s.root.busy, false);
    assert.equal(s.requests.length, 0);
});

test('auto toggle validates confirmation and preserves diagnostics', () => {
    for (const [output, code] of [['ERROR: unavailable', 0], ['unexpected output', 0], ['connection refused', 1]]) {
        const s = createService();
        s.root.autoEnabled = true;
        s.root.toggleAuto();
        s.respond(output, code);
        assert.equal(s.root.autoEnabled, true);
        assert.ok(s.root.lastError);
        assert.equal(s.errors.length, 1);
        assert.equal(s.root.busy, false);
    }
});

test('cycling handles missing active profiles, empty lists, and automatic selection', () => {
    const s = createService();
    s.root.profiles.push({ name: 'home', outputs: ['eDP-1'], active: false });
    assert.equal(s.root.nextProfileName(), 'home');
    s.root.activeProfileName = 'missing';
    assert.equal(s.root.nextProfileName(), 'work');
    s.root.autoEnabled = true;
    assert.equal(s.root.nextProfileName(), '');
    s.root.autoEnabled = false;
    s.root.profiles = [];
    assert.equal(s.root.nextProfileName(), '');
});

test('command wrapper captures stderr without interpreting arguments as shell code', () => {
    const s = createService();
    const profileName = 'home "quoted"; $(printf unsafe)';
    s.root.setProfile(profileName);
    const command = s.requests[0].command;
    assert.equal(command.at(-1), profileName);
    const result = spawnSync(command[0], [...command.slice(1, 4), 'sh', '-c', 'printf "%s" "$1" >&2; exit 7', 'diagnostic', profileName], { encoding: 'utf8' });
    assert.equal(result.status, 7);
    assert.equal(result.stdout, profileName);
    assert.equal(result.stderr, '');
});

test('popup prioritizes errors over the active profile and automatic mode', () => {
    const root = { autoEnabled: true, activeProfile: { outputs: ['DP-3'] } };
    const service = { lastError: 'permission denied', outputsLabel() { return 'DP-3'; } };
    const source = readFileSync(new URL('../DisplayProfileManager.qml', import.meta.url), 'utf8');
    loadFunctions(source, { root, DisplayProfileService: service });
    assert.equal(root.detailText(), 'permission denied');
    service.lastError = '';
    assert.equal(root.detailText(), 'Auto profile selection is on');
});
