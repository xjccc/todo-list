// Observe only the installed bundle. The update path must never launch it.
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>

static void fail(NSString *reason) {
    fprintf(stderr, "macOS verification failed: %s\n", reason.UTF8String);
    exit(1);
}

static void waitForEvents(void) {
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.35]];
}

static NSRunningApplication *running(NSString *path) {
    for (NSRunningApplication *app in [NSRunningApplication
            runningApplicationsWithBundleIdentifier:@"wang.xjccc.todolist"]) {
        if (!app.terminated && [app.bundleURL.path.stringByResolvingSymlinksInPath isEqual:path])
            return app;
    }
    return nil;
}

static BOOL hasWindow(pid_t pid) {
    NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    for (NSDictionary *window in windows) {
        if ([window[(__bridge NSString *)kCGWindowOwnerPID] intValue] != pid) continue;
        NSDictionary *bounds = window[(__bridge NSString *)kCGWindowBounds];
        // A tray icon or the transparent reminder surface is not the main window.
        if ([bounds[@"Width"] intValue] >= 300 && [bounds[@"Height"] intValue] >= 300)
            return YES;
    }
    return NO;
}

static BOOL exited(pid_t pid) {
    return pid == 0 || (kill(pid, 0) < 0 && errno == ESRCH);
}

static id attribute(AXUIElementRef element, CFStringRef key) {
    CFTypeRef value = NULL;
    AXUIElementCopyAttributeValue(element, key, &value);
    return CFBridgingRelease(value);
}

static BOOL findControl(AXUIElementRef element, NSString *name, BOOL press, int depth) {
    if (depth > 32) return NO;
    NSString *role = attribute(element, kAXRoleAttribute);
    // Skip the task list, which may contain thousands of synthetic tasks.
    if ([role isEqual:@"AXList"] || [role isEqual:@"AXMenuBar"]) return NO;
    BOOL button = [role isEqual:@"AXButton"] || [role isEqual:@"AXPopUpButton"]
                  || [role isEqual:@"AXCheckBox"];
    if ((button || [role isEqual:@"AXStaticText"] || [role isEqual:@"AXHeading"]) &&
        (!press || button) &&
        ([attribute(element, kAXTitleAttribute) isEqual:name] ||
         [attribute(element, kAXDescriptionAttribute) isEqual:name] ||
         [attribute(element, kAXValueAttribute) isEqual:name])) {
        if (!press) return YES;
        if (![attribute(element, kAXEnabledAttribute) boolValue]) return NO;
        AXError result = AXUIElementPerformAction(element, kAXPressAction);
        if (result != kAXErrorSuccess)
            fail([NSString stringWithFormat:@"AXPress %@ returned %d", name, result]);
        return YES;
    }
    for (id child in attribute(element, kAXChildrenAttribute)) {
        if (findControl((__bridge AXUIElementRef)child, name, press, depth + 1)) return YES;
    }
    return NO;
}

static void control(pid_t pid, NSString *name, BOOL press, int timeout) {
    fprintf(stderr, "macOS UI %s %s\n", press ? "press" : "expect", name.UTF8String);
    id root = CFBridgingRelease(AXUIElementCreateApplication(pid));
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:timeout];
    while (end.timeIntervalSinceNow > 0 && !exited(pid)) {
        @autoreleasepool {
            for (id window in attribute((__bridge AXUIElementRef)root, kAXWindowsAttribute)) {
                if (findControl((__bridge AXUIElementRef)window, name, press, 0)) return;
            }
            waitForEvents();
        }
    }
    fail([@"UI unavailable or control not ready: " stringByAppendingString:name]);
}

static pid_t waitForWindow(NSString *path, pid_t previous, BOOL requireUI) {
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:90];
    while (end.timeIntervalSinceNow > 0) {
        @autoreleasepool {
            NSRunningApplication *app = running(path);
            pid_t pid = app.processIdentifier;
            if (pid > 0 && pid != previous && exited(previous) && app.finishedLaunching && hasWindow(pid)) {
                if (requireUI) control(pid, @"更多设置", NO, 30);
                return pid;
            }
            waitForEvents();
        }
    }
    fail(previous ? @"Expected old process exit and automatic restart" : @"No visible app window");
    return 0;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 5) fail(@"Unexpected driver arguments");
        NSString *action = @(argv[1]), *path = @(argv[2]);
        pid_t pid = atoi(argv[3]);
        if ([action isEqual:@"ready"]) {
            pid = waitForWindow(path, 0, NO);
        } else {
            NSRunningApplication *app = running(path);
            if (pid <= 0 || app.processIdentifier != pid) fail(@"The expected app is not running");
            if ([action isEqual:@"quit"]) {
                if (![app terminate]) fail(@"App rejected quit");
                NSDate *end = [NSDate dateWithTimeIntervalSinceNow:20];
                while (!exited(pid) && end.timeIntervalSinceNow > 0) waitForEvents();
                if (!exited(pid)) fail(@"App did not quit");
                pid = 0;
            } else if ([action isEqual:@"update"]) {
                if (!AXIsProcessTrusted()) fail(@"Accessibility unavailable, update not verified");
                for (NSString *button in @[@"更多设置", @"应用设置", @"关于", @"检查更新"])
                    control(pid, button, YES, 15);
                control(pid, [@"发现新版本 " stringByAppendingString:@(argv[4])], NO, 35);
                control(pid, @"确认下载", YES, 15);
                control(pid, @"确认备份、安装并重启", YES, 310);
                pid = waitForWindow(path, pid, YES);
            } else {
                fail(@"Unknown action");
            }
        }
        printf("%d\n", pid);
    }
}
