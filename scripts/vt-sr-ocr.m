#import <AppKit/AppKit.h>
#import <CoreImage/CoreImage.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <VideoToolbox/VideoToolbox.h>
#import <Vision/Vision.h>
#include <math.h>

// Dynamic Objective-C protocols matching macOS 26+ VideoToolbox Low-Latency Super Resolution APIs.
// Using NSClassFromString + protocols allows clean compilation on macOS 15 SDKs (e.g. CI runners)
// while calling the real Apple Silicon ML scaler at runtime on macOS 26+.
@protocol VTLLSRConfigProto <NSObject>
+ (BOOL)isSupported;
+ (NSArray<NSNumber *> *)supportedScaleFactorsForFrameWidth:(NSInteger)frameWidth
                                                frameHeight:(NSInteger)frameHeight;
- (nullable instancetype)initWithFrameWidth:(NSInteger)frameWidth
                                frameHeight:(NSInteger)frameHeight
                                scaleFactor:(float)scaleFactor;
@property (nonatomic, readonly) NSDictionary<NSString *, id> *sourcePixelBufferAttributes;
@property (nonatomic, readonly) NSDictionary<NSString *, id> *destinationPixelBufferAttributes;
@end

@protocol VTFPFrameProto <NSObject>
- (nullable instancetype)initWithBuffer:(CVPixelBufferRef)buffer
                  presentationTimeStamp:(CMTime)presentationTimeStamp;
@end

@protocol VTLLSRParamsProto <NSObject>
- (nullable instancetype)initWithSourceFrame:(id)sourceFrame
                            destinationFrame:(id)destinationFrame;
@end

@protocol VTFrameProcProto <NSObject>
- (BOOL)startSessionWithConfiguration:(id)configuration error:(NSError **)error;
- (void)processWithParameters:(id)parameters
            completionHandler:(void (^)(id parameters, NSError * _Nullable error))completionHandler;
- (void)endSession;
@end

static BOOL hasLowLatencySR(Class *outConfigCls, Class *outParamsCls, Class *outFrameCls, Class *outProcCls) {
  Class configCls = NSClassFromString(@"VTLowLatencySuperResolutionScalerConfiguration");
  Class paramsCls = NSClassFromString(@"VTLowLatencySuperResolutionScalerParameters");
  Class frameCls = NSClassFromString(@"VTFrameProcessorFrame");
  Class procCls = NSClassFromString(@"VTFrameProcessor");
  if (!configCls || !paramsCls || !frameCls || !procCls) return NO;
  if (![configCls respondsToSelector:@selector(isSupported)]) return NO;
  BOOL supported = [(id<VTLLSRConfigProto>)configCls isSupported];
  if (!supported) return NO;
  if (outConfigCls) *outConfigCls = configCls;
  if (outParamsCls) *outParamsCls = paramsCls;
  if (outFrameCls) *outFrameCls = frameCls;
  if (outProcCls) *outProcCls = procCls;
  return YES;
}

static CGImageRef loadCGImageFromPath(NSString *path) {
  NSData *data = [NSData dataWithContentsOfFile:path];
  if (!data) return NULL;
  CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
  if (!source) return NULL;
  CGImageRef img = CGImageSourceCreateImageAtIndex(source, 0, NULL);
  CFRelease(source);
  return img;
}

static CVPixelBufferRef createResolvedPixelBuffer(NSInteger width, NSInteger height, NSDictionary<NSString *, id> *attrs) {
  NSMutableDictionary<NSString *, id> *merged = [NSMutableDictionary dictionaryWithDictionary:attrs ?: @{}];
  merged[(NSString *)kCVPixelBufferCGImageCompatibilityKey] = @YES;
  merged[(NSString *)kCVPixelBufferCGBitmapContextCompatibilityKey] = @YES;
  merged[(NSString *)kCVPixelBufferIOSurfacePropertiesKey] = @{};

  CFDictionaryRef resolved = NULL;
  NSArray *list = @[merged];
  CVPixelBufferCreateResolvedAttributesDictionary(kCFAllocatorDefault, (__bridge CFArrayRef)list, &resolved);
  NSDictionary *finalAttrs = resolved ? (__bridge NSDictionary *)resolved : merged;

  OSType format = kCVPixelFormatType_32BGRA;
  id fmtVal = finalAttrs[(NSString *)kCVPixelBufferPixelFormatTypeKey];
  if ([fmtVal isKindOfClass:[NSNumber class]]) {
    format = (OSType)[fmtVal unsignedIntValue];
  } else if ([fmtVal isKindOfClass:[NSArray class]] && [(NSArray *)fmtVal count] > 0) {
    id first = [(NSArray *)fmtVal firstObject];
    if ([first isKindOfClass:[NSNumber class]]) {
      format = (OSType)[first unsignedIntValue];
    }
  }

  CVPixelBufferRef pb = NULL;
  CVReturn status = CVPixelBufferCreate(
      kCFAllocatorDefault,
      (size_t)width,
      (size_t)height,
      format,
      (__bridge CFDictionaryRef)finalAttrs,
      &pb);
  if (resolved) CFRelease(resolved);
  if (status != kCVReturnSuccess) return NULL;
  return pb;
}

static float pickScaleFactor(Class configCls, NSInteger w, NSInteger h, NSString *preferredScale) {
  NSArray<NSNumber *> *supported = [(id<VTLLSRConfigProto>)configCls supportedScaleFactorsForFrameWidth:w frameHeight:h];
  if (!supported || supported.count == 0) return 0.0f;

  BOOL has2 = NO;
  BOOL has15 = NO;
  for (NSNumber *n in supported) {
    float v = [n floatValue];
    if (fabsf(v - 2.0f) < 0.05f) has2 = YES;
    if (fabsf(v - 1.5f) < 0.05f) has15 = YES;
  }

  if ([preferredScale isEqualToString:@"2"]) return has2 ? 2.0f : (has15 ? 1.5f : [[supported firstObject] floatValue]);
  if ([preferredScale isEqualToString:@"1.5"]) return has15 ? 1.5f : (has2 ? 2.0f : [[supported firstObject] floatValue]);
  if (has2) return 2.0f;
  if (has15) return 1.5f;
  return [[supported firstObject] floatValue];
}

static NSArray<NSDictionary *> *recognizeVisionOnPixelBuffer(
    CVPixelBufferRef pixelBuffer,
    double mapScaleX,
    double mapScaleY,
    double tileOriginX,
    double tileOriginY,
    double tileNormW,
    double tileNormH,
    NSString **outError) {
  NSMutableArray<NSDictionary *> *output = [NSMutableArray array];
  VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] initWithCompletionHandler:^(VNRequest *req, NSError *err) {
    if (err || !req.results) return;
    for (VNRecognizedTextObservation *obs in req.results) {
      VNRecognizedText *top = [[obs topCandidates:1] firstObject];
      if (!top) continue;
      CGRect r = obs.boundingBox;
      // Undo padding scale within the tile (both CoreImage and Vision use bottom-left origin)
      double tx = fmax(0.0, fmin(1.0, r.origin.x * mapScaleX));
      double ty = fmax(0.0, fmin(1.0, r.origin.y * mapScaleY));
      double tw = fmax(0.0, fmin(1.0 - tx, r.size.width * mapScaleX));
      double th = fmax(0.0, fmin(1.0 - ty, r.size.height * mapScaleY));
      if (tw <= 0.0 || th <= 0.0) continue;

      // Map tile normalized box back into full image bottom-left normalized coordinates
      double fx = fmax(0.0, fmin(1.0, tileOriginX + tx * tileNormW));
      double fy = fmax(0.0, fmin(1.0, tileOriginY + ty * tileNormH));
      double fw = fmax(0.0, fmin(1.0 - fx, tw * tileNormW));
      double fh = fmax(0.0, fmin(1.0 - fy, th * tileNormH));

      [output addObject:@{
        @"text": top.string ?: @"",
        @"confidence": @(top.confidence),
        @"box": @{
          @"x": @(fx),
          @"y": @(fy),
          @"width": @(fw),
          @"height": @(fh),
        }
      }];
    }
  }];
  request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
  request.usesLanguageCorrection = NO;
  request.recognitionLanguages = @[@"zh-Hans", @"en-US"];
  request.minimumTextHeight = 0.008f;

  VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCVPixelBuffer:pixelBuffer
                                                                            orientation:kCGImagePropertyOrientationUp
                                                                                options:@{}];
  NSError *err = nil;
  BOOL ok = [handler performRequests:@[request] error:&err];
  if (!ok && outError) {
    *outError = err ? err.localizedDescription : @"vision_perform_failed";
  }
  return output;
}

static NSArray<NSDictionary *> *processTileWithSR(
    CGImageRef tile,
    CIContext *ciContext,
    Class configCls,
    Class paramsCls,
    Class frameCls,
    Class procCls,
    NSString *preferredScale,
    double tileOriginX,
    double tileOriginY,
    double tileNormW,
    double tileNormH,
    NSString **outError) {
  NSInteger origW = (NSInteger)CGImageGetWidth(tile);
  NSInteger origH = (NSInteger)CGImageGetHeight(tile);
  // Pad to >= 96 and even dimensions required by VideoToolbox
  NSInteger inW = MAX(96, ((origW + 1) / 2) * 2);
  NSInteger inH = MAX(96, ((origH + 1) / 2) * 2);

  float scale = pickScaleFactor(configCls, inW, inH, preferredScale);
  if (scale <= 0.0f) {
    if (outError) *outError = [NSString stringWithFormat:@"unsupported_dimensions_%ldx%ld", (long)inW, (long)inH];
    return @[];
  }

  NSInteger outW = (NSInteger)llround((double)inW * (double)scale);
  NSInteger outH = (NSInteger)llround((double)inH * (double)scale);

  id<VTLLSRConfigProto> cfg = [(id<VTLLSRConfigProto>)[configCls alloc] initWithFrameWidth:inW
                                                                               frameHeight:inH
                                                                               scaleFactor:scale];
  if (!cfg) {
    if (outError) *outError = @"vt_sr_config_failed";
    return @[];
  }

  id<VTFrameProcProto> proc = [[procCls alloc] init];
  NSError *startErr = nil;
  if (![proc startSessionWithConfiguration:cfg error:&startErr]) {
    if (outError) *outError = startErr ? startErr.localizedDescription : @"vt_sr_start_session_failed";
    return @[];
  }

  CVPixelBufferRef srcPB = createResolvedPixelBuffer(inW, inH, cfg.sourcePixelBufferAttributes);
  CVPixelBufferRef dstPB = createResolvedPixelBuffer(outW, outH, cfg.destinationPixelBufferAttributes);
  if (!srcPB || !dstPB) {
    if (srcPB) CVPixelBufferRelease(srcPB);
    if (dstPB) CVPixelBufferRelease(dstPB);
    [proc endSession];
    if (outError) *outError = @"vt_sr_pixelbuffer_alloc_failed";
    return @[];
  }

  // Render original tile into bottom-left corner of srcPB (black padding on right/top if padded)
  CIImage *black = [[CIImage imageWithColor:[CIColor blackColor]] imageByCroppingToRect:CGRectMake(0, 0, inW, inH)];
  CIImage *tileCI = [CIImage imageWithCGImage:tile];
  CIImage *composed = [tileCI imageByCompositingOverImage:black];
  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
  [ciContext render:composed toCVPixelBuffer:srcPB bounds:CGRectMake(0, 0, inW, inH) colorSpace:cs];
  CGColorSpaceRelease(cs);

  CMTime pts = CMTimeMake(0, 30);
  id srcFrame = [(id<VTFPFrameProto>)[frameCls alloc] initWithBuffer:srcPB presentationTimeStamp:pts];
  id dstFrame = [(id<VTFPFrameProto>)[frameCls alloc] initWithBuffer:dstPB presentationTimeStamp:pts];
  id params = (srcFrame && dstFrame)
      ? [(id<VTLLSRParamsProto>)[paramsCls alloc] initWithSourceFrame:srcFrame destinationFrame:dstFrame]
      : nil;

  if (!params) {
    CVPixelBufferRelease(srcPB);
    CVPixelBufferRelease(dstPB);
    [proc endSession];
    if (outError) *outError = @"vt_sr_params_failed";
    return @[];
  }

  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  __block NSError *procErr = nil;
  [proc processWithParameters:params completionHandler:^(__unused id completedParams, NSError * _Nullable err) {
    procErr = err;
    dispatch_semaphore_signal(sem);
  }];
  dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);

  NSArray<NSDictionary *> *observations = @[];
  if (procErr) {
    if (outError) *outError = procErr.localizedDescription ?: @"vt_sr_process_failed";
  } else {
    double mapScaleX = (double)inW / (double)origW;
    double mapScaleY = (double)inH / (double)origH;
    observations = recognizeVisionOnPixelBuffer(dstPB, mapScaleX, mapScaleY, tileOriginX, tileOriginY, tileNormW, tileNormH, outError);
  }

  CVPixelBufferRelease(srcPB);
  CVPixelBufferRelease(dstPB);
  [proc endSession];
  return observations;
}

static NSDictionary *processImagePath(
    NSString *path,
    CIContext *ciContext,
    Class configCls,
    Class paramsCls,
    Class frameCls,
    Class procCls,
    NSString *preferredScale) {
  CGImageRef full = loadCGImageFromPath(path);
  if (!full) {
    return @{@"path": path, @"observations": @[], @"error": @"image_unreadable"};
  }

  NSInteger fullW = (NSInteger)CGImageGetWidth(full);
  NSInteger fullH = (NSInteger)CGImageGetHeight(full);
  NSMutableArray<NSDictionary *> *allObs = [NSMutableArray array];
  NSString *lastError = nil;

  // Determine whether the whole image fits directly in Low-Latency SR (2x up to 960x960, or 1.5x up to 1280x1280)
  NSInteger paddedW = MAX(96, ((fullW + 1) / 2) * 2);
  NSInteger paddedH = MAX(96, ((fullH + 1) / 2) * 2);
  BOOL directFits = pickScaleFactor(configCls, paddedW, paddedH, preferredScale) > 0.0f;

  if (directFits) {
    NSArray<NSDictionary *> *obs = processTileWithSR(
        full, ciContext, configCls, paramsCls, frameCls, procCls, preferredScale,
        0.0, 0.0, 1.0, 1.0, &lastError);
    [allObs addObjectsFromArray:obs];
  } else {
    // Tile large frames into <= 960x720 overlapping blocks so 2x Low-Latency SR stays within hardware limits.
    const NSInteger maxTileW = 960;
    const NSInteger maxTileH = 720;
    const NSInteger overlap = 64;
    NSInteger cols = MAX(1, (NSInteger)ceil((double)(fullW - overlap) / (double)(maxTileW - overlap)));
    NSInteger rows = MAX(1, (NSInteger)ceil((double)(fullH - overlap) / (double)(maxTileH - overlap)));
    NSInteger stepX = cols > 1 ? (fullW - maxTileW) / (cols - 1) : 0;
    NSInteger stepY = rows > 1 ? (fullH - maxTileH) / (rows - 1) : 0;

    for (NSInteger r = 0; r < rows; r++) {
      NSInteger ty = (r == rows - 1) ? MAX(0, fullH - maxTileH) : MIN(fullH - maxTileH, r * stepY);
      NSInteger th = MIN(maxTileH, fullH - ty);
      for (NSInteger c = 0; c < cols; c++) {
        @autoreleasepool {
          NSInteger tx = (c == cols - 1) ? MAX(0, fullW - maxTileW) : MIN(fullW - maxTileW, c * stepX);
          NSInteger tw = MIN(maxTileW, fullW - tx);
          // CGImageCreateWithImageInRect uses top-left origin
          CGImageRef tile = CGImageCreateWithImageInRect(full, CGRectMake(tx, ty, tw, th));
          if (!tile) continue;

          // Convert top-left tile rect to bottom-left normalized coordinates for Vision box mapping
          double tileOriginX = (double)tx / (double)fullW;
          double tileOriginY = (double)(fullH - ty - th) / (double)fullH;
          double tileNormW = (double)tw / (double)fullW;
          double tileNormH = (double)th / (double)fullH;

          NSString *tileErr = nil;
          NSArray<NSDictionary *> *obs = processTileWithSR(
              tile, ciContext, configCls, paramsCls, frameCls, procCls, preferredScale,
              tileOriginX, tileOriginY, tileNormW, tileNormH, &tileErr);
          [allObs addObjectsFromArray:obs];
          if (tileErr && !lastError) lastError = tileErr;
          CGImageRelease(tile);
        }
      }
    }
  }

  CGImageRelease(full);
  if (allObs.count == 0 && lastError) {
    return @{@"path": path, @"observations": @[], @"error": lastError};
  }
  return @{@"path": path, @"observations": allObs, @"error": [NSNull null]};
}

int main(int argc, const char * argv[]) {
  @autoreleasepool {
    Class configCls = Nil, paramsCls = Nil, frameCls = Nil, procCls = Nil;
    BOOL available = hasLowLatencySR(&configCls, &paramsCls, &frameCls, &procCls);

    BOOL checkOnly = NO;
    NSString *preferredScale = @"auto";
    NSMutableArray<NSString *> *paths = [NSMutableArray array];

    for (int i = 1; i < argc; i++) {
      NSString *arg = [NSString stringWithUTF8String:argv[i]];
      if ([arg isEqualToString:@"--check"]) {
        checkOnly = YES;
      } else if ([arg isEqualToString:@"--scale"] && i + 1 < argc) {
        preferredScale = [NSString stringWithUTF8String:argv[++i]];
      } else {
        [paths addObject:arg];
      }
    }

    if (checkOnly) {
      NSArray<NSNumber *> *scales = available
          ? [(id<VTLLSRConfigProto>)configCls supportedScaleFactorsForFrameWidth:640 frameHeight:360]
          : @[];
      NSDictionary *info = @{
        @"supported": @(available),
        @"scales": scales ?: @[],
      };
      NSData *json = [NSJSONSerialization dataWithJSONObject:info options:0 error:nil];
      if (json) [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
      return available ? 0 : 1;
    }

    if (!available) {
      NSMutableArray *errs = [NSMutableArray array];
      for (NSString *p in paths) {
        [errs addObject:@{@"path": p, @"observations": @[], @"error": @"videotoolbox_sr_unsupported"}];
      }
      NSData *json = [NSJSONSerialization dataWithJSONObject:errs options:0 error:nil];
      if (json) [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
      return 0;
    }

    CIContext *ciContext = [CIContext contextWithOptions:@{kCIContextUseSoftwareRenderer: @NO}];
    NSMutableArray *results = [NSMutableArray array];
    for (NSString *p in paths) {
      @autoreleasepool {
        [results addObject:processImagePath(p, ciContext, configCls, paramsCls, frameCls, procCls, preferredScale)];
      }
    }

    NSData *json = [NSJSONSerialization dataWithJSONObject:results options:NSJSONWritingWithoutEscapingSlashes error:nil];
    if (json) [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
    return 0;
  }
}
