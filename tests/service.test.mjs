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
    const deferred = [];
    const errors = [];
    const timer = () => ({ running: false, start() { this.running = true; }, restart() { this.running = true; }, stop() { this.running = false; } });
    const startupRefresh = timer();
    const postApplyRefresh = timer();
    const root = {
        profiles: [{ name: 'work', outputs: ['DP-3'], active: true }],
        activeProfileName: 'work', autoEnabled: false, lastError: '', lastRefreshText: '',
        refreshing: false, applying: false, _refreshPending: false, _widgets: [],
        get busy() { return this.refreshing || this.applying; }
    };
    loadFunctions(serviceSource, {
        root, startupRefresh, postApplyRefresh,
        Proc: { runCommand(id, command, callback, debounceMs, timeoutMs) { requests.push({ id, command, callback, timeoutMs }); } },
        Qt: { formatDateTime() { return '12:00:00'; }, callLater(callback) { if (!deferred.includes(callback)) deferred.push(callback); } },
        ToastService: { showError(title, message) { errors.push({ title, message }); } }
    });
    return {
        root, requests, errors, startupRefresh, postApplyRefresh,
        respond(stdout, exitCode = 0) {
            const request = requests.shift();
            assert.ok(request, 'expected a pending command');
            request.callback(stdout, exitCode);
        },
        flush() { deferred.splice(0).forEach(callback => callback()); },
        verifySwitch() { assert.equal(postApplyRefresh.running, true); postApplyRefresh.stop(); root.refresh(); }
    };
}

const profiles = 'home -> ["eDP-1","DP-3"]\nwork [active,matched] -> ["DP-3"]';

test('refresh parses installed DMS output and completes both reads', () => {
    const s = createService();
    s.root.refresh();
    s.respond('auto: off\nactive: work');
    assert.equal(s.root.refreshing, true);
    s.respond(profiles);
    assert.equal(s.root.activeProfileName, 'work');
    assert.equal(s.root.profiles.length, 2);
    assert.equal(s.root.profiles[1].active, true);
    assert.equal(s.root.busy, false);
    assert.equal(s.root.lastError, '');
});

test('auto mode is recognized and stops startup retries', () => {
    const s = createService();
    s.startupRefresh.start();
    s.root.refresh();
    s.respond('auto: on\nactive: work');
    assert.equal(s.root.autoEnabled, true);
    assert.equal(s.root.profiles.length, 0);
    assert.equal(s.startupRefresh.running, false);
    assert.equal(s.root.busy, false);
});

test('failed or malformed status preserves the previous auto state', () => {
    for (const [output, code] of [['connection refused', 1], ['unrecognized output', 0], ['auto: maybe', 0]]) {
        const s = createService();
        s.root.autoEnabled = true;
        s.root.refresh();
        s.respond(output, code);
        assert.equal(s.root.autoEnabled, true);
        assert.equal(s.root.activeProfileName, 'work');
        assert.ok(s.root.lastError);
        assert.equal(s.requests.length, 0);
        assert.equal(s.root.busy, false);
    }
});

test('zero-exit DMS errors and unconfirmed switches never mark a profile active', () => {
    for (const output of ['ERROR: Profile not found: home', 'ERROR: Auto profile selection is enabled. Use toggleAuto first', '']) {
        const s = createService();
        s.root.setProfile('home');
        s.respond(output);
        assert.equal(s.root.activeProfileName, 'work');
        assert.ok(s.root.lastError);
        assert.equal(s.errors.length, 1);
        assert.equal(s.postApplyRefresh.running, false);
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

test('switches and auto toggles cannot overlap reads or another switch', () => {
    const s = createService();
    s.root.refresh();
    s.root.setProfile('home');
    s.root.toggleAuto();
    assert.equal(s.requests.length, 1);
    s.respond('auto: off');
    s.respond(profiles);
    s.root.setProfile('home');
    s.root.setProfile('other');
    s.root.toggleAuto();
    assert.equal(s.requests.length, 1);
    assert.equal(s.requests[0].command.at(-1), 'home');
});

test('overlapping refresh requests coalesce into one follow-up', () => {
    const s = createService();
    s.root.refresh();
    s.root.refresh();
    s.root.refresh();
    assert.equal(s.requests.length, 1);
    s.respond('auto: off');
    s.respond(profiles);
    s.flush();
    assert.equal(s.requests.length, 1);
    s.respond('auto: off');
    s.respond(profiles);
    s.flush();
    assert.equal(s.requests.length, 0);
});

test('a successful switch is verified without polling or a widget callback', () => {
    const s = createService();
    s.root.setProfile('home');
    s.root.refresh();
    s.root.refresh();
    assert.equal(s.requests.length, 1);
    s.respond('PROFILE_SET_SUCCESS: home\n');
    s.verifySwitch();
    assert.equal(s.requests.length, 1);
    s.respond('auto: off');
    s.respond('home [active] -> ["eDP-1"]');
    s.flush();
    assert.equal(s.root.activeProfileName, 'home');
    assert.equal(s.root.busy, false);
    assert.equal(s.requests.length, 0);
});

test('auto toggle validates its response and schedules verification', () => {
    const s = createService();
    s.root.toggleAuto();
    s.respond('Auto profile selection: enabled\n');
    assert.equal(s.root.autoEnabled, true);
    s.verifySwitch();
    s.respond('auto: on');
    assert.equal(s.root.busy, false);
    s.root.toggleAuto();
    s.respond('ERROR: unavailable');
    assert.equal(s.root.autoEnabled, true);
    assert.equal(s.errors.length, 1);
});

test('list failures retain existing profiles and their diagnostic', () => {
    const s = createService();
    s.root.refresh();
    s.respond('auto: off');
    s.respond('ERROR: unavailable');
    assert.equal(s.root.activeProfileName, 'work');
    assert.equal(s.root.profiles.length, 1);
    assert.equal(s.root.lastError, 'ERROR: unavailable');
});

test('multiple widgets share startup and release their registrations', () => {
    const s = createService();
    const first = { pollingEnabled: true, pollIntervalSeconds: 15 };
    const second = { pollingEnabled: true, pollIntervalSeconds: 30 };
    s.root.registerWidget(first);
    s.root.registerWidget(second);
    assert.equal(s.requests.length, 1);
    assert.equal(s.root._widgets.length, 2);
    s.root.unregisterWidget(first);
    assert.equal(s.root._widgets.length, 1);
    s.root.unregisterWidget(second);
    assert.equal(s.root._widgets.length, 0);
    assert.equal(s.startupRefresh.running, false);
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
