#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <Vision/Vision.h>
#import <dispatch/dispatch.h>

static NSDictionary *recognizeImageAtPath(NSString *path) {
  NSURL *url = [NSURL fileURLWithPath:path];
  CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
  if (!source) {
    return @{@"path": path, @"observations": @[], @"error": @"image_unreadable"};
  }
  NSDictionary *options = @{
    (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES,
  };
  CGImageRef cgImage = CGImageSourceCreateImageAtIndex(source, 0, (__bridge CFDictionaryRef)options);
  CFRelease(source);
  if (!cgImage) {
    return @{@"path": path, @"observations": @[], @"error": @"image_unreadable"};
  }

  NSMutableArray<NSDictionary *> *output = [NSMutableArray array];
  VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] initWithCompletionHandler:^(VNRequest *req, NSError *err) {
    if (err || !req.results) return;
    for (VNRecognizedTextObservation *obs in req.results) {
      VNRecognizedText *top = [[obs topCandidates:1] firstObject];
      if (!top) continue;
      CGRect rect = obs.boundingBox;
      [output addObject:@{
        @"text": top.string ?: @"",
        @"confidence": @(top.confidence),
        @"box": @{
          @"x": @(rect.origin.x),
          @"y": @(rect.origin.y),
          @"width": @(rect.size.width),
          @"height": @(rect.size.height),
        },
      }];
    }
  }];
  request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
  request.usesLanguageCorrection = NO;
  request.recognitionLanguages = @[@"zh-Hans", @"en-US"];
  request.minimumTextHeight = 0.008f;

  VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:cgImage
                                                                       orientation:kCGImagePropertyOrientationUp
                                                                           options:@{}];
  NSError *performError = nil;
  BOOL ok = [handler performRequests:@[request] error:&performError];
  CGImageRelease(cgImage);

  if (!ok) {
    NSString *message = performError ? (performError.localizedDescription ?: @"vision_perform_failed") : @"vision_perform_failed";
    return @{@"path": path, @"observations": @[], @"error": message};
  }
  return @{@"path": path, @"observations": output};
}

int main(int argc, const char * argv[]) {
  @autoreleasepool {
    if (argc == 2 && strcmp(argv[1], "--check") == 0) {
      VNRecognizeTextRequest *probe = [[VNRecognizeTextRequest alloc] init];
      if (!probe) return 1;
      NSDictionary *info = @{@"ok": @YES, @"engine": @"apple-vision"};
      NSData *json = [NSJSONSerialization dataWithJSONObject:info options:0 error:nil];
      if (json) [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
      return 0;
    }

    NSMutableArray<NSString *> *paths = [NSMutableArray arrayWithCapacity:(NSUInteger)(argc > 1 ? argc - 1 : 0)];
    for (int i = 1; i < argc; i++) {
      NSString *arg = [NSString stringWithUTF8String:argv[i]];
      if (arg) [paths addObject:arg];
    }

    NSUInteger count = paths.count;
    if (count == 0) {
      [[NSFileHandle fileHandleWithStandardOutput] writeData:[@"[]" dataUsingEncoding:NSUTF8StringEncoding]];
      return 0;
    }

    NSMutableArray *results = [NSMutableArray arrayWithCapacity:count];
    for (NSUInteger i = 0; i < count; i++) {
      [results addObject:[NSNull null]];
    }

    if (count == 1) {
      results[0] = recognizeImageAtPath(paths[0]);
    } else {
      const long maxConcurrent = 4;
      dispatch_semaphore_t sem = dispatch_semaphore_create(maxConcurrent);
      dispatch_queue_t queue = dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0);
      dispatch_apply(count, queue, ^(size_t idx) {
        dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
        @autoreleasepool {
          NSDictionary *row = recognizeImageAtPath(paths[idx]);
          @synchronized(results) {
            results[idx] = row;
          }
        }
        dispatch_semaphore_signal(sem);
      });
    }

    NSError *jsonError = nil;
    NSData *json = [NSJSONSerialization dataWithJSONObject:results options:NSJSONWritingWithoutEscapingSlashes error:&jsonError];
    if (!json) {
      return 1;
    }
    [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
    return 0;
  }
}
