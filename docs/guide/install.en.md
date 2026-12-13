**English** | [中文](install.zh.md)

[← Back to README](../../README_en.md)

# Download and install

Download official installers only from [GitHub Releases](https://github.com/EthanYoQ/Pagekin/releases/latest).

System requirements: Windows x64, macOS (separate installers for Apple silicon and Intel), or Ubuntu 24.04 Desktop x64 (preview). You also need a model service: a cloud API key, or a local inference service such as Ollama.

## Which file to download

On the download page, choose one file under Assets for your computer:

| Your computer | Download this file |
| --- | --- |
| Windows x64 | `ai-novel-writer-setup-<version>.exe` |
| Mac with Apple silicon (M1, M2, and so on) | `ai-novel-writer-mac-arm64-<version>-installer.dmg` |
| Mac with an Intel processor | `ai-novel-writer-mac-x64-<version>-installer.dmg` |
| Ubuntu 24.04 Desktop x64 (preview) | `ai-novel-writer-linux-x64-<version>.deb` |

If you don't know which Mac you have, open the Apple menu in the top-left corner and choose "About This Mac". A Mac with Apple silicon shows a "Chip" line. A Mac with an Intel processor shows a "Processor" line that names Intel.

You don't need the other files. `.blockmap` and `latest.yml` are for automatic updates, `.sha256` is for checking the installer, and Source code is the source code.

## Windows x64

1. Run the installer. An upgrade updates only the application and does not delete books, character cards, or settings. Back up important work first anyway.
2. After installation, check for updates under "Settings → About & updates". A new version is announced first. It downloads only after you choose "Download update", and when it finishes you choose to restart now or later.
3. Older portable ZIP builds cannot get the updater automatically. Install an official installer manually once.

You can also install with Windows Package Manager (WinGet), which downloads the official Windows x64 installer from Pagekin GitHub Releases.

```powershell
winget install --id EthanYoQ.Pagekin --exact --source winget
```

### Windows protected your PC

The installer is not code-signed, so Windows may show "Windows protected your PC". First confirm that the installer came from this repository's official GitHub Release. Then continue:

1. Select "More info".
2. Select "Run anyway".

### Smart App Control on Windows 11 blocked Pagekin

Some Windows 11 PCs have Smart App Control turned on. It blocks unsigned apps and offers no "Run anyway" option. Pagekin is not code-signed, so on these PCs it may not install or open. Microsoft states that [individual apps can't be allowed at this time](https://support.microsoft.com/en-us/windows/smart-app-control-frequently-asked-questions-285ea03d-fa88-4d56-882e-6698afdb7003).

To check, open "Windows Security → App & browser control" and see whether Smart App Control is "On". It protects the whole PC, so we don't recommend turning it off just to install Pagekin. Use a PC where it isn't on instead.

### Antivirus software blocked or deleted a file

Pagekin reads and writes files through its file helper, `resources\security\windows-safe-file-system.exe` in the installation folder. Antivirus software, such as Microsoft Defender, Huorong, or 360, may delete this file by mistake or block it from running. If you see "Pagekin is missing a file" at startup, or "Pagekin’s file helper won’t run" later, this is probably the cause. Your books are safe, and the setup and chapters you write yourself still save. Restore this file, or mark it as trusted, to use AI writing, import files, and export novels again.

First check whether the file is there. Right-click the "书童 Pagekin" icon on the desktop, choose "Open file location", and open the `resources\security` folder. If the file is still there, your antivirus software may be blocking it from running. Mark the file as trusted, and then open Pagekin again. If that doesn't help, [open an issue on GitHub](https://github.com/EthanYoQ/Pagekin/issues).

If the file is missing, confirm that the installer came from this repository's official GitHub Release. Then restore the file:

1. Find `windows-safe-file-system.exe` in your antivirus software's quarantine, restore it, and mark it as trusted. In Microsoft Defender, open "Windows Security → Virus & threat protection → Protection history", expand the item, and choose "Restore" under "Actions". If Defender reports the file again, choose "Allow on device".
2. Open Pagekin again.

If the file is not in quarantine, run the installer again and install to the same folder. Your books and settings are kept. If the file is blocked again, it is now in quarantine, so go back to step 1 and restore it. If that doesn't help, [open an issue on GitHub](https://github.com/EthanYoQ/Pagekin/issues).

## macOS (Apple Silicon and Intel)

The app is named "书童" in Finder and in macOS messages. It is the Chinese name of Pagekin.

1. Open the DMG, drag "书童" to Applications, and open it from there.
2. The app announces new versions but does not download or replace itself on macOS. Updating opens the official Release page so you can download the installer for your architecture.

Both installers are ad-hoc signed, have no Developer ID signature, and are not notarized by Apple, so macOS blocks the app the first time you open it. First confirm that the installer came from this repository's official GitHub Release. Then follow the steps for your macOS version. To see the version, choose "About This Mac" in the Apple menu.

### Open Pagekin on macOS 15 and later

1. Double-click "书童". When macOS says that it can't be opened, close the message. Don't move the app to the Trash.
2. Open "System Settings → Privacy & Security", scroll down to "Security", and select "Open Anyway". This button appears only for about an hour after you double-click the app. If you don't see it, double-click the app again.
3. Confirm that you want to open the app, and enter your Mac login password.

After that, double-click the app to open it.

### Open Pagekin on macOS 14 and earlier

1. In Finder, open the Applications folder. Don't use Launchpad, because it doesn't have the menu you need.
2. Control-click "书童" and choose "Open".
3. In the message that appears, select "Open" again.

After that, double-click the app to open it.

### macOS says the app is damaged

If macOS says that the app is damaged and can't be opened, delete the app and the installer. Then download the installer again from the official GitHub Release and reinstall. If you still see the message, open Terminal and run:

```bash
xattr -dr com.apple.quarantine /Applications/书童.app
```

Then double-click "书童" again. This command only removes the mark that macOS adds to downloaded files. It doesn't change the app itself. macOS no longer blocks the app after that, so do this only for an installer from the official GitHub Release.

## Ubuntu (preview, x64)

The Linux build is a preview. Since 1.5.6, you can download it from the page above. If the latest version has no deb yet, open [all releases](https://github.com/EthanYoQ/Pagekin/releases) and find the most recent version that has one. It has been tested only on Ubuntu 24.04 Desktop, and there is no AppImage.

1. Install: open a terminal in the download folder and run the command below with the name of the file you downloaded. Keep the `./`. Dependencies are installed automatically. Then open "书童 Pagekin" from the app list.

   ```bash
   sudo apt install ./ai-novel-writer-linux-x64-1.5.6.deb
   ```

2. Update: the Linux build has no in-app updates. Download the new deb, quit Pagekin, and run the same command with the new file. It installs over the old version. Your books and settings are kept.
3. Uninstall: run `sudo apt remove ai-novel-writer`. Your books and settings are not deleted.
4. Save (Ctrl+S) before you log out, restart, or shut down. If you have unsaved changes, Ubuntu's default GNOME desktop tells you so in its confirmation dialog. Other desktops don't. If you continue, or the 60-second countdown ends, the changes are not saved to the book. Pagekin usually returns them when you reopen the book, but the last few seconds of typing may be lost.
5. Chinese input: the built-in ibus works. With fcitx5, a word you are still composing is lost if you type punctuation right away. Press Space to commit the word first, or start Pagekin from a terminal with `ai-novel-writer --ozone-platform=x11`.
6. Secrets: model API keys are stored in plain text in a configuration file under your home folder, readable only by your system account. The cloud backup password is encrypted with the system keyring. With automatic login, the system asks you to unlock the keyring first. If you don't, a saved password can't be used and you enter it again. A newly entered password lasts only until you quit.

## FAQ

### How do I upgrade to 1.5.x?

If you have 1.1.0 or later installed, you get an in-app update notice (on macOS, download the new installer by hand). For a project from 1.1.0 or earlier, choose "Import" in the library and then "Import an old project copy". Importing creates a new copy and leaves the original project untouched. Some very old projects cannot be imported. Keep using the original version to open them.

**Before you upgrade to 1.5.6, back up important books.** If you are upgrading from 1.2.x or later, open each book in your current version, go to "Settings → Project backup", and select "Export local archive". When 1.5.6 opens a project, it upgrades the project data. After that, 1.5.5 and earlier cannot open the project, and they cannot restore archives exported from 1.5.6. If you write the same book on more than one computer, upgrade all of them to 1.5.6.

1.5.0 and 1.5.3 also upgraded the project data. After 1.5.0 opens a project, 1.4.x and earlier cannot open it or restore archives exported from 1.5.0. After 1.5.3 opens a project, 1.5.0 and earlier cannot open it or restore archives exported from 1.5.3.

### Windows or macOS says the installer is unsafe. What should I do?

The Windows installer is unsigned, and the Mac installers are only ad-hoc signed and not notarized by Apple, so the system warns you. After confirming the installer came from this repository's official GitHub Release, follow the steps above for [Windows](#windows-protected-your-pc), [macOS 15 and later](#open-pagekin-on-macos-15-and-later), or [macOS 14 and earlier](#open-pagekin-on-macos-14-and-earlier).

If Pagekin helps, star it on [the repository page](https://github.com/EthanYoQ/Pagekin).
