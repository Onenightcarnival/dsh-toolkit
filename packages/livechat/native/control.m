/**
 * Computer control for macOS, the `--control` mode of the screen helper: pictures of one display, mouse and keyboard input.
 *
 * Every line on stdin is a JSON command `{ op, … }`; every command is answered by one JSON line, `{ ok: true, … }` or
 * `{ ok: false, error }`. A line `{ event: "escape" }` tells that the user pressed Esc. Positions are pixels of the
 * latest picture. End of input ends the process.
 */
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <unistd.h>

/** Longest edge of a picture in pixels. */
static const double kMaxEdge = 1600;
/** Interval at which the Esc key is read. */
static const useconds_t kEscapePoll = 30000;
/** UTF-16 units one keyboard event carries. */
static const NSUInteger kTextChunk = 16;

static CGDirectDisplayID gDisplay;
static CGEventSourceRef gSource;
/** Points of the display per pixel of the picture. */
static double gScale = 1;

static void answer(NSDictionary *line) {
    static NSObject *lock;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ lock = [NSObject new]; });
    NSMutableData *data = [[NSJSONSerialization dataWithJSONObject:line options:0 error:nil] mutableCopy];
    [data appendBytes:"\n" length:1];
    @synchronized (lock) {
        const char *next = data.bytes;
        size_t left = data.length;
        while (left > 0) {
            ssize_t count = write(STDOUT_FILENO, next, left);
            if (count < 0 && errno == EINTR) continue;
            if (count <= 0) _exit(0);
            next += count;
            left -= (size_t)count;
        }
    }
}

static NSDictionary *failed(NSString *reason) { return @{ @"ok": @NO, @"error": reason }; }

/** The display point under a pixel of the picture. */
static CGPoint pointOf(NSDictionary *command, NSString *x, NSString *y) {
    CGRect bounds = CGDisplayBounds(gDisplay);
    double left = MIN(MAX([command[x] doubleValue] * gScale, 0), bounds.size.width - 1);
    double top = MIN(MAX([command[y] doubleValue] * gScale, 0), bounds.size.height - 1);
    return CGPointMake(bounds.origin.x + left, bounds.origin.y + top);
}

/** Post an event to the session: the state of the hardware stays the user's own. */
static void post(CGEventRef event, CGEventFlags flags) {
    if (!event) return;
    CGEventSetFlags(event, flags);
    CGEventPost(kCGSessionEventTap, event);
    CFRelease(event);
}

static void mouse(CGEventType type, CGPoint point, CGMouseButton button, int64_t clicks, CGEventFlags flags) {
    CGEventRef event = CGEventCreateMouseEvent(gSource, type, point, button);
    if (event && clicks > 0) CGEventSetIntegerValueField(event, kCGMouseEventClickState, clicks);
    post(event, flags);
}

static void key(CGKeyCode code, CGEventFlags flags) {
    post(CGEventCreateKeyboardEvent(gSource, code, true), flags);
    usleep(8000);
    post(CGEventCreateKeyboardEvent(gSource, code, false), flags);
    usleep(8000);
}

/** The picture of the display. The filter is kept: it follows the display's content. */
API_AVAILABLE(macos(14.0))
static NSDictionary *screenshot(void) {
    static SCContentFilter *filter;
    __block NSDictionary *result = failed(@"the screen could not be captured in time");
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    if (!filter) {
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES completionHandler:^(SCShareableContent *content, NSError *error) {
            for (SCDisplay *display in content.displays) {
                if (display.displayID == gDisplay) filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
            }
            if (error) result = failed(error.localizedDescription);
            dispatch_semaphore_signal(done);
        }];
        dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC));
        if (!filter) return result;
    }
    CGSize size = CGDisplayBounds(gDisplay).size;
    gScale = MAX(1, MAX(size.width, size.height) / kMaxEdge);
    SCStreamConfiguration *configuration = [SCStreamConfiguration new];
    configuration.width = (size_t)lround(size.width / gScale);
    configuration.height = (size_t)lround(size.height / gScale);
    configuration.showsCursor = YES;
    [SCScreenshotManager captureImageWithFilter:filter configuration:configuration completionHandler:^(CGImageRef image, NSError *error) {
        if (image) {
            NSMutableData *jpeg = [NSMutableData data];
            CGImageDestinationRef target = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)jpeg, CFSTR("public.jpeg"), 1, NULL);
            CGImageDestinationAddImage(target, image, (__bridge CFDictionaryRef)@{ (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @0.8 });
            if (CGImageDestinationFinalize(target)) {
                result = @{ @"ok": @YES, @"jpeg": [jpeg base64EncodedStringWithOptions:0], @"width": @(CGImageGetWidth(image)), @"height": @(CGImageGetHeight(image)) };
            }
            CFRelease(target);
        } else if (error) {
            result = failed(error.localizedDescription);
        }
        dispatch_semaphore_signal(done);
    }];
    dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC));
    return result;
}

static NSString *attribute(AXUIElementRef element, CFStringRef name) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(element, name, &value) != kAXErrorSuccess || !value) return @"";
    NSString *text = CFGetTypeID(value) == CFStringGetTypeID() ? [(__bridge NSString *)value copy] : @"";
    CFRelease(value);
    return text;
}

/** Roles and names of a control and of the two elements around it. The control comes first, also without a name. */
static NSDictionary *inspect(NSDictionary *command) {
    AXUIElementRef system = AXUIElementCreateSystemWide(), element = NULL;
    AXUIElementSetMessagingTimeout(system, 0.3);
    if (command[@"x"]) {
        CGPoint point = pointOf(command, @"x", @"y");
        AXUIElementCopyElementAtPosition(system, (float)point.x, (float)point.y, &element);
    } else {
        AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute, (CFTypeRef *)&element);
    }
    CFRelease(system);
    NSMutableArray *controls = [NSMutableArray array];
    for (int level = 0; element && level < 3; level++) {
        NSString *role = attribute(element, kAXRoleAttribute);
        NSString *value = [role isEqualToString:@"AXStaticText"] ? attribute(element, kAXValueAttribute) : @"";
        NSUInteger known = controls.count;
        for (NSString *name in @[attribute(element, kAXTitleAttribute), attribute(element, kAXDescriptionAttribute), value]) {
            if (name.length > 0) [controls addObject:@{ @"role": role, @"name": name }];
        }
        if (level == 0 && controls.count == known) [controls addObject:@{ @"role": role, @"name": @"" }];
        CFTypeRef parent = NULL;
        AXUIElementCopyAttributeValue(element, kAXParentAttribute, &parent);
        CFRelease(element);
        element = (AXUIElementRef)parent;
    }
    if (element) CFRelease(element);
    return @{ @"ok": @YES, @"controls": controls };
}

/** Type text as it is, whatever input method the user has on: a plain keyboard layout is selected meanwhile. */
static void type(NSString *text) {
    __block TISInputSourceRef previous = NULL;
    dispatch_sync(dispatch_get_main_queue(), ^{
        previous = TISCopyCurrentKeyboardInputSource();
        TISInputSourceRef plain = TISCopyCurrentASCIICapableKeyboardLayoutInputSource();
        if (plain) {
            TISSelectInputSource(plain);
            CFRelease(plain);
        }
    });
    usleep(30000);
    for (NSUInteger index = 0; index < text.length;) {
        unichar first = [text characterAtIndex:index];
        if (first == '\n' || first == '\t') {
            // Shift+Return breaks the line also where Return alone sends.
            key(first == '\n' ? kVK_Return : kVK_Tab, first == '\n' ? kCGEventFlagMaskShift : 0);
            index++;
            continue;
        }
        NSUInteger end = index;
        while (end < text.length && end - index < kTextChunk) {
            unichar next = [text characterAtIndex:end];
            if (next == '\n' || next == '\t') break;
            end = NSMaxRange([text rangeOfComposedCharacterSequenceAtIndex:end]);
        }
        NSUInteger length = end - index;
        unichar *units = malloc(length * sizeof(unichar));
        [text getCharacters:units range:NSMakeRange(index, length)];
        for (int down = 1; down >= 0; down--) {
            CGEventRef event = CGEventCreateKeyboardEvent(gSource, 0, down == 1);
            if (event) CGEventKeyboardSetUnicodeString(event, length, units);
            post(event, 0);
        }
        free(units);
        index = end;
        usleep(12000);
    }
    usleep(60000);
    dispatch_sync(dispatch_get_main_queue(), ^{
        if (previous) {
            TISSelectInputSource(previous);
            CFRelease(previous);
        }
    });
}

static void drag(NSArray *path, CGEventFlags flags) {
    CGPoint point = CGPointZero;
    for (NSUInteger index = 0; index < path.count; index++) {
        CGPoint next = pointOf(path[index], @"x", @"y");
        if (index == 0) {
            mouse(kCGEventMouseMoved, next, kCGMouseButtonLeft, 0, flags);
            usleep(30000);
            mouse(kCGEventLeftMouseDown, next, kCGMouseButtonLeft, 1, flags);
        } else {
            for (int step = 1; step <= 10; step++) {
                CGPoint between = CGPointMake(point.x + (next.x - point.x) * step / 10, point.y + (next.y - point.y) * step / 10);
                mouse(kCGEventLeftMouseDragged, between, kCGMouseButtonLeft, 1, flags);
                usleep(8000);
            }
        }
        point = next;
    }
    usleep(40000);
    mouse(kCGEventLeftMouseUp, point, kCGMouseButtonLeft, 1, flags);
}

static NSDictionary *run(NSDictionary *command) {
    NSString *op = command[@"op"];
    CGEventFlags flags = [command[@"flags"] unsignedLongLongValue];
    if ([op isEqualToString:@"check"]) {
        if ([command[@"prompt"] boolValue]) {
            CGRequestScreenCaptureAccess();
            AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{ (__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES });
        }
        return @{ @"ok": @YES, @"screen": @(CGPreflightScreenCaptureAccess()), @"input": @(AXIsProcessTrusted()) };
    }
    if ([op isEqualToString:@"screenshot"]) {
        if (@available(macOS 14.0, *)) return screenshot();
        return failed(@"macOS 14 or later is required");
    }
    if ([op isEqualToString:@"idle"]) return @{ @"ok": @YES, @"seconds": @(CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState, kCGAnyInputEventType)) };
    if ([op isEqualToString:@"inspect"]) return inspect(command);
    if (!AXIsProcessTrusted()) return failed(@"the Accessibility permission is missing");
    if ([op isEqualToString:@"move"]) {
        mouse(kCGEventMouseMoved, pointOf(command, @"x", @"y"), kCGMouseButtonLeft, 0, flags);
    } else if ([op isEqualToString:@"click"]) {
        CGPoint point = pointOf(command, @"x", @"y");
        BOOL right = [command[@"button"] isEqual:@"right"], middle = [command[@"button"] isEqual:@"middle"];
        CGMouseButton button = right ? kCGMouseButtonRight : middle ? kCGMouseButtonCenter : kCGMouseButtonLeft;
        mouse(kCGEventMouseMoved, point, kCGMouseButtonLeft, 0, flags);
        usleep(30000);
        for (int64_t click = 1; click <= MAX(1, [command[@"count"] intValue]); click++) {
            mouse(right ? kCGEventRightMouseDown : middle ? kCGEventOtherMouseDown : kCGEventLeftMouseDown, point, button, click, flags);
            usleep(20000);
            mouse(right ? kCGEventRightMouseUp : middle ? kCGEventOtherMouseUp : kCGEventLeftMouseUp, point, button, click, flags);
            usleep(40000);
        }
    } else if ([op isEqualToString:@"drag"]) {
        drag(command[@"path"], flags);
    } else if ([op isEqualToString:@"scroll"]) {
        mouse(kCGEventMouseMoved, pointOf(command, @"x", @"y"), kCGMouseButtonLeft, 0, flags);
        usleep(20000);
        // The model scrolls down with positive numbers, the system with negative ones.
        post(CGEventCreateScrollWheelEvent(gSource, kCGScrollEventUnitPixel, 2, -[command[@"dy"] intValue], -[command[@"dx"] intValue]), flags);
    } else if ([op isEqualToString:@"key"]) {
        key([command[@"code"] unsignedShortValue], flags);
    } else if ([op isEqualToString:@"type"]) {
        type(command[@"text"]);
    } else {
        return failed([NSString stringWithFormat:@"unknown command: %@", op]);
    }
    return @{ @"ok": @YES };
}

/** The display with the mouse pointer: the one the user works on. */
static CGDirectDisplayID currentDisplay(void) {
    CGEventRef event = CGEventCreate(NULL);
    CGPoint pointer = event ? CGEventGetLocation(event) : CGPointZero;
    if (event) CFRelease(event);
    CGDirectDisplayID display = CGMainDisplayID();
    uint32_t count = 0;
    CGGetDisplaysWithPoint(pointer, 1, &display, &count);
    return count > 0 ? display : CGMainDisplayID();
}

void runControl(void) {
    signal(SIGPIPE, SIG_IGN);
    gDisplay = currentDisplay();
    gSource = CGEventSourceCreate(kCGEventSourceStatePrivate);
    NSApplication *app = NSApplication.sharedApplication;
    app.activationPolicy = NSApplicationActivationPolicyProhibited;
    [NSThread detachNewThreadWithBlock:^{
        char *line = NULL;
        size_t capacity = 0;
        ssize_t length;
        while ((length = getline(&line, &capacity, stdin)) > 0) {
            @autoreleasepool {
                NSDictionary *command = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:line length:(NSUInteger)length] options:0 error:nil];
                answer([command isKindOfClass:NSDictionary.class] ? run(command) : failed(@"invalid command"));
            }
        }
        _exit(0);
    }];
    [NSThread detachNewThreadWithBlock:^{
        BOOL pressed = NO;
        for (;;) {
            BOOL now = CGEventSourceKeyState(kCGEventSourceStateHIDSystemState, kVK_Escape);
            if (now && !pressed) answer(@{ @"event": @"escape" });
            pressed = now;
            usleep(kEscapePoll);
        }
    }];
    [app run];
}
