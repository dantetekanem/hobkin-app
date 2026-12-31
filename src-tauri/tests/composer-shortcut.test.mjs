import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// A QA-only observer inside the app we build below. Retain the real AppKit filters so we
// can feed them NSEvents without injecting system keyboard input or taking desktop focus.
const probe = String.raw`
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

typedef NSEvent * _Nullable (^KeyFilter)(NSEvent *);
static NSMutableArray<KeyFilter> *filters;
static id (*original_add)(id, SEL, NSEventMask, KeyFilter);
static id add(id cls, SEL sel, NSEventMask mask, KeyFilter filter) {
    if (mask & NSEventMaskKeyDown) [filters addObject:[filter copy]];
    return original_add(cls, sel, mask, filter);
}
static void require(BOOL condition, NSString *failure) {
    if (!condition) { fprintf(stderr, "%s\n", failure.UTF8String); exit(1); }
}
static WKWebView *webview(NSView *view) {
    if ([view isKindOfClass:WKWebView.class]) return (WKWebView *)view;
    for (NSView *child in view.subviews) {
        WKWebView *found = webview(child);
        if (found) return found;
    }
    return nil;
}
static NSEvent *offer(NSWindow *window, unsigned short code, NSEventModifierFlags flags) {
    NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
        modifierFlags:flags timestamp:NSProcessInfo.processInfo.systemUptime
        windowNumber:window.windowNumber context:nil characters:@"\r"
        charactersIgnoringModifiers:@"\r" isARepeat:NO keyCode:code];
    require(event.window == window, @"Synthetic event must name the main AppKit window");
    for (KeyFilter filter in filters) if (!(event = filter(event))) return nil;
    return event;
}

// Supply only the foreground state that an inactive fixture cannot obtain. AppKit's
// installed menu, Tauri's focused-window lookup, and the close/hide handlers are real.
static NSWindow *fixtureWindow;
static BOOL (*original_is_key)(id, SEL);
static BOOL is_key(id window, SEL sel) {
    return window == fixtureWindow || original_is_key(window, sel);
}
static void (*original_order_out)(id, SEL, id);
static void (^didHide)(void);
static void order_out(id window, SEL sel, id sender) {
    original_order_out(window, sel, sender);
    if (window == fixtureWindow && didHide) {
        void (^receipt)(void) = didHide;
        didHide = nil;
        dispatch_async(dispatch_get_main_queue(), receipt);
    }
}
static void chooseClose(NSString *title, void (^next)(void)) {
    NSMenu *menu = [NSApp.mainMenu itemWithTitle:title].submenu;
    NSInteger index = [menu indexOfItemWithTitle:@"Close"];
    require(menu && index >= 0, [title stringByAppendingString:@" > Close is missing"]);
    [fixtureWindow orderBack:nil];
    require(fixtureWindow.isVisible, @"The scratch window must be shown before Close");
    dispatch_block_t deadline = dispatch_block_create(0, ^{
        require(NO, [title stringByAppendingString:@" > Close did not hide the main window in time"]);
    });
    didHide = ^{
        dispatch_block_cancel(deadline);
        require(!fixtureWindow.isVisible && [NSApp.windows containsObject:fixtureWindow],
            [title stringByAppendingString:@" > Close must hide the main window without destroying it"]);
        printf("%s > Close hid the main window\n", title.UTF8String);
        next();
    };
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), deadline);
    [menu performActionForItemAtIndex:index];
}
static void checkCloseMenu(NSWindow *window) {
    fixtureWindow = window;
    Class windowClass = object_getClass(window);
    original_is_key = (void *)method_setImplementation(class_getInstanceMethod(windowClass, @selector(isKeyWindow)), (IMP)is_key);
    original_order_out = (void *)method_setImplementation(class_getInstanceMethod(windowClass, @selector(orderOut:)), (IMP)order_out);
    [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification
        object:window queue:nil usingBlock:^(NSNotification *note) { require(NO, @"The main window was destroyed"); }];
    window.alphaValue = 0;
    [window orderBack:nil];
    require(window.isVisible && window.isKeyWindow, @"The scratch window must be visible and report focus");
    NSEvent *commandW = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
        modifierFlags:NSEventModifierFlagCommand timestamp:NSProcessInfo.processInfo.systemUptime
        windowNumber:window.windowNumber context:nil characters:@"w"
        charactersIgnoringModifiers:@"w" isARepeat:NO keyCode:13];
    require(![NSApp.mainMenu performKeyEquivalent:commandW] && window.isVisible,
        @"Command-W must not activate a native menu item or hide the window");
    puts("Command-W left the main window open");
    chooseClose(@"File", ^{ chooseClose(@"Window", ^{ exit(0); }); });
}

@interface ShortcutProbe : NSObject
@property WKWebView *view;
@end
@implementation ShortcutProbe
- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    if (![self.view.title isEqualToString:@"Shortcut fixture"]) return;
    WKWebView *view = self.view;
    [view removeObserver:self forKeyPath:@"title"];
    NSWindow *window = view.window;
    require([window makeFirstResponder:view], @"Cannot focus the main WKWebView");
    [view evaluateJavaScript:@"document.querySelector('textarea').focus(); document.activeElement.tagName"
        completionHandler:^(id focused, NSError *error) {
        require(!error && [focused isEqual:@"TEXTAREA"], @"Cannot focus the fixture textarea");
        require(offer(window, 36, NSEventModifierFlagShift | NSEventModifierFlagControl) != nil,
            @"Shift-Control-Return must be left for AppKit");
        require(offer(window, 36, NSEventModifierFlagControl) == nil, @"Control-Return was not consumed");
        require(offer(window, 36, NSEventModifierFlagControl | NSEventModifierFlagCommand) == nil,
            @"Control-Command-Return was not consumed");
        [view callAsyncJavaScript:@"return await window.shortcutReceipt" arguments:@{} inFrame:nil
            inContentWorld:WKContentWorld.pageWorld completionHandler:^(id value, NSError *err) {
            require(!err && [value isEqual:@"control;control-command;"],
                [NSString stringWithFormat:@"Unexpected WKWebView receipt: %@ (%@)", value, err]);
            puts("WKWebView received both shortcuts once");
            checkCloseMenu(window);
        }];
    }];
}
@end

__attribute__((constructor)) static void install(void) {
    unsetenv("DYLD_INSERT_LIBRARIES");
    filters = [NSMutableArray new];
    Method method = class_getClassMethod(NSEvent.class, @selector(addLocalMonitorForEventsMatchingMask:handler:));
    original_add = (void *)method_setImplementation(method, (IMP)add);
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidFinishLaunchingNotification
        object:nil queue:nil usingBlock:^(NSNotification *note) {
        dispatch_async(dispatch_get_main_queue(), ^{
            static ShortcutProbe *probe;
            probe = [ShortcutProbe new];
            for (NSWindow *window in NSApp.windows) if ((probe.view = webview(window.contentView))) break;
            require(probe.view != nil, @"The scratch app did not create the main WKWebView");
            [probe.view addObserver:probe forKeyPath:@"title" options:NSKeyValueObservingOptionInitial context:NULL];
        });
    }];
}
`

// Run explicitly with Bun on macOS with Xcode and the locked Cargo dependencies already cached.
test('native composer shortcuts and explicit Close menu commands', { timeout: 540_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-shortcut-'))
  const repo = new URL('../../', import.meta.url)
  const cargo = join(root, 'src-tauri')
  const app = join(root, 'ShortcutQA.app/Contents')
  const home = join(root, 'home')
  const ui = join(root, 'dist/ui')
  const target = join(root, 'target')
  const run = (command, args, env, timeout = 30_000) => {
    try { return execFileSync(command, args, { cwd: root, env, timeout, encoding: 'utf8' }) }
    catch (error) { throw new Error(`${command} failed: ${error.stderr || error.message}`, { cause: error }) }
  }
  try {
    for (const path of [cargo, `${app}/MacOS`, home, ui]) mkdirSync(path, { recursive: true })
    for (const path of ['Cargo.toml', 'Cargo.lock', 'Info.plist', 'build.rs', 'tauri.conf.json', 'icons', 'src', 'capabilities']) {
      cpSync(new URL(`src-tauri/${path}`, repo), join(cargo, path), { recursive: true })
    }
    copyFileSync(new URL('package.json', repo), join(root, 'package.json'))
    writeFileSync(join(ui, 'index.html'), '<!doctype html><meta charset="utf-8"><textarea></textarea><script src="probe.js"></script>')
    writeFileSync(join(ui, 'probe.js'), `const box = document.querySelector('textarea')
      window.shortcutReceipt = new Promise(resolve => {
        const keys = []
        box.addEventListener('keydown', e => {
          if (e.key === 'Enter') {
            keys.push([e.ctrlKey, e.metaKey, e.shiftKey])
            e.preventDefault()
            if (e.metaKey) queueMicrotask(() => resolve(keys.map(([ctrl, meta, shift]) =>
              !ctrl || shift ? 'unexpected;' : meta ? 'control-command;' : 'control;').join('')))
          }
        })
      })
      document.title = 'Shortcut fixture'`)
    writeFileSync(join(root, 'Probe.m'), probe)
    writeFileSync(join(app, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
      <plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.hobkin.client.shortcut-qa</string>
      <key>CFBundleExecutable</key><string>ShortcutQA</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`)
    const { PATH, HOME, CARGO_HOME, RUSTUP_HOME, DEVELOPER_DIR, SDKROOT } = process.env
    const env = { PATH, HOME, CARGO_HOME, RUSTUP_HOME, DEVELOPER_DIR, SDKROOT, TMPDIR: root, CARGO_TARGET_DIR: target }
    const config = { identifier: 'dev.hobkin.client.shortcut-qa', build: { devUrl: null },
      app: { windows: [{ label: 'main', visible: false, focus: false }] } }
    run('cargo', ['build', '--quiet', '--locked', '--offline', '--manifest-path', 'src-tauri/Cargo.toml',
      '--bin', 'hobkin', '--features', 'tauri/custom-protocol'], { ...env, TAURI_CONFIG: JSON.stringify(config) }, 480_000)
    run('/usr/bin/xcrun', ['clang', '-fobjc-arc', '-dynamiclib', '-framework', 'AppKit', '-framework', 'WebKit', 'Probe.m', '-o', 'Probe.dylib'], env)
    const binary = join(app, 'MacOS/ShortcutQA')
    copyFileSync(join(target, 'debug/hobkin'), binary)
    run('/usr/bin/codesign', ['--force', '--sign', '-', join(root, 'ShortcutQA.app')], env)
    const receipt = run(binary, [], { PATH: '/usr/bin:/bin', HOME: home, CFFIXED_USER_HOME: home,
      HOBKIN_CLIENT_HOME: home, TMPDIR: root, DYLD_INSERT_LIBRARIES: join(root, 'Probe.dylib') })
    assert.match(receipt, /^WKWebView received both shortcuts once$/m)
    assert.match(receipt, /^Command-W left the main window open$/m)
    assert.match(receipt, /^File > Close hid the main window$/m)
    assert.match(receipt, /^Window > Close hid the main window$/m)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
