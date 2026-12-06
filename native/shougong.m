#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

@interface ShougongApp : NSObject <NSApplicationDelegate>
@property (strong) NSStatusItem *statusItem;
- (void)save;
- (void)restore;
@end

static OSStatus handleHotkey(EventHandlerCallRef next, EventRef event, void *context) {
    EventHotKeyID identifier;
    OSStatus status = GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID,
                                        NULL, sizeof(identifier), NULL, &identifier);
    if (status != noErr) return status;
    ShougongApp *app = (__bridge ShougongApp *)context;
    if (identifier.id == 1) [app save];
    if (identifier.id == 2) [app restore];
    return noErr;
}

@implementation ShougongApp {
    EventHotKeyRef _saveKey;
    EventHotKeyRef _restoreKey;
    EventHandlerRef _keyHandler;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    self.statusItem = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    self.statusItem.button.image = [NSImage imageWithSystemSymbolName:@"bookmark" accessibilityDescription:@"收工键"];
    self.statusItem.button.toolTip = @"收工键";

    EventTypeSpec eventSpec = { kEventClassKeyboard, kEventHotKeyPressed };
    OSStatus installed = InstallEventHandler(GetApplicationEventTarget(), handleHotkey, 1, &eventSpec,
                                              (__bridge void *)self, &_keyHandler);
    if (installed == noErr) {
        UInt32 keys = cmdKey | optionKey | shiftKey;
        RegisterEventHotKey(kVK_ANSI_S, keys, (EventHotKeyID){ 0x53484747, 1 }, GetApplicationEventTarget(), 0, &_saveKey);
        RegisterEventHotKey(kVK_ANSI_R, keys, (EventHotKeyID){ 0x53484747, 2 }, GetApplicationEventTarget(), 0, &_restoreKey);
    }

    NSMenu *menu = [[NSMenu alloc] init];
    [self addItem:_saveKey ? @"快捷存档（⌥⇧⌘S）" : @"快捷存档" to:menu action:@selector(save)];
    [self addItem:_restoreKey ? @"恢复最近存档（⌥⇧⌘R）" : @"恢复最近存档" to:menu action:@selector(restore)];
    [self addItem:@"打开存档列表" to:menu action:@selector(showArchives)];
    [menu addItem:NSMenuItem.separatorItem];
    [self addItem:@"退出收工键" to:menu action:@selector(quit)];
    self.statusItem.menu = menu;
}

- (void)addItem:(NSString *)title to:(NSMenu *)menu action:(SEL)action {
    NSMenuItem *item = [menu addItemWithTitle:title action:action keyEquivalent:@""];
    item.target = self;
}

- (void)openAction:(NSString *)action {
    NSURLComponents *url = [[NSURLComponents alloc] init];
    url.scheme = @"obsidian";
    url.host = @"shougong";
    NSString *vault = [NSUserDefaults.standardUserDefaults stringForKey:@"VaultName"];
    NSMutableArray<NSURLQueryItem *> *items = [NSMutableArray arrayWithObject:
        [NSURLQueryItem queryItemWithName:@"action" value:action]];
    if (vault.length > 0) {
        [items addObject:[NSURLQueryItem queryItemWithName:@"vault" value:vault]];
    }
    url.queryItems = items;
    [NSWorkspace.sharedWorkspace openURL:url.URL];
}

- (void)save { [self openAction:@"save"]; }
- (void)restore { [self openAction:@"restore"]; }
- (void)showArchives { [self openAction:@"open"]; }
- (void)quit { [NSApp terminate:nil]; }

- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
    [self showArchives];
    return YES;
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    if (_saveKey) UnregisterEventHotKey(_saveKey);
    if (_restoreKey) UnregisterEventHotKey(_restoreKey);
    if (_keyHandler) RemoveEventHandler(_keyHandler);
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        ShougongApp *delegate = [[ShougongApp alloc] init];
        app.delegate = delegate;
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [app run];
    }
}
