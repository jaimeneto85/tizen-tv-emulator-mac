import AppKit
import UniformTypeIdentifiers

final class Launcher: NSObject, NSApplicationDelegate {
    let resources = Bundle.main.resourceURL!
    let home = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("tvemu")
    let portuguese = Locale.preferredLanguages.first?.hasPrefix("pt") == true
    var child: Process?
    var progressWindow: NSWindow?
    var log: URL { home.appendingPathComponent("launcher.log") }

    func label(_ english: String, _ pt: String) -> String { portuguese ? pt : english }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.activate(ignoringOtherApps: true)
        let dialog = NSAlert()
        dialog.messageText = label("Try the TV remote", "Experimente o controle da TV")
        dialog.informativeText = label("Try the demo or open a trusted .wgt or .tpk file. The first launch downloads Chromium.", "Use a demonstração ou abra um arquivo .wgt ou .tpk de confiança. Na primeira vez, o emulador baixa o Chromium.")
        dialog.addButton(withTitle: label("Try demo", "Ver demonstração"))
        dialog.addButton(withTitle: label("Open file…", "Abrir arquivo…"))
        dialog.addButton(withTitle: label("Quit", "Sair"))
        let file: URL
        switch dialog.runModal() {
        case .alertFirstButtonReturn:
            file = resources.appendingPathComponent("demo.wgt")
        case .alertSecondButtonReturn:
            let panel = NSOpenPanel()
            panel.allowedContentTypes = ["wgt", "tpk"].compactMap { UTType(filenameExtension: $0) }
            guard panel.runModal() == .OK, let selected = panel.url else { NSApp.terminate(nil); return }
            file = selected
        default: NSApp.terminate(nil); return
        }
        do {
            try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
            try Data().write(to: log)
        } catch { fail(error.localizedDescription); return }
        let launch = { self.run(["run", file.path, "--profile", "tizen-10.0", "--no-sdb"]) { NSApp.terminate(nil) } }
        if FileManager.default.isExecutableFile(atPath: home.appendingPathComponent("engines/130/chrome-mac/Chromium.app/Contents/MacOS/Chromium").path) {
            launch()
        } else {
            showProgress()
            run(["engine", "install", "130"], completion: launch)
        }
    }

    func showProgress() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 380, height: 102), styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "tvemu"
        let status = NSTextField(labelWithString: label("Downloading and verifying Chromium…", "Baixando e verificando o Chromium…"))
        status.frame = NSRect(x: 20, y: 56, width: 340, height: 22)
        let progress = NSProgressIndicator(frame: NSRect(x: 20, y: 22, width: 340, height: 18))
        progress.isIndeterminate = true
        window.contentView?.addSubview(status)
        window.contentView?.addSubview(progress)
        window.center()
        window.makeKeyAndOrderFront(nil)
        progress.startAnimation(nil)
        progressWindow = window
    }

    func fail(_ message: String) {
        let alert = NSAlert()
        alert.messageText = label("Unable to open the TV", "Não foi possível abrir a TV")
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: label("Show log", "Ver registro"))
        if alert.runModal() == .alertSecondButtonReturn { NSWorkspace.shared.activateFileViewerSelecting([log]) }
        NSApp.terminate(nil)
    }

    func run(_ arguments: [String], completion: @escaping () -> Void) {
        let process = Process()
        let runtime = resources.appendingPathComponent("runtime")
        process.executableURL = runtime.appendingPathComponent("node")
        process.arguments = [resources.appendingPathComponent("packages/host/dist/cli.js").path] + arguments
        var env = ProcessInfo.processInfo.environment
        env["TVEMU_HOME"] = home.path
        env["DOTNET_ROOT"] = runtime.path
        env["TVEMU_NUI_COMMAND"] = runtime.appendingPathComponent("dotnet").path
        env["PATH"] = runtime.path + ":/usr/bin:/bin:/usr/sbin:/sbin"
        process.environment = env
        do {
            let output = try FileHandle(forWritingTo: log)
            output.seekToEndOfFile()
            process.standardOutput = output
            process.standardError = output
            process.terminationHandler = { task in
                DispatchQueue.main.async {
                    self.progressWindow?.orderOut(nil)
                    self.child = nil
                    if task.terminationStatus == 0 { completion() }
                    else {
                        self.fail(arguments.first == "engine"
                            ? self.label("Check your connection and reopen tvemu.", "Verifique a conexão e abra o tvemu de novo.")
                            : self.label("Check your TV package and try again.", "Confira o pacote de TV e tente de novo."))
                    }
                }
            }
            try process.run()
            child = process
        } catch { fail(error.localizedDescription) }
    }

    func applicationWillTerminate(_ notification: Notification) {
        if child?.isRunning == true { child?.terminate() }
    }
}

let app = NSApplication.shared
let launcher = Launcher()
app.setActivationPolicy(.regular)
app.delegate = launcher
app.run()
