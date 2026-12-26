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

@protocol VTHQSRConfigProto <NSObject>
+ (BOOL)isSupported;
+ (NSInteger)defaultRevision;
+ (NSArray<NSNumber *> *)supportedScaleFactors;
- (nullable instancetype)initWithFrameWidth:(NSInteger)frameWidth
                                frameHeight:(NSInteger)frameHeight
                                scaleFactor:(NSInteger)scaleFactor
                                  inputType:(NSInteger)inputType
                         usePrecomputedFlow:(BOOL)usePrecomputedFlow
                      qualityPrioritization:(NSInteger)qualityPrioritization
                                   revision:(NSInteger)revision;
- (NSInteger)configurationModelStatus;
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

@protocol VTHQSRParamsProto <NSObject>
- (nullable instancetype)initWithSourceFrame:(id)sourceFrame
                               previousFrame:(nullable id)previousFrame
                         previousOutputFrame:(nullable id)previousOutputFrame
                                 opticalFlow:(nullable id)opticalFlow
                              submissionMode:(NSInteger)submissionMode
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

static BOOL hasHighQualitySR(Class *outConfigCls, Class *outParamsCls, Class *outFrameCls, Class *outProcCls) {
  Class configCls = NSClassFromString(@"VTSuperResolutionScalerConfiguration");
  Class paramsCls = NSClassFromString(@"VTSuperResolutionScalerParameters");
  Class frameCls = NSClassFromString(@"VTFrameProcessorFrame");
  Class procCls = NSClassFromString(@"VTFrameProcessor");
  if (!configCls || !paramsCls || !frameCls || !procCls) return NO;
  if (![configCls respondsToSelector:@selector(isSupported)]) return NO;
  if (![(id<VTHQSRConfigProto>)configCls isSupported]) return NO;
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

  BOOL has4 = NO;
  BOOL has2 = NO;
  BOOL has15 = NO;
  for (NSNumber *n in supported) {
    float v = [n floatValue];
    if (fabsf(v - 4.0f) < 0.05f) has4 = YES;
    if (fabsf(v - 2.0f) < 0.05f) has2 = YES;
    if (fabsf(v - 1.5f) < 0.05f) has15 = YES;
  }

  if ([preferredScale isEqualToString:@"4"]) {
    return has4 ? 4.0f : (has2 ? 2.0f : (has15 ? 1.5f : [[supported firstObject] floatValue]));
  }
  if ([preferredScale isEqualToString:@"2"]) {
    return has2 ? 2.0f : (has4 ? 4.0f : (has15 ? 1.5f : [[supported firstObject] floatValue]));
  }
  if ([preferredScale isEqualToString:@"1.5"]) {
    return has15 ? 1.5f : (has2 ? 2.0f : [[supported firstObject] floatValue]);
  }
  // auto mode: prefer native 4x on compact regions (<= 480x360) for maximum plate readability.
  if (w <= 480 && h <= 360 && has4) return 4.0f;
  if (has2) return 2.0f;
  if (has15) return 1.5f;
  if (has4) return 4.0f;
  return [[supported firstObject] floatValue];
}

static CIImage *padTileByClamping(CGImageRef tile, NSInteger inW, NSInteger inH) {
  NSInteger origW = (NSInteger)CGImageGetWidth(tile);
  NSInteger origH = (NSInteger)CGImageGetHeight(tile);
  CIImage *tileCI = [CIImage imageWithCGImage:tile];
  if (origW >= inW && origH >= inH) {
    return [tileCI imageByCroppingToRect:CGRectMake(0, 0, inW, inH)];
  }
  // Clamp border pixels instead of black padding to eliminate SR boundary ringing artifacts.
  return [[tileCI imageByClampingToExtent] imageByCroppingToRect:CGRectMake(0, 0, inW, inH)];
}

static double computeAverageLuminance(CGImageRef image) {
  const size_t sampleSize = 32;
  uint8_t buffer[sampleSize * sampleSize * 4];
  memset(buffer, 0, sizeof(buffer));
  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
  CGContextRef ctx = CGBitmapContextCreate(
      buffer,
      sampleSize,
      sampleSize,
      8,
      sampleSize * 4,
      cs,
      (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
  CGColorSpaceRelease(cs);
  if (!ctx) return 0.5;
  CGContextSetInterpolationQuality(ctx, kCGInterpolationLow);
  CGContextDrawImage(ctx, CGRectMake(0, 0, sampleSize, sampleSize), image);
  CGContextRelease(ctx);

  double sum = 0.0;
  const size_t count = sampleSize * sampleSize;
  for (size_t i = 0; i < count; i++) {
    double r = (double)buffer[i * 4 + 0];
    double g = (double)buffer[i * 4 + 1];
    double b = (double)buffer[i * 4 + 2];
    sum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0;
  }
  return sum / (double)count;
}

static CGImageRef createResizedCGImage(CGImageRef src, NSInteger outW, NSInteger outH, CIContext *ciContext) {
  NSInteger srcW = (NSInteger)CGImageGetWidth(src);
  NSInteger srcH = (NSInteger)CGImageGetHeight(src);
  if (srcW == outW && srcH == outH) return CGImageRetain(src);
  CIImage *srcCI = [CIImage imageWithCGImage:src];
  double sx = (double)outW / (double)MAX(1, srcW);
  double sy = (double)outH / (double)MAX(1, srcH);
  CIImage *scaled = [srcCI imageByApplyingTransform:CGAffineTransformMakeScale(sx, sy)];
  scaled = [scaled imageByCroppingToRect:CGRectMake(0, 0, outW, outH)];
  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
  CGImageRef outImg = [ciContext createCGImage:scaled fromRect:CGRectMake(0, 0, outW, outH) format:kCIFormatRGBA8 colorSpace:cs];
  CGColorSpaceRelease(cs);
  return outImg;
}

static CIImage *applyEnhancementFilters(CIImage *source, BOOL enhanceDark, float sharpness) {
  CIImage *current = source;
  CGRect extent = source.extent;
  if (enhanceDark) {
    CIFilter *shadowFilter = [CIFilter filterWithName:@"CIHighlightShadowAdjust"];
    if (shadowFilter) {
      [shadowFilter setValue:current forKey:kCIInputImageKey];
      [shadowFilter setValue:@0.65 forKey:@"inputShadowAmount"];
      [shadowFilter setValue:@0.85 forKey:@"inputHighlightAmount"];
      if (shadowFilter.outputImage) current = shadowFilter.outputImage;
    }
    CIFilter *contrastFilter = [CIFilter filterWithName:@"CIColorControls"];
    if (contrastFilter) {
      [contrastFilter setValue:current forKey:kCIInputImageKey];
      [contrastFilter setValue:@1.18 forKey:kCIInputContrastKey];
      [contrastFilter setValue:@1.05 forKey:kCIInputSaturationKey];
      if (contrastFilter.outputImage) current = contrastFilter.outputImage;
    }
  }
  if (sharpness > 0.01f) {
    CIFilter *sharpenFilter = [CIFilter filterWithName:@"CISharpenLuminance"];
    if (sharpenFilter) {
      [sharpenFilter setValue:current forKey:kCIInputImageKey];
      [sharpenFilter setValue:@(sharpness) forKey:kCIInputSharpnessKey];
      if (sharpenFilter.outputImage) current = sharpenFilter.outputImage;
    }
  }
  return [current imageByCroppingToRect:extent];
}

static double obsIoU(NSDictionary *a, NSDictionary *b) {
  NSDictionary *ba = a[@"box"];
  NSDictionary *bb = b[@"box"];
  if (!ba || !bb) return 0.0;
  double ax1 = [ba[@"x"] doubleValue];
  double ay1 = [ba[@"y"] doubleValue];
  double ax2 = ax1 + [ba[@"width"] doubleValue];
  double ay2 = ay1 + [ba[@"height"] doubleValue];
  double bx1 = [bb[@"x"] doubleValue];
  double by1 = [bb[@"y"] doubleValue];
  double bx2 = bx1 + [bb[@"width"] doubleValue];
  double by2 = by1 + [bb[@"height"] doubleValue];
  double iw = fmax(0.0, fmin(ax2, bx2) - fmax(ax1, bx1));
  double ih = fmax(0.0, fmin(ay2, by2) - fmax(ay1, by1));
  double inter = iw * ih;
  double areaA = fmax(0.0, ax2 - ax1) * fmax(0.0, ay2 - ay1);
  double areaB = fmax(0.0, bx2 - bx1) * fmax(0.0, by2 - by1);
  double denom = areaA + areaB - inter;
  return denom > 1e-9 ? inter / denom : 0.0;
}

static NSString *normalizeTextKey(NSString *value) {
  if (!value) return @"";
  NSString *upper = [value uppercaseString];
  NSCharacterSet *strip = [NSCharacterSet characterSetWithCharactersInString:@" ·•.。:_-"];
  return [[upper componentsSeparatedByCharactersInSet:strip] componentsJoinedByString:@""];
}

static void mergeObservations(NSMutableArray<NSDictionary *> *target, NSArray<NSDictionary *> *incoming) {
  for (NSDictionary *obs in incoming) {
    NSString *key = normalizeTextKey(obs[@"text"]);
    double conf = [obs[@"confidence"] doubleValue];
    NSInteger replaceIdx = NSNotFound;
    BOOL duplicate = NO;
    for (NSUInteger i = 0; i < target.count; i++) {
      NSDictionary *existing = target[i];
      if (![normalizeTextKey(existing[@"text"]) isEqualToString:key]) continue;
      if (obsIoU(existing, obs) > 0.6) {
        duplicate = YES;
        if (conf > [existing[@"confidence"] doubleValue]) {
          replaceIdx = (NSInteger)i;
        }
        break;
      }
    }
    if (!duplicate) {
      [target addObject:obs];
    } else if (replaceIdx != NSNotFound) {
      target[(NSUInteger)replaceIdx] = obs;
    }
  }
}

static BOOL hasStrongPlateLikeText(NSArray<NSDictionary *> *observations) {
  for (NSDictionary *obs in observations) {
    NSString *key = normalizeTextKey(obs[@"text"]);
    double conf = [obs[@"confidence"] doubleValue];
    if (key.length >= 6 && conf >= 0.85) {
      return YES;
    }
  }
  return NO;
}

static BOOL hasCandidateAlnumText(NSArray<NSDictionary *> *observations) {
  NSCharacterSet *alnum = [NSCharacterSet alphanumericCharacterSet];
  for (NSDictionary *obs in observations) {
    NSString *key = normalizeTextKey(obs[@"text"]);
    if (key.length < 5) continue;
    NSUInteger hits = 0;
    for (NSUInteger i = 0; i < key.length; i++) {
      if ([alnum characterIsMember:[key characterAtIndex:i]]) hits++;
    }
    if (hits >= 4) return YES;
  }
  return NO;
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
  request.minimumTextHeight = 0.006f;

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

static CVPixelBufferRef renderEnhancedPixelBuffer(
    CVPixelBufferRef srcPB,
    CIContext *ciContext,
    BOOL enhanceDark,
    float sharpness) {
  size_t w = CVPixelBufferGetWidth(srcPB);
  size_t h = CVPixelBufferGetHeight(srcPB);
  CVPixelBufferRef outPB = createResolvedPixelBuffer((NSInteger)w, (NSInteger)h, @{
    (NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
  });
  if (!outPB) return NULL;
  CIImage *srcCI = [CIImage imageWithCVPixelBuffer:srcPB];
  CIImage *enhanced = applyEnhancementFilters(srcCI, enhanceDark, sharpness);
  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
  [ciContext render:enhanced toCVPixelBuffer:outPB bounds:CGRectMake(0, 0, (CGFloat)w, (CGFloat)h) colorSpace:cs];
  CGColorSpaceRelease(cs);
  return outPB;
}

static CVPixelBufferRef upscaleTilePixelBufferWithLLSR(
    CGImageRef tile,
    CIContext *ciContext,
    Class configCls,
    Class paramsCls,
    Class frameCls,
    Class procCls,
    NSString *preferredScale,
    float *outScale,
    NSInteger *outInW,
    NSInteger *outInH,
    NSString **outError) {
  NSInteger origW = (NSInteger)CGImageGetWidth(tile);
  NSInteger origH = (NSInteger)CGImageGetHeight(tile);
  NSInteger inW = MAX(96, ((origW + 1) / 2) * 2);
  NSInteger inH = MAX(96, ((origH + 1) / 2) * 2);

  float scale = pickScaleFactor(configCls, inW, inH, preferredScale);
  if (scale <= 0.0f) {
    if (outError) *outError = [NSString stringWithFormat:@"unsupported_dimensions_%ldx%ld", (long)inW, (long)inH];
    return NULL;
  }

  NSInteger outW = (NSInteger)llround((double)inW * (double)scale);
  NSInteger outH = (NSInteger)llround((double)inH * (double)scale);

  id<VTLLSRConfigProto> cfg = [(id<VTLLSRConfigProto>)[configCls alloc] initWithFrameWidth:inW
                                                                               frameHeight:inH
                                                                               scaleFactor:scale];
  if (!cfg) {
    if (outError) *outError = @"vt_sr_config_failed";
    return NULL;
  }

  id<VTFrameProcProto> proc = [[procCls alloc] init];
  NSError *startErr = nil;
  if (![proc startSessionWithConfiguration:cfg error:&startErr]) {
    if (outError) *outError = startErr ? startErr.localizedDescription : @"vt_sr_start_session_failed";
    return NULL;
  }

  CVPixelBufferRef srcPB = createResolvedPixelBuffer(inW, inH, cfg.sourcePixelBufferAttributes);
  CVPixelBufferRef dstPB = createResolvedPixelBuffer(outW, outH, cfg.destinationPixelBufferAttributes);
  if (!srcPB || !dstPB) {
    if (srcPB) CVPixelBufferRelease(srcPB);
    if (dstPB) CVPixelBufferRelease(dstPB);
    [proc endSession];
    if (outError) *outError = @"vt_sr_pixelbuffer_alloc_failed";
    return NULL;
  }

  CIImage *composed = padTileByClamping(tile, inW, inH);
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
    return NULL;
  }

  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  __block NSError *procErr = nil;
  [proc processWithParameters:params completionHandler:^(__unused id completedParams, NSError * _Nullable err) {
    procErr = err;
    dispatch_semaphore_signal(sem);
  }];
  dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);

  CVPixelBufferRelease(srcPB);
  [proc endSession];

  if (procErr) {
    if (outError) *outError = procErr.localizedDescription ?: @"vt_sr_process_failed";
    CVPixelBufferRelease(dstPB);
    return NULL;
  }

  if (outScale) *outScale = scale;
  if (outInW) *outInW = inW;
  if (outInH) *outInH = inH;
  return dstPB;
}

static CVPixelBufferRef upscaleTilePixelBufferWithHQSR(
    CGImageRef tile,
    CIContext *ciContext,
    NSInteger *outInW,
    NSInteger *outInH,
    NSString **outError) {
  Class cfgCls = Nil, paramsCls = Nil, frameCls = Nil, procCls = Nil;
  if (!hasHighQualitySR(&cfgCls, &paramsCls, &frameCls, &procCls)) {
    return NULL;
  }
  NSInteger origW = (NSInteger)CGImageGetWidth(tile);
  NSInteger origH = (NSInteger)CGImageGetHeight(tile);
  NSInteger inW = MAX(96, ((origW + 1) / 2) * 2);
  NSInteger inH = MAX(96, ((origH + 1) / 2) * 2);
  if (inW > 960 || inH > 540) return NULL;

  NSInteger revision = [cfgCls respondsToSelector:@selector(defaultRevision)]
      ? [(id<VTHQSRConfigProto>)cfgCls defaultRevision]
      : 1;
  // inputType = 2 (.image), qualityPrioritization = 1 (.normal)
  id<VTHQSRConfigProto> cfg = [(id<VTHQSRConfigProto>)[cfgCls alloc] initWithFrameWidth:inW
                                                                            frameHeight:inH
                                                                            scaleFactor:4
                                                                              inputType:2
                                                                     usePrecomputedFlow:NO
                                                                  qualityPrioritization:1
                                                                               revision:revision];
  if (!cfg || [cfg configurationModelStatus] != 2) {
    return NULL;
  }

  id<VTFrameProcProto> proc = [[procCls alloc] init];
  NSError *startErr = nil;
  if (![proc startSessionWithConfiguration:cfg error:&startErr]) {
    if (outError) *outError = startErr ? startErr.localizedDescription : @"vt_hqsr_start_failed";
    return NULL;
  }

  CVPixelBufferRef srcPB = createResolvedPixelBuffer(inW, inH, cfg.sourcePixelBufferAttributes);
  CVPixelBufferRef dstPB = createResolvedPixelBuffer(inW * 4, inH * 4, cfg.destinationPixelBufferAttributes);
  if (!srcPB || !dstPB) {
    if (srcPB) CVPixelBufferRelease(srcPB);
    if (dstPB) CVPixelBufferRelease(dstPB);
    [proc endSession];
    return NULL;
  }

  CIImage *composed = padTileByClamping(tile, inW, inH);
  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
  [ciContext render:composed toCVPixelBuffer:srcPB bounds:CGRectMake(0, 0, inW, inH) colorSpace:cs];
  CGColorSpaceRelease(cs);

  CMTime pts = CMTimeMake(0, 30);
  id srcFrame = [(id<VTFPFrameProto>)[frameCls alloc] initWithBuffer:srcPB presentationTimeStamp:pts];
  id dstFrame = [(id<VTFPFrameProto>)[frameCls alloc] initWithBuffer:dstPB presentationTimeStamp:pts];
  // submissionMode = 1 (.random)
  id params = (srcFrame && dstFrame)
      ? [(id<VTHQSRParamsProto>)[paramsCls alloc] initWithSourceFrame:srcFrame
                                                        previousFrame:nil
                                                  previousOutputFrame:nil
                                                          opticalFlow:nil
                                                       submissionMode:1
                                                     destinationFrame:dstFrame]
      : nil;
  if (!params) {
    CVPixelBufferRelease(srcPB);
    CVPixelBufferRelease(dstPB);
    [proc endSession];
    return NULL;
  }

  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  __block NSError *procErr = nil;
  [proc processWithParameters:params completionHandler:^(__unused id completedParams, NSError * _Nullable err) {
    procErr = err;
    dispatch_semaphore_signal(sem);
  }];
  dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);

  CVPixelBufferRelease(srcPB);
  [proc endSession];

  if (procErr) {
    if (outError) *outError = procErr.localizedDescription ?: @"vt_hqsr_process_failed";
    CVPixelBufferRelease(dstPB);
    return NULL;
  }

  if (outInW) *outInW = inW;
  if (outInH) *outInH = inH;
  return dstPB;
}

static NSArray<NSDictionary *> *processTileWithSR(
    CGImageRef tile,
    CIContext *ciContext,
    Class configCls,
    Class paramsCls,
    Class frameCls,
    Class procCls,
    NSString *preferredScale,
    BOOL allowHQFallback,
    double tileOriginX,
    double tileOriginY,
    double tileNormW,
    double tileNormH,
    NSString **outError) {
  NSInteger origW = (NSInteger)CGImageGetWidth(tile);
  NSInteger origH = (NSInteger)CGImageGetHeight(tile);
  float usedScale = 0.0f;
  NSInteger inW = 0, inH = 0;
  CVPixelBufferRef dstPB = upscaleTilePixelBufferWithLLSR(
      tile, ciContext, configCls, paramsCls, frameCls, procCls,
      preferredScale, &usedScale, &inW, &inH, outError);
  if (!dstPB) {
    return @[];
  }

  double mapScaleX = (double)inW / (double)origW;
  double mapScaleY = (double)inH / (double)origH;
  NSMutableArray<NSDictionary *> *merged = [NSMutableArray array];
  NSArray<NSDictionary *> *baseObs = recognizeVisionOnPixelBuffer(
      dstPB, mapScaleX, mapScaleY, tileOriginX, tileOriginY, tileNormW, tileNormH, outError);
  mergeObservations(merged, baseObs);

  // Night / low-contrast dual-pass OCR when base pass did not reach a high-confidence plate-length read.
  if (!hasStrongPlateLikeText(merged)) {
    CVPixelBufferRef enhancedPB = renderEnhancedPixelBuffer(dstPB, ciContext, YES, 0.55f);
    if (enhancedPB) {
      NSString *enhErr = nil;
      NSArray<NSDictionary *> *enhObs = recognizeVisionOnPixelBuffer(
          enhancedPB, mapScaleX, mapScaleY, tileOriginX, tileOriginY, tileNormW, tileNormH, &enhErr);
      mergeObservations(merged, enhObs);
      CVPixelBufferRelease(enhancedPB);
    }
  }
  CVPixelBufferRelease(dstPB);

  // Compact single-region HQ 4x fallback when LLSR did not recover alphanumeric plate text.
  if (allowHQFallback && origW <= 360 && origH <= 240 && !hasCandidateAlnumText(merged)) {
    NSInteger hqInW = 0, hqInH = 0;
    NSString *hqErr = nil;
    CVPixelBufferRef hqPB = upscaleTilePixelBufferWithHQSR(tile, ciContext, &hqInW, &hqInH, &hqErr);
    if (hqPB) {
      double hqMapX = (double)hqInW / (double)origW;
      double hqMapY = (double)hqInH / (double)origH;
      NSArray<NSDictionary *> *hqObs = recognizeVisionOnPixelBuffer(
          hqPB, hqMapX, hqMapY, tileOriginX, tileOriginY, tileNormW, tileNormH, NULL);
      mergeObservations(merged, hqObs);
      if (!hasStrongPlateLikeText(merged)) {
        CVPixelBufferRef hqEnhPB = renderEnhancedPixelBuffer(hqPB, ciContext, YES, 0.55f);
        if (hqEnhPB) {
          NSArray<NSDictionary *> *hqEnhObs = recognizeVisionOnPixelBuffer(
              hqEnhPB, hqMapX, hqMapY, tileOriginX, tileOriginY, tileNormW, tileNormH, NULL);
          mergeObservations(merged, hqEnhObs);
          CVPixelBufferRelease(hqEnhPB);
        }
      }
      CVPixelBufferRelease(hqPB);
    }
  }

  return merged;
}

static BOOL writeCIImageToPath(CIImage *image, CIContext *ciContext, NSString *outputPath) {
  CGRect extent = image.extent;
  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
  CGImageRef rendered = [ciContext createCGImage:image fromRect:extent format:kCIFormatRGBA8 colorSpace:cs];
  CGColorSpaceRelease(cs);
  if (!rendered) return NO;

  BOOL isPng = [[[outputPath pathExtension] lowercaseString] isEqualToString:@"png"];
  CFStringRef uti = isPng ? CFSTR("public.png") : CFSTR("public.jpeg");
  NSURL *outURL = [NSURL fileURLWithPath:outputPath];
  CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)outURL, uti, 1, NULL);
  if (!dest) {
    CGImageRelease(rendered);
    return NO;
  }
  NSDictionary *props = isPng ? @{} : @{(__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @0.92};
  CGImageDestinationAddImage(dest, rendered, (__bridge CFDictionaryRef)props);
  BOOL ok = CGImageDestinationFinalize(dest);
  CFRelease(dest);
  CGImageRelease(rendered);
  return ok;
}

static CGImageRef upscaleImageWithTiled4xLLSR(
    CGImageRef target,
    CIContext *ciContext,
    Class configCls,
    Class paramsCls,
    Class frameCls,
    Class procCls,
    NSString **outBackend) {
  NSInteger origW = (NSInteger)CGImageGetWidth(target);
  NSInteger origH = (NSInteger)CGImageGetHeight(target);
  if (origW < 2 || origH < 2) return NULL;

  // Keep 4x output within 4K (3840x2160) by proportionally capping oversized working inputs to 960x540.
  const NSInteger maxWorkW = 960;
  const NSInteger maxWorkH = 540;
  CGImageRef workImg = NULL;
  if (origW > maxWorkW || origH > maxWorkH) {
    double ratio = fmin((double)maxWorkW / (double)origW, (double)maxWorkH / (double)origH);
    NSInteger w = MAX(2, ((NSInteger)floor((double)origW * ratio) / 2) * 2);
    NSInteger h = MAX(2, ((NSInteger)floor((double)origH * ratio) / 2) * 2);
    workImg = createResizedCGImage(target, w, h, ciContext);
  } else {
    workImg = CGImageRetain(target);
  }
  if (!workImg) return NULL;

  NSInteger workW = (NSInteger)CGImageGetWidth(workImg);
  NSInteger workH = (NSInteger)CGImageGetHeight(workImg);
  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();

  // Single-tile fast path for compact crops (<= 480x360) where native LLSR supports 4.0x directly.
  if (workW <= 480 && workH <= 360) {
    float llScale = 0.0f;
    NSInteger llInW = 0, llInH = 0;
    NSString *llErr = nil;
    CVPixelBufferRef llPB = upscaleTilePixelBufferWithLLSR(
        workImg, ciContext, configCls, paramsCls, frameCls, procCls,
        @"4", &llScale, &llInW, &llInH, &llErr);
    CGImageRelease(workImg);
    if (!llPB || llScale < 3.9f) {
      if (llPB) CVPixelBufferRelease(llPB);
      CGColorSpaceRelease(cs);
      return NULL;
    }
    NSInteger outW = MIN((NSInteger)CVPixelBufferGetWidth(llPB), workW * 4);
    NSInteger outH = MIN((NSInteger)CVPixelBufferGetHeight(llPB), workH * 4);
    CIImage *srCI = [[CIImage imageWithCVPixelBuffer:llPB] imageByCroppingToRect:CGRectMake(0, 0, outW, outH)];
    CGImageRef snap = [ciContext createCGImage:srCI fromRect:srCI.extent format:kCIFormatRGBA8 colorSpace:cs];
    CGColorSpaceRelease(cs);
    CVPixelBufferRelease(llPB);
    if (snap && outBackend) *outBackend = @"videotoolbox-ll-sr";
    return snap;
  }

  // Overlapping tiled 4x LLSR (480x360 tiles, 32px overlap) stitched along overlap midlines.
  const NSInteger maxTileW = 480;
  const NSInteger maxTileH = 360;
  const NSInteger overlap = 32;
  NSInteger cols = (workW <= maxTileW) ? 1 : MAX(2, (NSInteger)ceil((double)(workW - overlap) / (double)(maxTileW - overlap)));
  NSInteger rows = (workH <= maxTileH) ? 1 : MAX(2, (NSInteger)ceil((double)(workH - overlap) / (double)(maxTileH - overlap)));

  NSInteger *tx = (NSInteger *)calloc((size_t)cols, sizeof(NSInteger));
  NSInteger *tw = (NSInteger *)calloc((size_t)cols, sizeof(NSInteger));
  NSInteger *ty = (NSInteger *)calloc((size_t)rows, sizeof(NSInteger));
  NSInteger *th = (NSInteger *)calloc((size_t)rows, sizeof(NSInteger));
  if (!tx || !tw || !ty || !th) {
    free(tx); free(tw); free(ty); free(th);
    CGImageRelease(workImg);
    CGColorSpaceRelease(cs);
    return NULL;
  }

  for (NSInteger c = 0; c < cols; c++) {
    if (cols == 1) {
      tx[c] = 0;
      tw[c] = workW;
    } else {
      tx[c] = (c == cols - 1)
          ? MAX(0, workW - maxTileW)
          : (NSInteger)llround((double)c * (double)(workW - maxTileW) / (double)(cols - 1));
      tw[c] = MIN(maxTileW, workW - tx[c]);
    }
  }
  for (NSInteger r = 0; r < rows; r++) {
    if (rows == 1) {
      ty[r] = 0;
      th[r] = workH;
    } else {
      ty[r] = (r == rows - 1)
          ? MAX(0, workH - maxTileH)
          : (NSInteger)llround((double)r * (double)(workH - maxTileH) / (double)(rows - 1));
      th[r] = MIN(maxTileH, workH - ty[r]);
    }
  }

  NSInteger canvasW = workW * 4;
  NSInteger canvasH = workH * 4;
  CGContextRef canvas = CGBitmapContextCreate(
      NULL,
      (size_t)canvasW,
      (size_t)canvasH,
      8,
      (size_t)canvasW * 4,
      cs,
      (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
  if (!canvas) {
    free(tx); free(tw); free(ty); free(th);
    CGImageRelease(workImg);
    CGColorSpaceRelease(cs);
    return NULL;
  }

  BOOL allOk = YES;
  for (NSInteger r = 0; r < rows && allOk; r++) {
    NSInteger keepStartY = (r == 0) ? 0 : ((ty[r - 1] + th[r - 1]) + ty[r]) / 2;
    NSInteger keepEndY = (r == rows - 1) ? workH : ((ty[r] + th[r]) + ty[r + 1]) / 2;
    NSInteger localT = keepStartY - ty[r];
    NSInteger localB = keepEndY - ty[r];
    NSInteger localH = localB - localT;

    for (NSInteger c = 0; c < cols && allOk; c++) {
      @autoreleasepool {
        NSInteger keepStartX = (c == 0) ? 0 : ((tx[c - 1] + tw[c - 1]) + tx[c]) / 2;
        NSInteger keepEndX = (c == cols - 1) ? workW : ((tx[c] + tw[c]) + tx[c + 1]) / 2;
        NSInteger localL = keepStartX - tx[c];
        NSInteger localW = keepEndX - keepStartX;

        // CGImageCreateWithImageInRect uses top-left origin.
        CGImageRef tile = CGImageCreateWithImageInRect(workImg, CGRectMake(tx[c], ty[r], tw[c], th[r]));
        if (!tile) {
          allOk = NO;
          break;
        }
        float llScale = 0.0f;
        NSInteger llInW = 0, llInH = 0;
        NSString *llErr = nil;
        CVPixelBufferRef llPB = upscaleTilePixelBufferWithLLSR(
            tile, ciContext, configCls, paramsCls, frameCls, procCls,
            @"4", &llScale, &llInW, &llInH, &llErr);
        CGImageRelease(tile);
        if (!llPB || llScale < 3.9f) {
          if (llPB) CVPixelBufferRelease(llPB);
          allOk = NO;
          break;
        }

        // CIImage and CGBitmapContext use bottom-left origin; padTileByClamping preserves orig content at (0,0).
        double ciX = (double)(localL * 4);
        double ciY = (double)((th[r] - localB) * 4);
        double ciW = (double)(localW * 4);
        double ciH = (double)(localH * 4);
        CGRect cropRect = CGRectMake(ciX, ciY, ciW, ciH);
        CIImage *tileCI = [[CIImage imageWithCVPixelBuffer:llPB] imageByCroppingToRect:cropRect];
        CGImageRef piece = [ciContext createCGImage:tileCI fromRect:cropRect format:kCIFormatRGBA8 colorSpace:cs];
        CVPixelBufferRelease(llPB);
        if (!piece) {
          allOk = NO;
          break;
        }

        double destX = (double)(keepStartX * 4);
        double destY = (double)((workH - keepEndY) * 4);
        CGContextDrawImage(canvas, CGRectMake(destX, destY, ciW, ciH), piece);
        CGImageRelease(piece);
      }
    }
  }

  CGImageRef stitched = allOk ? CGBitmapContextCreateImage(canvas) : NULL;
  CGContextRelease(canvas);
  free(tx); free(tw); free(ty); free(th);
  CGImageRelease(workImg);
  CGColorSpaceRelease(cs);
  if (stitched && outBackend) *outBackend = @"videotoolbox-ll-sr";
  return stitched;
}

static int runUpscaleImageMode(
    NSString *inputPath,
    NSString *outputPath,
    NSString *cropSpec,
    NSString *darkMode,
    NSString *quality,
    NSString *preferredScale,
    BOOL llSupported,
    Class configCls,
    Class paramsCls,
    Class frameCls,
    Class procCls) {
  if (!inputPath.length || !outputPath.length) {
    NSDictionary *err = @{@"ok": @NO, @"error": @"missing_input_or_output"};
    NSData *json = [NSJSONSerialization dataWithJSONObject:err options:0 error:nil];
    if (json) [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
    return 1;
  }

  CGImageRef full = loadCGImageFromPath(inputPath);
  if (!full) {
    NSDictionary *err = @{@"ok": @NO, @"error": @"image_unreadable"};
    NSData *json = [NSJSONSerialization dataWithJSONObject:err options:0 error:nil];
    if (json) [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
    return 1;
  }

  NSInteger fullW = (NSInteger)CGImageGetWidth(full);
  NSInteger fullH = (NSInteger)CGImageGetHeight(full);
  CGImageRef target = CGImageRetain(full);

  if (cropSpec.length > 0) {
    NSArray<NSString *> *parts = [cropSpec componentsSeparatedByString:@","];
    if (parts.count == 4) {
      double cx = fmax(0.0, fmin(1.0, [parts[0] doubleValue]));
      double cy = fmax(0.0, fmin(1.0, [parts[1] doubleValue]));
      double cw = fmax(0.0001, fmin(1.0 - cx, [parts[2] doubleValue]));
      double ch = fmax(0.0001, fmin(1.0 - cy, [parts[3] doubleValue]));
      NSInteger px = MIN(fullW - 2, (NSInteger)floor(cx * (double)fullW));
      NSInteger py = MIN(fullH - 2, (NSInteger)floor(cy * (double)fullH));
      NSInteger pw = MIN(fullW - px, MAX(2, (NSInteger)floor(cw * (double)fullW)));
      NSInteger ph = MIN(fullH - py, MAX(2, (NSInteger)floor(ch * (double)fullH)));
      CGImageRef cropped = CGImageCreateWithImageInRect(full, CGRectMake(px, py, pw, ph));
      if (cropped) {
        CGImageRelease(target);
        target = cropped;
      }
    }
  }
  CGImageRelease(full);

  NSInteger origW = (NSInteger)CGImageGetWidth(target);
  NSInteger origH = (NSInteger)CGImageGetHeight(target);
  double luminance = computeAverageLuminance(target);
  BOOL enhanceDark = [darkMode isEqualToString:@"1"]
      ? YES
      : ([darkMode isEqualToString:@"0"] ? NO : (luminance < 0.24));
  CIContext *ciContext = [CIContext contextWithOptions:@{kCIContextUseSoftwareRenderer: @NO}];

  NSString *backend = @"coreimage-lanczos";
  double scale = 4.0;
  CIImage *resultCI = nil;

  BOOL wantHQ = [quality isEqualToString:@"hq"];
  BOOL want2x = [preferredScale isEqualToString:@"2"];
  BOOL want15x = [preferredScale isEqualToString:@"1.5"];
  double requestedScale = want2x ? 2.0 : (want15x ? 1.5 : 4.0);

  // HQ 4x path now supports up to 960x540 -> 3840x2160 directly.
  if (wantHQ && !want2x && !want15x && origW <= 960 && origH <= 540) {
    NSInteger hqInW = 0, hqInH = 0;
    NSString *hqErr = nil;
    CVPixelBufferRef hqPB = upscaleTilePixelBufferWithHQSR(target, ciContext, &hqInW, &hqInH, &hqErr);
    if (hqPB) {
      backend = @"videotoolbox-hq-sr";
      NSInteger outW = MIN((NSInteger)CVPixelBufferGetWidth(hqPB), origW * 4);
      NSInteger outH = MIN((NSInteger)CVPixelBufferGetHeight(hqPB), origH * 4);
      CIImage *srCI = [[CIImage imageWithCVPixelBuffer:hqPB] imageByCroppingToRect:CGRectMake(0, 0, outW, outH)];
      CIImage *filtered = applyEnhancementFilters(srCI, enhanceDark, enhanceDark ? 0.50f : 0.30f);
      // Retain backing via CGImage render before releasing CVPixelBuffer.
      CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
      CGImageRef snap = [ciContext createCGImage:filtered fromRect:filtered.extent format:kCIFormatRGBA8 colorSpace:cs];
      CGColorSpaceRelease(cs);
      CVPixelBufferRelease(hqPB);
      if (snap) {
        resultCI = [CIImage imageWithCGImage:snap];
        scale = (double)outW / (double)MAX(1, origW);
        CGImageRelease(snap);
      }
    }
  }

  // Primary tiled 4x Low-Latency SR path (covers <= 960x540 at true 4x, capped at 3840x2160 above).
  if (!resultCI && llSupported && !want2x && !want15x) {
    NSString *tiledBackend = nil;
    CGImageRef tiledCG = upscaleImageWithTiled4xLLSR(
        target, ciContext, configCls, paramsCls, frameCls, procCls, &tiledBackend);
    if (tiledCG) {
      backend = tiledBackend ?: @"videotoolbox-ll-sr";
      CIImage *srCI = [CIImage imageWithCGImage:tiledCG];
      CIImage *filtered = applyEnhancementFilters(srCI, enhanceDark, enhanceDark ? 0.50f : 0.30f);
      CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
      CGImageRef snap = [ciContext createCGImage:filtered fromRect:filtered.extent format:kCIFormatRGBA8 colorSpace:cs];
      CGColorSpaceRelease(cs);
      CGImageRelease(tiledCG);
      if (snap) {
        resultCI = [CIImage imageWithCGImage:snap];
        scale = (double)CGImageGetWidth(snap) / (double)MAX(1, origW);
        CGImageRelease(snap);
      }
    }
  }

  // Explicit 2x / 1.5x LLSR path.
  if (!resultCI && llSupported && (want2x || want15x) && origW <= 1280 && origH <= 720) {
    float llScale = 0.0f;
    NSInteger llInW = 0, llInH = 0;
    NSString *llErr = nil;
    CVPixelBufferRef llPB = upscaleTilePixelBufferWithLLSR(
        target, ciContext, configCls, paramsCls, frameCls, procCls,
        preferredScale, &llScale, &llInW, &llInH, &llErr);
    if (llPB) {
      backend = @"videotoolbox-ll-sr";
      NSInteger outW = MIN((NSInteger)CVPixelBufferGetWidth(llPB), (NSInteger)llround((double)origW * (double)llScale));
      NSInteger outH = MIN((NSInteger)CVPixelBufferGetHeight(llPB), (NSInteger)llround((double)origH * (double)llScale));
      CIImage *srCI = [[CIImage imageWithCVPixelBuffer:llPB] imageByCroppingToRect:CGRectMake(0, 0, outW, outH)];
      CIImage *filtered = applyEnhancementFilters(srCI, enhanceDark, enhanceDark ? 0.50f : 0.30f);
      CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
      CGImageRef snap = [ciContext createCGImage:filtered fromRect:filtered.extent format:kCIFormatRGBA8 colorSpace:cs];
      CGColorSpaceRelease(cs);
      CVPixelBufferRelease(llPB);
      if (snap) {
        resultCI = [CIImage imageWithCGImage:snap];
        scale = (double)outW / (double)MAX(1, origW);
        CGImageRelease(snap);
      }
    }
  }

  if (!resultCI) {
    backend = @"coreimage-lanczos";
    double maxScaleBy4K = fmin(3840.0 / (double)MAX(1, origW), 2160.0 / (double)MAX(1, origH));
    scale = fmax(1.0, fmin(requestedScale, maxScaleBy4K));
    CIImage *srcCI = [CIImage imageWithCGImage:target];
    if (scale > 1.01) {
      CIFilter *lanczos = [CIFilter filterWithName:@"CILanczosScaleTransform"];
      if (lanczos) {
        [lanczos setValue:srcCI forKey:kCIInputImageKey];
        [lanczos setValue:@(scale) forKey:kCIInputScaleKey];
        [lanczos setValue:@1.0 forKey:kCIInputAspectRatioKey];
        if (lanczos.outputImage) srcCI = lanczos.outputImage;
      }
    }
    NSInteger outW = MAX(2, (NSInteger)llround((double)origW * scale));
    NSInteger outH = MAX(2, (NSInteger)llround((double)origH * scale));
    resultCI = applyEnhancementFilters([srcCI imageByCroppingToRect:CGRectMake(0, 0, outW, outH)], enhanceDark, enhanceDark ? 0.55f : 0.35f);
  }

  CGImageRelease(target);
  NSInteger finalW = MAX(1, (NSInteger)llround(resultCI.extent.size.width));
  NSInteger finalH = MAX(1, (NSInteger)llround(resultCI.extent.size.height));
  double roundedScale = round(((double)finalW / (double)MAX(1, origW)) * 100.0) / 100.0;
  double roundedLum = round(luminance * 1000.0) / 1000.0;
  BOOL wrote = writeCIImageToPath(resultCI, ciContext, outputPath);

  NSDictionary *payload = @{
    @"ok": @(wrote),
    @"backend": backend,
    @"scale": @(roundedScale),
    @"inputWidth": @(origW),
    @"inputHeight": @(origH),
    @"outputWidth": @(finalW),
    @"outputHeight": @(finalH),
    @"darkEnhanced": @(enhanceDark),
    @"luminance": @(roundedLum),
  };
  NSData *json = [NSJSONSerialization dataWithJSONObject:payload options:NSJSONWritingWithoutEscapingSlashes error:nil];
  if (json) [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
  return wrote ? 0 : 1;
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

  BOOL prefer4xTiled = [preferredScale isEqualToString:@"4"] ||
      ([preferredScale isEqualToString:@"auto"] && fullW <= 960 && fullH <= 540);
  NSString *effectiveScale = prefer4xTiled ? @"4" : preferredScale;

  // Determine whether the whole image fits directly in Low-Latency SR (4x <= 480x360, 2x <= 960x720, 1.5x <= 1280x720)
  NSInteger paddedW = MAX(96, ((fullW + 1) / 2) * 2);
  NSInteger paddedH = MAX(96, ((fullH + 1) / 2) * 2);
  BOOL directFits = prefer4xTiled
      ? (paddedW <= 480 && paddedH <= 360)
      : (pickScaleFactor(configCls, paddedW, paddedH, effectiveScale) > 0.0f);

  if (directFits) {
    NSArray<NSDictionary *> *obs = processTileWithSR(
        full, ciContext, configCls, paramsCls, frameCls, procCls, effectiveScale, YES,
        0.0, 0.0, 1.0, 1.0, &lastError);
    mergeObservations(allObs, obs);
  } else {
    // Use 480x360 overlapping tiles for 4x OCR so crops > 480x360 still receive native 4x LLSR.
    const NSInteger maxTileW = prefer4xTiled ? 480 : 960;
    const NSInteger maxTileH = prefer4xTiled ? 360 : 720;
    const NSInteger overlap = prefer4xTiled ? 48 : 64;
    NSInteger cols = (fullW <= maxTileW) ? 1 : MAX(2, (NSInteger)ceil((double)(fullW - overlap) / (double)(maxTileW - overlap)));
    NSInteger rows = (fullH <= maxTileH) ? 1 : MAX(2, (NSInteger)ceil((double)(fullH - overlap) / (double)(maxTileH - overlap)));

    for (NSInteger r = 0; r < rows; r++) {
      NSInteger ty = (rows == 1) ? 0 : (r == rows - 1)
          ? MAX(0, fullH - maxTileH)
          : (NSInteger)llround((double)r * (double)(fullH - maxTileH) / (double)(rows - 1));
      NSInteger th = MIN(maxTileH, fullH - ty);
      for (NSInteger c = 0; c < cols; c++) {
        @autoreleasepool {
          NSInteger tx = (cols == 1) ? 0 : (c == cols - 1)
              ? MAX(0, fullW - maxTileW)
              : (NSInteger)llround((double)c * (double)(fullW - maxTileW) / (double)(cols - 1));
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
              tile, ciContext, configCls, paramsCls, frameCls, procCls, effectiveScale, NO,
              tileOriginX, tileOriginY, tileNormW, tileNormH, &tileErr);
          mergeObservations(allObs, obs);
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
    BOOL scaleExplicit = NO;
    NSString *upscaleInput = nil;
    NSString *upscaleOutput = nil;
    NSString *cropSpec = nil;
    NSString *darkMode = @"auto";
    NSString *quality = @"fast";
    NSMutableArray<NSString *> *paths = [NSMutableArray array];

    for (int i = 1; i < argc; i++) {
      NSString *arg = [NSString stringWithUTF8String:argv[i]];
      if ([arg isEqualToString:@"--check"]) {
        checkOnly = YES;
      } else if ([arg isEqualToString:@"--scale"] && i + 1 < argc) {
        preferredScale = [NSString stringWithUTF8String:argv[++i]];
        scaleExplicit = YES;
      } else if ([arg isEqualToString:@"--upscale-image"] && i + 1 < argc) {
        upscaleInput = [NSString stringWithUTF8String:argv[++i]];
      } else if ([arg isEqualToString:@"--output"] && i + 1 < argc) {
        upscaleOutput = [NSString stringWithUTF8String:argv[++i]];
      } else if ([arg isEqualToString:@"--crop"] && i + 1 < argc) {
        cropSpec = [NSString stringWithUTF8String:argv[++i]];
      } else if ([arg isEqualToString:@"--dark"] && i + 1 < argc) {
        NSString *rawDark = [NSString stringWithUTF8String:argv[++i]];
        darkMode = ([rawDark isEqualToString:@"1"] || [rawDark isEqualToString:@"0"]) ? rawDark : @"auto";
      } else if ([arg isEqualToString:@"--quality"] && i + 1 < argc) {
        quality = [NSString stringWithUTF8String:argv[++i]];
      } else {
        [paths addObject:arg];
      }
    }

    if (checkOnly) {
      NSArray<NSNumber *> *compactScales = available
          ? [(id<VTLLSRConfigProto>)configCls supportedScaleFactorsForFrameWidth:320 frameHeight:180]
          : @[];
      Class hqCfgCls = Nil;
      BOOL hqReady = NO;
      if (hasHighQualitySR(&hqCfgCls, NULL, NULL, NULL)) {
        NSInteger rev = [hqCfgCls respondsToSelector:@selector(defaultRevision)]
            ? [(id<VTHQSRConfigProto>)hqCfgCls defaultRevision]
            : 1;
        id<VTHQSRConfigProto> hqProbe = [(id<VTHQSRConfigProto>)[hqCfgCls alloc] initWithFrameWidth:320
                                                                                        frameHeight:180
                                                                                        scaleFactor:4
                                                                                          inputType:2
                                                                                 usePrecomputedFlow:NO
                                                                              qualityPrioritization:1
                                                                                           revision:rev];
        hqReady = (hqProbe != nil && [hqProbe configurationModelStatus] == 2);
      }
      NSDictionary *info = @{
        @"supported": @(available),
        @"scales": compactScales ?: @[],
        @"hq4xReady": @(hqReady),
      };
      NSData *json = [NSJSONSerialization dataWithJSONObject:info options:0 error:nil];
      if (json) [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
      return available ? 0 : 1;
    }

    if (upscaleInput != nil) {
      NSString *upscaleScale = scaleExplicit ? preferredScale : @"4";
      return runUpscaleImageMode(
          upscaleInput, upscaleOutput, cropSpec, darkMode, quality, upscaleScale,
          available, configCls, paramsCls, frameCls, procCls);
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
