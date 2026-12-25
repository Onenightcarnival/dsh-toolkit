/**
 * Screen capture helper for macOS: the system picker, then JPEG frames of the picked window or display on stdout.
 *
 * Each record is a little-endian 32-bit byte count followed by one JPEG. End of input on stdin ends the capture.
 * The exit code tells how it ended, see `Ending`. `--frame-rate <n>` captures at most n frames a second.
 * `--self-test` writes one synthetic frame. `--control` operates the computer, see control.m.
 */
#import <AppKit/AppKit.h>
#import <CoreImage/CoreImage.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <unistd.h>

typedef NS_ENUM(int, Ending) { EndingStopped, EndingCancelled, EndingDenied, EndingUnavailable, EndingFailed };

/** Shortest time between two frames; set from the arguments before the capture starts. */
static NSTimeInterval gFrameInterval = 0.5;
/** An unchanged picture is written again after this time. */
static const NSTimeInterval kRefreshInterval = 5;
static const NSUInteger kMaxFrameBytes = 1024 * 1024;

/** Computer control; never returns. */
void runControl(void);

/** Time a capture has to stop before the process ends. */
static const int64_t kStopping = 300 * NSEC_PER_MSEC;

/** End the process at once; for the time before the picker shows. */
static __attribute__((noreturn)) void finish(Ending ending) { _exit(ending); }

/**
 * Stop the capture and end the process. The first call decides the exit code.
 * A picker still on screen stays there until the user picks or presses Esc: the system offers no way to put it away.
 */
static void conclude(Ending ending);

/** The size of a picture within 1280 by 720 pixels, whichever way it is turned. */
static void frameSize(double width, double height, size_t *outWidth, size_t *outHeight) {
    double scale = MIN(1, MIN(1280 / MAX(width, height), 720 / MIN(width, height)));
    *outWidth = MAX(2, lround(width * scale));
    *outHeight = MAX(2, lround(height * scale));
}

static NSData *encode(CGImageRef image) {
    for (double quality = 0.75; quality > 0.2; quality -= 0.25) {
        NSMutableData *data = [NSMutableData data];
        CGImageDestinationRef target = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data, CFSTR("public.jpeg"), 1, NULL);
        if (!target) return nil;
        CGImageDestinationAddImage(target, image, (__bridge CFDictionaryRef)@{ (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(quality) });
        BOOL written = CGImageDestinationFinalize(target);
        CFRelease(target);
        if (!written) return nil;
        if (data.length <= kMaxFrameBytes) return data;
    }
    return nil;
}

static void writeAll(const void *bytes, size_t length) {
    const char *next = bytes;
    while (length > 0) {
        ssize_t count = write(STDOUT_FILENO, next, length);
        if (count < 0 && errno == EINTR) continue;
        // The host closed the pipe.
        if (count <= 0) { conclude(EndingStopped); return; }
        next += count;
        length -= (size_t)count;
    }
}

static void emit(NSData *jpeg) {
    uint32_t size = CFSwapInt32HostToLittle((uint32_t)jpeg.length);
    writeAll(&size, sizeof size);
    writeAll(jpeg.bytes, jpeg.length);
}

API_AVAILABLE(macos(14.0))
static Ending endingOf(NSError *error) {
    if (![error.domain isEqualToString:SCStreamErrorDomain]) return EndingFailed;
    switch (error.code) {
        case SCStreamErrorUserDeclined:
        case SCStreamErrorMissingEntitlements: return EndingDenied;
        // The user ended the sharing, or the picked window or display is gone.
        case SCStreamErrorUserStopped:
        case SCStreamErrorNoCaptureSource:
        case SCStreamErrorNoWindowList:
        case SCStreamErrorNoDisplayList: return EndingStopped;
        default: return EndingFailed;
    }
}

API_AVAILABLE(macos(14.0))
@interface Capture : NSObject <SCContentSharingPickerObserver, SCStreamDelegate, SCStreamOutput>
- (void)pick;
- (void)stop;
@end

@implementation Capture {
    dispatch_queue_t _queue;
    CIContext *_context;
    SCStream *_stream;
    NSData *_last;
    NSTimeInterval _sentAt;
}

- (instancetype)init {
    if ((self = [super init])) {
        _queue = dispatch_queue_create("dsh-screen.frames", DISPATCH_QUEUE_SERIAL);
        _context = [CIContext context];
    }
    return self;
}

- (void)pick {
    SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
    SCContentSharingPickerConfiguration *configuration = [SCContentSharingPickerConfiguration new];
    configuration.allowedPickerModes = SCContentSharingPickerModeSingleWindow | SCContentSharingPickerModeSingleDisplay;
    picker.defaultConfiguration = configuration;
    picker.maximumStreamCount = @1;
    [picker addObserver:self];
    picker.active = YES;
    [picker present];
}

- (void)stop {
    SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
    [picker removeObserver:self];
    picker.active = NO;
    [_stream stopCaptureWithCompletionHandler:nil];
}

- (void)contentSharingPicker:(SCContentSharingPicker *)picker didCancelForStream:(SCStream *)stream {
    // Cancelling a change of the picked source keeps the running capture.
    dispatch_async(dispatch_get_main_queue(), ^{ if (!self->_stream) conclude(EndingCancelled); });
}

- (void)contentSharingPickerStartDidFailWithError:(NSError *)error { conclude(endingOf(error)); }

- (void)contentSharingPicker:(SCContentSharingPicker *)picker didUpdateWithFilter:(SCContentFilter *)filter forStream:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{ [self capture:filter]; });
}

- (void)capture:(SCContentFilter *)filter {
    size_t width, height;
    frameSize(filter.contentRect.size.width * filter.pointPixelScale, filter.contentRect.size.height * filter.pointPixelScale, &width, &height);
    SCStreamConfiguration *configuration = [SCStreamConfiguration new];
    configuration.width = width;
    configuration.height = height;
    configuration.minimumFrameInterval = CMTimeMakeWithSeconds(gFrameInterval, 600);
    configuration.pixelFormat = kCVPixelFormatType_32BGRA;
    configuration.showsCursor = YES;
    configuration.capturesAudio = NO;
    void (^check)(NSError *) = ^(NSError *error) { if (error) conclude(endingOf(error)); };
    if (_stream) {
        [_stream updateConfiguration:configuration completionHandler:check];
        [_stream updateContentFilter:filter completionHandler:check];
        return;
    }
    _stream = [[SCStream alloc] initWithFilter:filter configuration:configuration delegate:self];
    NSError *error;
    if (![_stream addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:_queue error:&error]) { conclude(endingOf(error)); return; }
    [_stream startCaptureWithCompletionHandler:check];
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error { conclude(endingOf(error)); }

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
    CVImageBufferRef buffer = CMSampleBufferGetImageBuffer(sample);
    NSDictionary *info = ((__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, NO)).firstObject;
    if (type != SCStreamOutputTypeScreen || !buffer || [info[SCStreamFrameInfoStatus] integerValue] != SCFrameStatusComplete) return;
    @autoreleasepool {
        CIImage *picture = [CIImage imageWithCVPixelBuffer:buffer];
        CGRect extent = picture.extent, content;
        double scale = [info[SCStreamFrameInfoScaleFactor] doubleValue];
        // A window resized after it was picked fills only a part of the frame.
        if (scale > 0 && info[SCStreamFrameInfoContentRect] && CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)info[SCStreamFrameInfoContentRect], &content)) {
            content = CGRectMake(content.origin.x * scale, extent.size.height - CGRectGetMaxY(content) * scale, content.size.width * scale, content.size.height * scale);
            content = CGRectIntersection(CGRectIntegral(content), extent);
            if (content.size.width >= 2 && content.size.height >= 2) extent = content;
        }
        CGImageRef image = [_context createCGImage:picture fromRect:extent];
        NSData *jpeg = image ? encode(image) : nil;
        CGImageRelease(image);
        if (!jpeg) { conclude(EndingFailed); return; }
        NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
        if ([jpeg isEqualToData:_last] && now - _sentAt < kRefreshInterval) return;
        emit(jpeg);
        _last = jpeg;
        _sentAt = now;
    }
}

@end

/** The running capture; set before the picker shows. */
static id gCapture;

static void conclude(Ending ending) {
    dispatch_async(dispatch_get_main_queue(), ^{
        static BOOL concluded;
        if (concluded) return;
        concluded = YES;
        if (@available(macOS 14.0, *)) [(Capture *)gCapture stop];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kStopping), dispatch_get_main_queue(), ^{ finish(ending); });
    });
}

static void selfTest(void) {
    size_t width, height;
    frameSize(1920, 1080, &width, &height);
    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
    CGContextRef context = CGBitmapContextCreate(NULL, width, height, 8, 0, space, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    if (!context) finish(EndingFailed);
    CGContextSetRGBFillColor(context, 1, 0, 0, 1);
    CGContextFillRect(context, CGRectMake(0, 0, width, height));
    NSData *jpeg = encode(CGBitmapContextCreateImage(context));
    if (!jpeg) finish(EndingFailed);
    emit(jpeg);
    finish(EndingStopped);
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        signal(SIGPIPE, SIG_IGN);
        if (argc > 1 && strcmp(argv[1], "--self-test") == 0) selfTest();
        if (argc > 1 && strcmp(argv[1], "--control") == 0) runControl();
        if (argc > 2 && strcmp(argv[1], "--frame-rate") == 0 && atoi(argv[2]) > 0) gFrameInterval = 1.0 / atoi(argv[2]);
        if (@available(macOS 14.0, *)) {
            [NSThread detachNewThreadWithBlock:^{
                char byte;
                ssize_t count;
                while ((count = read(STDIN_FILENO, &byte, 1)) > 0 || (count < 0 && errno == EINTR)) {}
                conclude(EndingStopped);
            }];
            // The host sends the signal right after it closes stdin.
            signal(SIGTERM, SIG_IGN);
            dispatch_source_t terminate = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
            dispatch_source_set_event_handler(terminate, ^{ conclude(EndingStopped); });
            dispatch_resume(terminate);
            Capture *capture = gCapture = [Capture new];
            NSApplication *app = NSApplication.sharedApplication;
            app.activationPolicy = NSApplicationActivationPolicyAccessory;
            dispatch_async(dispatch_get_main_queue(), ^{
                [app activateIgnoringOtherApps:YES];
                [capture pick];
            });
            [app run];
        }
        finish(EndingUnavailable);
    }
}
