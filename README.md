# display-profile-manager

A [Dank Material Shell][dms] plugin for selecting DMS output profiles from the DankBar.

The widget reads profile names, outputs, the active profile, and automatic selection directly from DMS's reactive state. It switches profiles with:

```sh
dms ipc outputs setProfile <profile>
```

## Features

- Shows the active display profile in the bar.
- Lists every DMS output profile in the popout.
- Marks the active profile with a check indicator.
- Switches profiles from the popout.
- Cycles to the next profile from the pill right-click action.
- Can abbreviate profile names to initials in the bar.
- Updates immediately when DMS profile state changes, without background polling or status commands.
- Toggles automatic profile selection from the popout.

## Install

### Automatic

```sh
dms plugins install displayProfileManager
```

### Manual

Symlink the plugin into DMS:

```sh
git clone https://github.com/jankelemen/dank-display-profile-manager.git
ln -s "$PWD/dank-display-profile-manager" ~/.config/DankMaterialShell/plugins/dank-display-profile-manager
```

Then open DMS settings, scan for plugins, enable **Display Profile Manager**, and add it to the DankBar widget list.

## Configuration

Settings live in **DMS Settings -> Plugins -> Display Profile Manager**.

- **Abbreviate profile names**: shows shortened text in the bar, such as `MH` for `my home`, `A` for automatic selection, and `N` when no profile is active.

Profiles themselves are managed by DMS outputs. This plugin only displays and selects them. Existing polling settings from older versions are ignored; no refresh interval is needed.

## Troubleshooting

- **No profiles shown**: run `dms ipc outputs listProfiles` in a terminal and confirm it returns profile lines.
- **Switching fails**: run `dms ipc outputs setProfile <profile>` manually and check the error from DMS.

## Development

There is no build toolchain. DMS loads the QML at runtime.

```sh
dms ipc call plugins reload displayProfileManager
```

[dms]: https://github.com/AvengeMedia/DankMaterialShell

Run the service regression tests with Node.js:

```sh
node tests/service.test.mjs
```

The tests simulate DMS state and command responses without changing display settings.

With Quickshell (`qs`) installed, also run the headless QML binding tests:

```sh
node tests/reactivity.test.mjs
```

These load the real service against stub DMS modules to verify reactive updates for current DMS and the DMS 1.5 state layout, without connecting to the running shell.
