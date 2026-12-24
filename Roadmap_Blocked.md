# Blocked

Work that cannot go further here. Each entry says exactly what would unblock it.

## G-05 — Signed Firefox build for permanent installs

**Blocked on: credentials.** Signing needs an AMO API key (a JWT issuer and secret) from an
addons.mozilla.org account, and `web-ext sign --channel unlisted` uploads the package to Mozilla
under that account. Neither the key nor the account exists in this environment, and neither can be
created without a person.

Checked again on 2026-12-07: `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` are still not set, for the
user or the machine. Two things stand between here and a signed file, and both are the owner's.
Making the key means accepting Mozilla's add-on distribution agreement under a Mozilla account, and
which account that is has to be chosen by the person it belongs to. The signed file is also a
release artifact, so it gets made as part of the next release and not in between.

Everything else it needed is done: the Firefox package passes `web-ext lint` with no errors,
warnings or notices (G-24), and every release carries a source archive that reproduces the package
byte for byte, which is what AMO asks for when the submitted files came out of a build (G-35).

Recommendation: make the key under the Mozilla account that would also own a listed AMO page
later, because unlisted signing then needs only the two variables below and every release can
carry an `.xpi` that survives a restart. Risk: none for users, the agreement is about
distribution terms. Fallback if the answer is no: keep shipping the unsigned `.xpi` with the
temporary-install steps the README already gives.

To unblock: create the API key at https://addons.mozilla.org/developers/addon/api/key/, put it in
the environment as `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`, then

    npx web-ext sign --source-dir dist/firefox --channel unlisted --upload-source-code dist/glossa-source-vX.Y.Z.zip

and attach the signed `.xpi` it returns to the release.

Original item, for the record:

- [ ] G-05 — Signed Firefox build for permanent installs
  Research note 2026-09-10: blocked on G-24 (`data_collection_permissions` is mandatory for new AMO submissions since 2025-11-03) and G-35 (reproducible source archive; esbuild output triggers AMO's source-submission rule and a reviewer must rebuild a byte-identical XPI). The AMO API is v5; `web-ext sign --channel unlisted --upload-source-code`.
  Why: temporary add-ons vanish when Firefox closes. AMO unlisted signing is automated and needs no public listing.
  Evidence: README install section; Astra-Deck 2026-09-04 research confirmed unlisted signing works without a listing.
  Touches: tools/release-firefox.mjs (new, web-ext sign or the AMO API), README.md
  Acceptance: the release carries a signed `.xpi` that installs from `about:addons` and survives a restart.
  Complexity: M

## G-73 — Chrome Web Store and Edge Add-ons listing

**Blocked on: the owner's yes.** A public store listing publishes the extension under the
owner's publisher account and accepts each store's developer terms, which only the owner can
agree to. Nothing in the code stands in the way: the README already has a section written for
store reviewers, and the Chrome ZIP each release builds is what the stores take.

Recommendation: publish to both stores as public listings under the existing Chrome Web Store
publisher account, because a store install is the only way Chrome, Edge and Brave users get
updates (Chromium refuses a self-signed CRX from the web). Risk: review questions about the model
downloads, which the reviewers' section answers (models are data, hash-checked against Mozilla's
catalog). Fallback if the answer is no: keep the ZIP and say in the README why there's no store
version.

To unblock: say yes, then the listing text, screenshots (docs/screenshots) and a privacy page
built from the README's "What is sent" section go up with the next release's Chrome ZIP.

Original item, for the record:

- [ ] P2 — G-73 — Chrome Web Store and Edge Add-ons listing (waits on the owner's yes)
  Why: Glossa installs only as an unpacked ZIP. The README itself says Chromium refuses a self-signed CRX downloaded from the web, so there's no permanent, auto-updating install on Chrome, Edge or Brave. v0.4.0 has 19 Chrome ZIP and 9 CRX downloads (2026-12-24). Every pick in the 2026 translation roundups is a store install, and the one private, offline pick they name, Linguist, made Google its default and added telemetry in v7.1.0.
  Recommend: publish to both stores as public listings under the existing Chrome Web Store publisher account, because it's the only route to updates for Chromium users and the README already has a section written for store reviewers. Risk: review questions about the model downloads, which that section answers (models are data, hash-checked against Mozilla's catalog). Fallback if the answer is no: keep the ZIP and say in the README why there's no store version.
  Evidence: README "Install" and "For store reviewers" sections; release asset counts from the GitHub API on 2026-12-24; browsers.to's 2026 translation roundup; Linguist v7.1.0 release notes.
  Touches: release assets (the existing Chrome ZIP), store listing text and screenshots (docs/screenshots already exist), README install section, a privacy-policy page the stores ask for (README "What is sent" covers the content).
  Acceptance: both listings are live, a store install translates the es fixture, and the README links them.
  Complexity: S
