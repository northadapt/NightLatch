# NightLatch

by [North Adapt](https://github.com/northadapt)

A free password manager for Mac. Use it as an app or in your browser. Your vault is encrypted and never leaves your computer.

![NightLatch in dark mode](docs/dark.png)

## Install

Paste this into Terminal:

```
curl -fsSL https://github.com/northadapt/NightLatch/releases/latest/download/install.sh | bash
```

That's it. It puts NightLatch in Applications and opens it.

Rather download it yourself? Get the `.dmg` from [Releases](https://github.com/northadapt/NightLatch/releases/latest) (`arm64` for M1 and newer, `x64` for Intel). macOS will block it the first time, because we don't pay for an Apple developer account. Run this once and it'll open:

```
xattr -dr com.apple.quarantine /Applications/NightLatch.app && open /Applications/NightLatch.app
```

Both ways skip Apple's check for this app only, so please only use them with a copy from this page.

### In your browser

Turn on **Browser version** in Settings and go to `localhost:7337`. It opens the same vault.

You can also run it without the app. Download the code, then `npm start` (needs Node 20 or newer).

## What you get

- Logins, cards and private notes
- Quick search from anywhere with ⇧⌘ Space, and a menu bar icon
- Encrypted attachments, up to 25 MB each
- 2FA codes
- Password and passphrase generator
- A check for weak, reused and old passwords
- Import from Chrome, Safari, Firefox, 1Password and Bitwarden
- Recovery phrase in case you forget your master password
- A backup of every item that updates as you save and never expires, even for things you delete
- Auto lock and clipboard clearing
- One click updates
- Light and dark mode

No autofill, sync or passkeys yet.

## Is it safe?

The vault is encrypted with AES-256-GCM. The key is locked with your master password using scrypt, and with your recovery phrase if you set one up. All of that happens in the window. The part that saves your vault only ever sees encrypted data.

Nothing goes online except the updater, and that only talks to GitHub when you press the button or turn on daily checks. There are no accounts and no tracking.

A few honest warnings:

- Nobody has audited this yet. Have a read of the code and keep a backup.
- It can't protect you from malware on your Mac or a weak master password.
- While the browser version is on, other accounts on the same Mac can reach the page too. They still need your master password to open anything.
- If you lose your master password **and** your recovery phrase, the vault is gone. We can't get it back for you.

Found a security problem? Please report it privately in the Security tab.

Your vault lives in `~/Library/Application Support/Nightlatch/vault/`.

### The backup

Next to the vault there's a `backup` folder:

- `active` has one small encrypted file for every item in your vault right now. Nothing in the app can delete these.
- `non active` has the things you deleted for good. They stay until you clear them from the bottom of the trash.
- `daily` has the whole vault as it was, for the last 14 days it changed and from before each update.

It's locked with the same master password and recovery phrase as the vault, and it opens without the vault. If `vault.json` is ever lost or damaged, the lock screen offers to rebuild it from here. In the Mac app you can also keep a second copy somewhere else (Settings, Automatic backup). With `npm start`, set `NIGHTLATCH_COPY=/some/folder`.

The file names in there show how many items you have and when each one last changed. Everything else, names included, is encrypted.

## Working on it

```
npm install
npm run app
npm test
```

`public/` is the interface and encryption, `core/` is storage, the local server and updates, `app/` is the Mac window.

<details>
<summary>Making a release</summary>

Add the new version to `CHANGELOG.md`, then go to Actions, Build, Run workflow and type the version. Everyone gets it through the update button.

To get rid of the macOS warning, join the Apple Developer Program and add these repository secrets: `MAC_CERTIFICATE` (Developer ID Application `.p12`, base64), `MAC_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`.

</details>

## License

You can use, change and share the code, even commercially. The one catch: the donation page has to stay in, unchanged and always visible. See [LICENSE](LICENSE).
