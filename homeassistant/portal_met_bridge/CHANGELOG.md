# Changelog

## 0.24.1

- Matches portal-met-bridge v0.24.1. **A shot with an invalid number in a list no longer makes the machine's whole answer unreadable**: a bare `NaN` or `Infinity` is now read as "no value" wherever it stands, and names that contain those words are left alone.
- fflate (zip and `.docx` exports) updated to 0.8.4, and the development tools refreshed. No open advisories for the shipped libraries.

## 0.24.0

- Matches portal-met-bridge v0.24.0. **A Meticulous that asks for authorization can be paired**: when the machine's *require authorization* setting is on, *Connect* opens a pairing window — ask at the machine (someone presses *Allow* on its dial) or type a pairing code — and the app keeps the token the machine gives it. A machine with authorization off connects as before.
- In this app the page reaches the machine through the app's own server: the page hands the token to the server with each request and the server passes it on as the machine's `Authorization`; the server keeps nothing.
- Development tools updated for three advisories (engine.io, ws); the shipped libraries have none.

## 0.23.0

- Matches portal-met-bridge v0.23.0. **The cleaning & maintenance schedule is counted by the shots made, not only by the days passed** ([#9](https://github.com/privaterra/portal-met-bridge/issues/9)): a day of use is a number of shots (2 unless changed under Settings → Machine), so the weekly cleaning is due after 14 shots, the chamber cleaning after 60 and the deep cleaning after 180. Shots in the machine's own history count too. The calendar can be kept as a second limit, or as the only one.
- Security check for this release: no open advisories for the shipped libraries (all current), none for the development tools.

## 0.22.0

- Matches portal-met-bridge v0.22.0. **Temperatures and power** moved from the Machine tab to the **Shots** tab: the graphs follow the brew as it runs, count time from the start of the brew, and keep the brew's readings on screen afterwards; *Save to History* keeps them as a record (or every brew's, under Settings → Heating).
- **History** has two folding sections, *Brews* and *Temperatures and power*. Kept records can be listed, opened, compared (lined up at the start of each brew), analysed side by side, exported as a zip and deleted.
- The browser's database gains a store for these records (version 5); nothing changes for existing shots. Records are part of *Back up all*.
- Security check for this release: no open advisories for the shipped libraries (all current), none for the development tools.

## 0.21.0

- Matches portal-met-bridge v0.21.0. **Settings → Refractometer**: a guided calibration that follows a brew (zero the refractometer, take the sample, pair the reading with the Portal's conductivity for that brew), the procedure as text, and a history of every reading that can be edited or deleted, with each coffee's calibration.
- The Portal driver is now **tested on a physical Belka Portal by the author**; the notes that said otherwise are updated.
- Security check for this release: no open advisories for the shipped libraries (all current), none for the development tools.

## 0.20.0

- Matches portal-met-bridge v0.20.0. **Settings sections fold** (compact by default; a picker chooses compact, detailed or as left), with new sections **Heating** (the ready-to-brew rule moved here, plus an option to save the Machine tab's temperature graphs as JPEG, PDF and CSV with the brew they belong to) and **Brew Prep.** (grind prep checklist, the water you brew with, the pick-lists).
- **AI review**: Meticulous Community data in the analysis (on by default; a checklist of what to read; Claude connects through its Meticulous Community connector, for ChatGPT, Grok and Gemini the app looks the answers up — this needs the browser to reach `community.meticuloushome.com`), a checklist of the report's sections and of what is sent, an editable query window, and Grok (xAI) as a provider. A ticked shot on the Analysis tab can be edited or deleted there.
- **Machine tab → Cleaning & maintenance**: Meticulous's weekly, monthly and three-monthly cleaning jobs with the dates you did them, a reminder of the next one, and a check of the piston after every brew.

## 0.19.1

- **Security release** — matches portal-met-bridge v0.19.1, the first release of the 0.19 changes (0.19.0 was tagged but its release build failed; the app is the same). The app's server now refuses requests that come from another website (before, a page you visited could have reached the app on your LAN, including the machine relay) and answers only to addresses, `homeassistant`, `.local` names and its certificate's names; a new option **`allowed_hosts`** lists any other name you use (a DuckDNS name, a reverse proxy). If the page suddenly says *421*, that is the option to fill in.
- A profile name containing markup no longer runs in the Analysis tab. The page runs under a Content-Security-Policy; restored backups are normalised; a settings file can no longer change where an API key is sent.
- The PDF library was replaced by its current version (jsPDF 2.5.2 → 4.2.1, which closes twelve published advisories); every bundled library is now checksummed and checked for advisories before a release.
- The container upgrades its Alpine packages on every build.

## 0.18.0

- Matches portal-met-bridge v0.18.0: rating settings (on/off, 1–5 or 1–9 scale, rate when the shot completes or afterwards), switches for where per-shot files and History exports go, *Write a backup now* and *Restore…* ask (the restore picker lists the backups in `/share/portal-met-bridge/backups`), *Export selected* in History, a Beans tab with an editor and a link per coffee; the duplicate Shots block on the left is gone.

## 0.17.1

- Matches portal-met-bridge v0.17.1: the macOS build fixed (the v0.17.0 tag had no release), the Machine tab escapes everything the machine answers, CSV exports neutralize formula-like fields, the Analysis shot picker keeps rated rows on one line.

## 0.17.0

- Matches portal-met-bridge v0.17.0: the PDF report ends with the shot's saved AI review; reviews of several shots are continued automatically when the model stops at its output limit; *Suggested changes* comments on every stage; a 1–5 star rating and a comment after each shot (History ★ column, the review reads them); the new tagline.

## 0.16.0

- The page is also served over **https on port 8788** (`ssl: self-signed` makes a certificate on first start, `ssl: home-assistant` uses Home Assistant's own from `/ssl`, `off` disables it) — the way to get Web Bluetooth for the Portal on a LAN address; the plain-http page links to the certificate and explains the trust step, and the Chrome flag route still works. On the https page the machine is reached through the app's `/machine/` relay.
- The page's **Stop** button now stops this app in Home Assistant (Supervisor API; `hassio_api: true`).
- Reviews of several shots compare them in every section.
- Docs: what to do when the *Add repository* badge says *refused to connect*.

## 0.15.0

- Matches portal-met-bridge v0.15.0: the Stop button (the server part is disabled in this app with `ALLOW_QUIT=0`, since Home Assistant would only restart it), the green *Start brew* when the water has reached the profile's temperature (Settings → Machine → Ready to brew), consecutive numbering in AI reviews, and the fixed PDF report layout.

## 0.14.0

- First release as a Home Assistant app: the server runs on the Home Assistant machine with `HOST=0.0.0.0` and keeps the page's files in `data_dir` (default `/share/portal-met-bridge`).
- Matches portal-met-bridge v0.14.0, which added the *Files and folders* setting (downloads / a folder picked in Chrome / the server's data folder; a root folder and a subfolder per kind; an automatic full backup after every change).
