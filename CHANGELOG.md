# Changelog

## 0.6.7

Settings was a long page you had to scroll and read through. It is now split into tabs, so you only see a few rows at a time.

- Five tabs: Security, Mac, Backup, Import and export, and About. Each one fits on a single screen.
- Shorter descriptions under each setting.
- Updates and the GitHub and Donate buttons now sit together under About.
- If a backup is not going through, the Backup tab gets a red dot so it can't be missed.
- Import passwords on the home screen opens the right tab straight away.

## 0.6.6

Another pass over everything since the Settings page changed. One thing turned up.

- In a narrow window, rows with two buttons squeezed their text into a thin column. The buttons now drop onto their own line.

## 0.6.5

- The Donate page now shows North Adapt as the name behind the project.

## 0.6.4

- NightLatch is now published by North Adapt. The name is in the readme, the licence and the About row in Settings. The app itself works the same.

## 0.6.3

NightLatch has a new home on GitHub: github.com/northadapt/NightLatch.

- Updates, the install command and the GitHub link now point there. Nothing else has changed, and your vault is not touched.

## 0.6.2

A tidier Settings page. Nothing about how it works has changed.

- Each part of Settings is now one panel with a row per setting, and the buttons line up in a single column.
- The browser version moved in with the other Mac settings.
- Folder paths sit under their own labels instead of floating between rows, and the vault file is listed with the backup.

## 0.6.1

A small fix for the Mac app.

- The X on an open login, card or note only worked along its bottom edge. The top of the sheet sat over the strip you drag the window by, and the strip was taking the clicks. The whole button works now, and so does clicking outside a sheet near the top of the window to close it.

## 0.6.0

A backup that never goes away, and more fixes from going through the app and the browser version one piece at a time.

**Automatic backup**

- Every login, card and note is copied to a backup folder the moment you save it
- Delete something for good and its copy stays in the backup. It's listed at the bottom of the trash, where you can bring it back, remove it, or clear them all to free up space
- Nothing in the app can remove the backup of something that's still in your vault
- If the vault file is ever lost or damaged, the lock screen offers to rebuild it from the backup with your master password or recovery phrase
- In the Mac app you can keep a second copy in another folder, like a second drive or iCloud Drive. It's in Settings under Automatic backup
- The whole vault is also copied aside before each new version saves to it, and those copies are kept
- Importing one of your own backup files now brings back things you had deleted for good

**Fixed**

- Pressing Enter in the search box opened the first match and closed it again straight away
- After closing a login, the keyboard jumped back to the top of the page instead of staying where you were
- Setting the Mac's date back could stop the vault locking on time
- Running the app and `npm start` on the same vault could lose a save if both saved at once
- A damaged vault file used to look like a wrong password. Now it says so
- Temp files left behind by a crash in the middle of a save get cleaned up
- A mangled settings file could switch the browser version on by itself
- Clearer messages from `npm start` for a bad port or folder, and from the updater when a release is still being uploaded

**Importing**

- Dashlane 2FA codes, Bitwarden custom fields and Proton Pass logins that only have an email now come across
- CSV files saved with semicolons work

## 0.5.1

Bug fixes and improvements again. We did a second pass with different checks and it turned up a few more.

- If the app and the browser version saved at the exact same moment, one save could fail, and in the worst case the vault file could be damaged. Saves now take turns
- The light and dark button fell off the edge when the window was narrow
- Pinning or deleting something that another window had already deleted for good left a blank item behind
- Locking your screen or closing the lid now always locks the vault, even if a save is stuck
- Quitting waits up to 5 seconds for a save to finish, then quits anyway
- Checking for updates still works on shared wifi where GitHub's hourly limit has run out
- NightLatch won't start with a debugger attached, so nothing can listen in on an unlocked vault
- Better for screen readers: the Add button has a name in small windows and item details read properly
- Home shows up to 12 cards and 12 notes, with Show all for the rest

## 0.5.0

Bug fixes and improvements. No new features this time, we went through all the code and sorted out what we found.

**Battery**

- Closing the window now lets NightLatch rest properly. Before, it kept waking up in the background and reading your whole vault every 4 seconds
- Nothing runs on a timer any more unless it's needed, like when a 2FA code is on screen

**Faster**

- No more freeze after unlocking a big vault. With 1,000 logins it used to lock up for most of a second
- Search and long lists are several times quicker
- Making a few changes in a row saves once instead of every time

**Fixed**

- Quitting while something was saving could do nothing, or leave an update stuck on Restarting
- Waking a laptop could keep the vault open when it should have locked
- A file could vanish from a login if you pressed Edit while it was still being added
- The browser version turned itself off for good if its port was busy once
- Websites with a port, like router.lan:8443, had no name. Imported links with a comma were cut short
- Checking for updates on bad wifi could hang for 10 minutes
- If the window ever crashes it now comes back by itself, locked

**Name**

- It's NightLatch now, with a capital L. Your vault stays where it is. The app might close and open again once after this update while it fixes its own name

## 0.4.2

- Gave the Donate page a proper Ko-fi card. It opens in your browser, so NightLatch itself still stays offline

## 0.4.1

- Added a thin line between the two groups in the sidebar

## 0.4.0

- Quick search. Press ⇧⌘ Space from any app, type a couple of letters, hit Enter and the password's copied. You can grab the username, 2FA code or website from there too
- NightLatch now sits in the menu bar. Close the window and it keeps running, and it still locks itself like before
- Attachments. Add photos and files to anything in your vault, like a passport scan or recovery codes. They're encrypted the same as everything else, up to 25 MB each
- Backups now include your attachments

Don't like the shortcut or the menu bar icon? You can change both in Settings.

## 0.3.3

- Fixed updates getting stuck at the last step instead of restarting. If you're on 0.3.2 and hit this, just quit NightLatch and open it again
- The window no longer goes black for a second when you come back to it in light mode

## 0.3.2

First public release. Hello!

- Logins, cards and notes in one encrypted vault that stays on your Mac
- Use it as an app or in your browser, both open the same vault
- 2FA codes, a password generator, and a check for weak or reused passwords
- Recovery phrase, so forgetting your master password isn't the end of the world
- Import from Chrome, Safari, Firefox, 1Password and Bitwarden
- Light and dark mode. Press the switch, it's fun
- Updates from inside the app

It's early days, so keep a backup of anything important. If something breaks, open an issue and we'll take a look.
