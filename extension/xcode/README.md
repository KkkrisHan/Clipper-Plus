# Clipper Plus for Safari

The iOS and macOS hosts use `io.github.KkkrisHan.Clipper-Plus`, derived from
the repository origin. The embedded extension adds `.Extension`. Keep the
identifiers stable for upgrades. Builds signed under the upstream identifiers
have a separate identity and need a fresh installation.

The project, scheme and entitlement filenames retain their upstream paths.
Use the Clipper Plus targets. Keep the marketing version in sync with
`src/manifest.safari.json` for all four targets in Debug and Release.
The new bundle identifiers start at native build 1 for version 0.1.4.
Increment that build number together across all targets for each upload.

Before distribution, select the project's Apple development team in Xcode
and verify registration of both identifiers, signing, app and extension
installation, and Safari preferences on Apple devices. The WebExtension
build and static tests do not exercise those steps.
