#import <AppKit/AppKit.h>
#import <CoreFoundation/CoreFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    uint32_t display_id;
    double display_x;
    double display_y;
    double display_w;
    double display_h;
    double mouse_x;
    double mouse_y;
    double backing_scale;
    char frontmost_app[128];
} HobkinDisplayQuery;

bool hobkin_sc_preflight_access(void) {
    return CGPreflightScreenCaptureAccess();
}

// CoreGraphics cannot distinguish a refusal from a first visit. Remember a request,
// never a grant, for this app only, whether made here in setup or during dictation.
static NSString *const screenAsked = @"HobkinScreenAccessRequested";

bool hobkin_sc_asked(void) {
    return [NSUserDefaults.standardUserDefaults boolForKey:screenAsked];
}

bool hobkin_sc_request_access(void) {
    if (hobkin_sc_preflight_access()) return true;
    if (hobkin_sc_asked()) return false;
    [NSUserDefaults.standardUserDefaults setBool:YES forKey:screenAsked];
    return CGRequestScreenCaptureAccess();
}

static double display_backing_scale(CGDirectDisplayID display_id, double logical_w) {
    if (logical_w <= 0.0) {
        return 1.0;
    }
    CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display_id);
    if (!mode) {
        return 1.0;
    }
    size_t pixel_w = CGDisplayModeGetPixelWidth(mode);
    size_t point_w = CGDisplayModeGetWidth(mode);
    CGDisplayModeRelease(mode);
    if (point_w > 0 && pixel_w >= point_w) {
        double scale = (double)pixel_w / (double)point_w;
        if (scale >= 1.0 && scale <= 4.0) {
            return scale;
        }
    }
    return 1.0;
}

bool hobkin_sc_query_pointer_display(HobkinDisplayQuery *out) {
    if (!out) {
        return false;
    }
    memset(out, 0, sizeof(*out));

    @autoreleasepool {
        CGEventRef event = CGEventCreate(NULL);
        if (!event) {
            return false;
        }
        CGPoint loc = CGEventGetLocation(event);
        CFRelease(event);

        CGDirectDisplayID display_id = CGMainDisplayID();
        uint32_t count = 0;
        CGDirectDisplayID hit = 0;
        if (CGGetDisplaysWithPoint(loc, 1, &hit, &count) == kCGErrorSuccess && count >= 1) {
            display_id = hit;
        }
        CGRect bounds = CGDisplayBounds(display_id);
        if (bounds.size.width <= 0.0 || bounds.size.height <= 0.0) {
            return false;
        }

        out->display_id = (uint32_t)display_id;
        out->display_x = bounds.origin.x;
        out->display_y = bounds.origin.y;
        out->display_w = bounds.size.width;
        out->display_h = bounds.size.height;
        out->mouse_x = loc.x;
        out->mouse_y = loc.y;
        out->backing_scale = display_backing_scale(display_id, bounds.size.width);

        NSRunningApplication *front = [[NSWorkspace sharedWorkspace] frontmostApplication];
        NSString *name = front.localizedName;
        if (name.length > 0) {
            const char *utf8 = [name UTF8String];
            if (utf8) {
                strlcpy(out->frontmost_app, utf8, sizeof(out->frontmost_app));
            }
        }
    }
    return true;
}

// Cached display filter for the active session so 1-2 FPS ticks avoid re-enumerating shareable content every frame.
static NSObject *g_cache_lock = nil;
static uint32_t g_cached_display_id = 0;
static SCContentFilter *g_cached_filter API_AVAILABLE(macos(14.0)) = nil;

static NSObject *cache_lock(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        g_cache_lock = [[NSObject alloc] init];
    });
    return g_cache_lock;
}

void hobkin_sc_reset_cache(void) {
    @synchronized(cache_lock()) {
        g_cached_display_id = 0;
        if (@available(macOS 14.0, *)) {
            g_cached_filter = nil;
        }
    }
}

static SCContentFilter *resolve_filter_for_display(uint32_t display_id, bool force_refresh) API_AVAILABLE(macos(14.0)) {
    @synchronized(cache_lock()) {
        if (!force_refresh && g_cached_filter != nil && g_cached_display_id == display_id) {
            return g_cached_filter;
        }
    }

    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block SCDisplay *matched = nil;

    [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                               onScreenWindowsOnly:YES
                                                 completionHandler:^(SCShareableContent *content, NSError *error) {
        if (!error && content != nil) {
            for (SCDisplay *display in content.displays) {
                if ((uint32_t)display.displayID == display_id) {
                    matched = display;
                    break;
                }
            }
            if (matched == nil && content.displays.count > 0) {
                matched = content.displays.firstObject;
            }
        }
        dispatch_semaphore_signal(sem);
    }];

    dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC));
    if (dispatch_semaphore_wait(sem, timeout) != 0 || matched == nil) {
        return nil;
    }

    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:matched excludingWindows:@[]];
    if (filter == nil) {
        return nil;
    }

    @synchronized(cache_lock()) {
        g_cached_display_id = display_id;
        g_cached_filter = filter;
    }
    return filter;
}

static int32_t capture_once_with_filter(
    SCContentFilter *filter,
    double src_x,
    double src_y,
    double src_w,
    double src_h,
    uint32_t out_w,
    uint32_t out_h,
    uint8_t **out_rgba,
    uint32_t *out_actual_w,
    uint32_t *out_actual_h
) API_AVAILABLE(macos(14.0)) {
    SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
    config.sourceRect = CGRectMake(src_x, src_y, src_w, src_h);
    config.width = (size_t)out_w;
    config.height = (size_t)out_h;
    config.showsCursor = YES;
    config.scalesToFit = YES;
    config.pixelFormat = kCVPixelFormatType_32BGRA;

    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block CGImageRef captured = NULL;
    __block bool had_error = false;
    __block _Atomic bool finished = false;

    [SCScreenshotManager captureImageWithFilter:filter
                                  configuration:config
                              completionHandler:^(CGImageRef image, NSError *error) {
        if (atomic_exchange(&finished, true)) {
            // Caller already timed out; never retain or leak GPU/IOSurface-backed CGImageRef.
            return;
        }
        if (error != nil || image == NULL) {
            had_error = true;
        } else {
            captured = CGImageRetain(image);
        }
        dispatch_semaphore_signal(sem);
    }];

    dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC));
    if (dispatch_semaphore_wait(sem, timeout) != 0) {
        if (!atomic_exchange(&finished, true)) {
            return -3;
        }
        // Handler won the race right as timeout fired; wait for its signal and release any image.
        dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
        if (captured != NULL) {
            CGImageRelease(captured);
        }
        return -3;
    }
    if (had_error || captured == NULL) {
        if (captured != NULL) {
            CGImageRelease(captured);
        }
        return -4;
    }

    size_t target_w = (size_t)out_w;
    size_t target_h = (size_t)out_h;
    if (target_w > SIZE_MAX / 4) {
        CGImageRelease(captured);
        return -5;
    }
    size_t bytes_per_row = target_w * 4;
    if (target_h > SIZE_MAX / bytes_per_row) {
        CGImageRelease(captured);
        return -5;
    }
    uint8_t *buffer = (uint8_t *)calloc(target_h, bytes_per_row);
    if (!buffer) {
        CGImageRelease(captured);
        return -5;
    }

    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!cs) {
        cs = CGColorSpaceCreateDeviceRGB();
    }
    CGContextRef ctx = CGBitmapContextCreate(
        buffer,
        target_w,
        target_h,
        8,
        bytes_per_row,
        cs,
        (CGBitmapInfo)(kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big)
    );
    CGColorSpaceRelease(cs);

    if (!ctx) {
        free(buffer);
        CGImageRelease(captured);
        return -5;
    }

    CGContextSetBlendMode(ctx, kCGBlendModeCopy);
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
    CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)target_w, (CGFloat)target_h), captured);
    CGContextRelease(ctx);
    CGImageRelease(captured);

    *out_rgba = buffer;
    *out_actual_w = out_w;
    *out_actual_h = out_h;
    return 0;
}

int32_t hobkin_sc_capture_rgba(
    uint32_t display_id,
    double src_x,
    double src_y,
    double src_w,
    double src_h,
    uint32_t out_w,
    uint32_t out_h,
    uint8_t **out_rgba,
    uint32_t *out_actual_w,
    uint32_t *out_actual_h
) {
    if (!out_rgba || !out_actual_w || !out_actual_h || out_w == 0 || out_h == 0 || src_w <= 0.0 || src_h <= 0.0) {
        return -1;
    }
    *out_rgba = NULL;
    *out_actual_w = 0;
    *out_actual_h = 0;

    @autoreleasepool {
        if (@available(macOS 14.0, *)) {
            if (!CGPreflightScreenCaptureAccess()) {
                return -2;
            }
            SCContentFilter *filter = resolve_filter_for_display(display_id, false);
            if (filter == nil) {
                return -2;
            }
            int32_t rc = capture_once_with_filter(filter, src_x, src_y, src_w, src_h, out_w, out_h, out_rgba, out_actual_w, out_actual_h);
            if (rc != 0) {
                // Display topology or window server state may have changed; refresh filter once.
                filter = resolve_filter_for_display(display_id, true);
                if (filter == nil) {
                    return rc;
                }
                rc = capture_once_with_filter(filter, src_x, src_y, src_w, src_h, out_w, out_h, out_rgba, out_actual_w, out_actual_h);
            }
            return rc;
        }
        return -1;
    }
}

void hobkin_sc_free(void *ptr) {
    if (ptr != NULL) {
        free(ptr);
    }
}
