# Code signing policy

**Status:** Windows releases are not signed yet. Ink Studio is applying to the SignPath Foundation for a free certificate for open-source projects. This page describes the rules signed releases will follow.

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## What is signed

- The Windows program, its installers (`.exe` and `.msi`) and the program in the portable ZIP.
- Only files built from the source code in [this repository](https://github.com/praisesora/inkstudio) by its [release workflow](./.github/workflows/release.yml) on GitHub Actions.
- `dxcompiler.dll` is Microsoft's open-source [DirectX Shader Compiler](https://github.com/microsoft/DirectXShaderCompiler). It is shipped unchanged and is not signed by this project.

## Roles

- Author, reviewer and approver: [Sora (@praisesora)](https://github.com/praisesora)

Changes from other contributors are reviewed by Sora before they are merged. Every signing request is approved by hand.

## Privacy

Ink Studio has no telemetry and no accounts. By default it checks GitHub for a new version when it starts. You can turn this off in `Preferences` with `Automatically check for updates on startup`. Other network features run only when you start them. The full list, including the services they use, is in the [privacy policy](./PRIVACY.md).

## Uninstalling

- Installer: Windows `Settings` → `Apps` → `Installed apps` → `Ink Studio` → `Uninstall`.
- Portable version: delete its folder. It also contains your settings, brushes and recovery files, so copy the `data` folder first if you want to keep them.

## Reporting a problem

If a signed file looks wrong or behaves unexpectedly, open an issue on [GitHub](https://github.com/praisesora/inkstudio/issues).
