import AppKit
import Virtualization

struct VMProblem: LocalizedError {
    let reason: String
    var errorDescription: String? { reason }
    init(_ reason: String) { self.reason = reason }
}

@MainActor
struct Guest {
    let folder = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Virtual Machines/Hobkin QA/Test Mac.bundle", isDirectory: true)
    let media = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("Hobkin QA.iso")
    private let lease: FileHandle

    init() throws {
        let base = folder.standardizedFileURL
        guard base.resolvingSymlinksInPath() == base else { throw VMProblem("Expected the local Test Mac bundle.") }
        let file = base.appendingPathComponent("MachineIdentifier")
        lease = try FileHandle(forReadingFrom: file)
        guard flock(lease.fileDescriptor, LOCK_EX | LOCK_NB) == 0 else { throw VMProblem("The guest is already in use.") }
    }

    var disk: URL { folder.appendingPathComponent("Disk.img") }
    var aux: URL { folder.appendingPathComponent("AuxiliaryStorage") }
    var hardware: URL { folder.appendingPathComponent("HardwareModel") }
    var identifier: URL { folder.appendingPathComponent("MachineIdentifier") }
    var ethernet: URL { folder.appendingPathComponent("NetworkAddress") }
    static let cpus = 4
    static let memory: UInt64 = 8 << 30

    func configuration() throws -> VZVirtualMachineConfiguration {
        for url in [disk, aux, identifier, hardware, ethernet, media] {
            let info = try url.resourceValues(forKeys: [.isSymbolicLinkKey, .isRegularFileKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true else { throw VMProblem("Unexpected file: " + url.lastPathComponent) }
        }
        guard VZVirtualMachine.isSupported,
              let model = VZMacHardwareModel(dataRepresentation: try Data(contentsOf: hardware)), model.isSupported,
              let id = VZMacMachineIdentifier(dataRepresentation: try Data(contentsOf: identifier)),
              let address = VZMACAddress(string: try String(contentsOf: ethernet, encoding: .utf8))
        else { throw VMProblem("This Mac cannot open the selected virtual hardware.") }
        let platform = VZMacPlatformConfiguration()
        platform.hardwareModel = model
        platform.machineIdentifier = id
        platform.auxiliaryStorage = VZMacAuxiliaryStorage(url: aux)
        let config = VZVirtualMachineConfiguration()
        config.platform = platform
        config.bootLoader = VZMacOSBootLoader()
        config.cpuCount = Self.cpus
        config.memorySize = Self.memory
        let screen = VZMacGraphicsDeviceConfiguration()
        screen.displays = [VZMacGraphicsDisplayConfiguration(widthInPixels: 2560, heightInPixels: 1600, pixelsPerInch: 220)]
        config.graphicsDevices = [screen]
        config.keyboards = [VZMacKeyboardConfiguration()]
        // Newer macOS guests prefer the virtual trackpad when both are present.
        // Use the USB pointer for physical mouse wheels, without capturing the host pointer.
        config.pointingDevices = [VZUSBScreenCoordinatePointingDeviceConfiguration()]
        let adapter = VZVirtioNetworkDeviceConfiguration()
        adapter.macAddress = address
        adapter.attachment = VZNATNetworkDeviceAttachment()
        config.networkDevices = [adapter]
        // Play through the Mac's default output. No input stream or microphone access.
        let speakers = VZVirtioSoundDeviceOutputStreamConfiguration()
        speakers.sink = VZHostAudioOutputStreamSink()
        let sound = VZVirtioSoundDeviceConfiguration()
        sound.streams = [speakers]
        config.audioDevices = [sound]
        let drive = try VZDiskImageStorageDeviceAttachment(url: disk, readOnly: false)
        let installer = try VZDiskImageStorageDeviceAttachment(url: media, readOnly: true)
        config.storageDevices = [
            VZVirtioBlockDeviceConfiguration(attachment: drive),
            VZUSBMassStorageDeviceConfiguration(attachment: installer)
        ]
        config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
        try config.validate()
        return config
    }
}

@main @MainActor
final class TestMac: NSObject, NSApplicationDelegate, NSWindowDelegate, VZVirtualMachineDelegate, VZGraphicsDisplayObserver {
    private var window: NSWindow?
    private var vm: VZVirtualMachine?
    private var guest: Guest?

    static func main() {
        let app = NSApplication.shared
        let delegate = TestMac()
        do {
            let guest = try Guest()
            delegate.guest = guest
            delegate.vm = VZVirtualMachine(configuration: try guest.configuration())
        } catch {
            note(error.localizedDescription)
            exit(1)
        }
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let vm else { return }
        let bar = NSMenu()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Hide Test Mac", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Shut Down Test Mac…", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let mainItem = NSMenuItem()
        mainItem.submenu = appMenu
        bar.addItem(mainItem)
        let viewMenu = NSMenu(title: "View")
        let fullscreen = viewMenu.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullscreen.keyEquivalentModifierMask = [.command, .control]
        let viewItem = NSMenuItem()
        viewItem.submenu = viewMenu
        bar.addItem(viewItem)
        NSApp.mainMenu = bar
        let frame = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1280, height: 840)
        let content = NSRect(x: 0, y: 0, width: min(1280, frame.width * 0.9), height: min(800, frame.height * 0.88))
        let window = NSWindow(contentRect: content, styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        self.window = window
        window.delegate = self
        window.title = "Hobkin QA — Starting Test Mac"
        window.contentMinSize = NSSize(width: 720, height: 480)
        window.collectionBehavior.insert(.fullScreenPrimary)
        window.isReleasedWhenClosed = false
        window.center()
        let view = VZVirtualMachineView(frame: content)
        view.virtualMachine = vm
        view.capturesSystemKeys = false
        view.automaticallyReconfiguresDisplay = true
        window.contentView = view
        window.initialFirstResponder = view
        window.orderFront(nil)
        vm.delegate = self
        vm.graphicsDevices.first?.displays.first?.addObserver(self)
        Task { @MainActor in
            do {
                try await vm.start()
                window.title = "Hobkin QA — Test Mac"
                let display = vm.graphicsDevices.first?.displays.first?.sizeInPixels ?? .zero
                Self.note("running=\(vm.state == .running) display=\(Int(display.width))x\(Int(display.height)) media=read-only")
            } catch { fail(error) }
        }
    }

    nonisolated private static func note(_ text: String) {
        FileHandle.standardOutput.write(Data((text + "\n").utf8))
    }

    nonisolated func displayDidEndReconfiguration(_ display: VZGraphicsDisplay) {
        Self.note("Guest display reconfigured")
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        NSApp.terminate(nil)
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let vm, vm.state != .stopped, vm.state != .error else { return .terminateNow }
        let alert = NSAlert()
        alert.messageText = "Shut down the test Mac?"
        alert.informativeText = "This asks the guest to shut down normally. Your main Mac stays on."
        alert.addButton(withTitle: "Keep Running")
        if vm.canRequestStop { alert.addButton(withTitle: "Shut Down Test Mac") }
        if alert.runModal() == .alertSecondButtonReturn {
            do { try vm.requestStop() } catch { NSApp.presentError(error) }
        }
        return .terminateCancel
    }

    nonisolated func guestDidStop(_ virtualMachine: VZVirtualMachine) {
        Task { @MainActor in NSApp.terminate(nil) }
    }
    nonisolated func virtualMachine(_ virtualMachine: VZVirtualMachine, didStopWithError error: Error) {
        Task { @MainActor in self.fail(error) }
    }
    private func fail(_ error: Error) {
        Self.note("Start or runtime error: \(error.localizedDescription)")
        let alert = NSAlert(error: error)
        alert.runModal()
        NSApp.terminate(nil)
    }
}
