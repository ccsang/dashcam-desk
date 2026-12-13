//go:build darwin && cgo

#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <math.h>
#import "native_player.h"

extern void evidenceNativePlayerChanged(uintptr_t callback);

@interface EvidencePlaybackView : NSView
@end

@implementation EvidencePlaybackView
- (NSView *)hitTest:(NSPoint)point {
    return nil;
}
@end

@interface EvidenceNativePlayer : NSObject
@property(nonatomic, strong) EvidencePlaybackView *view;
@property(nonatomic, strong) AVPlayer *player;
@property(nonatomic, strong) AVPlayerLayer *layer;
@property(nonatomic, strong) AVPlayerItemVideoOutput *videoOutput;
@property(nonatomic) BOOL wantsPlay;
@property(nonatomic) BOOL seeking;
@property(nonatomic) BOOL seekFailed;
@property(nonatomic) BOOL ended;
@property(nonatomic) BOOL layoutVisible;
@property(nonatomic) BOOL presentedInitialFrame;
@property(nonatomic) BOOL seekPending;
@property(nonatomic) double seekSeconds;
@property(nonatomic) uint64_t seekID;
@property(nonatomic) uintptr_t callback;
@property(nonatomic, strong) id endObserver;
@property(nonatomic, strong) id timeObserver;
@end

static void *EvidencePlayerObservation = &EvidencePlayerObservation;
static NSArray<NSString *> *evidencePlayerKeys(void) {
    return @[@"currentItem.status", @"status", @"timeControlStatus"];
}

@implementation EvidenceNativePlayer
- (void)updatePlayback {
    if (self.wantsPlay && !self.seeking && !self.ended && !self.seekFailed) {
        [self.player play];
    } else {
        [self.player pause];
    }
}

- (void)updateVisibility {
    if (self.layer.readyForDisplay && !self.seeking && self.player.currentItem.status == AVPlayerItemStatusReadyToPlay) {
        self.presentedInitialFrame = YES;
    }
    self.view.hidden = !self.layoutVisible || !self.layer.readyForDisplay || (!self.presentedInitialFrame && self.seeking);
}

- (void)publish {
    if (!self.callback) return;
    [self updateVisibility];
    evidenceNativePlayerChanged(self.callback);
}

- (void)startPendingSeek {
    if (!self.seekPending || self.player.currentItem.status != AVPlayerItemStatusReadyToPlay) return;
    self.seekPending = NO;
    uint64_t seekID = self.seekID;
    __weak EvidenceNativePlayer *weakSelf = self;
    [self.player seekToTime:CMTimeMakeWithSeconds(self.seekSeconds, 1000000)
            toleranceBefore:kCMTimeZero
             toleranceAfter:kCMTimeZero
          completionHandler:^(BOOL finished) {
        dispatch_async(dispatch_get_main_queue(), ^{
            EvidenceNativePlayer *native = weakSelf;
            if (!native.callback || native.seekID != seekID) return;
            native.seeking = NO;
            native.seekFailed = !finished;
            [native updatePlayback];
            [native publish];
        });
    }];
}

- (void)seek:(double)seconds identifier:(uint64_t)seekID {
    BOOL initialZero = self.seekID == 0 && seconds == 0 &&
        CMTimeCompare(self.player.currentTime, kCMTimeZero) == 0;
    self.seekID = seekID;
    self.ended = NO;
    self.seekFailed = NO;
    if (initialZero) return;
    self.seeking = YES;
    self.seekPending = YES;
    self.seekSeconds = seconds;
    [self updatePlayback];
    [self updateVisibility];
    [self startPendingSeek];
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object
                        change:(NSDictionary *)change context:(void *)context {
    if (context != EvidencePlayerObservation) {
        [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
        return;
    }
    __weak EvidenceNativePlayer *weakSelf = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        EvidenceNativePlayer *native = weakSelf;
        if (!native.callback) return;
        [native startPendingSeek];
        [native publish];
    });
}
@end

void *evidence_native_player_open(uintptr_t handle, const char *path, uintptr_t callback) {
    NSWindow *window = (__bridge NSWindow *)(void *)handle;
    NSView *content = window.contentView;
    NSString *filePath = [NSString stringWithUTF8String:path];
    if (!content || !filePath.isAbsolutePath) return NULL;

    EvidenceNativePlayer *native = [EvidenceNativePlayer new];
    native.callback = callback;
    native.view = [[EvidencePlaybackView alloc] initWithFrame:NSZeroRect];
    native.view.wantsLayer = YES;
    native.view.layer.backgroundColor = NSColor.blackColor.CGColor;
    native.view.layer.masksToBounds = YES;
    native.view.hidden = YES;

    NSURL *url = [NSURL fileURLWithPath:filePath isDirectory:NO];
    AVURLAsset *asset = [AVURLAsset URLAssetWithURL:url options:@{
        AVURLAssetReferenceRestrictionsKey: @(AVAssetReferenceRestrictionForbidAll),
        AVURLAssetPreferPreciseDurationAndTimingKey: @YES,
    }];
    AVPlayerItem *item = [AVPlayerItem playerItemWithAsset:asset];
    native.videoOutput = [[AVPlayerItemVideoOutput alloc] initWithPixelBufferAttributes:nil];
    [item addOutput:native.videoOutput];
    native.player = [AVPlayer playerWithPlayerItem:item];
    native.player.automaticallyWaitsToMinimizeStalling = NO;
    native.layer = [AVPlayerLayer playerLayerWithPlayer:native.player];
    native.layer.videoGravity = AVLayerVideoGravityResizeAspect;
    [native.view.layer addSublayer:native.layer];
    [content addSubview:native.view positioned:NSWindowAbove relativeTo:nil];

    for (NSString *key in evidencePlayerKeys()) {
        [native.player addObserver:native forKeyPath:key options:0 context:EvidencePlayerObservation];
    }
    [native.layer addObserver:native forKeyPath:@"readyForDisplay" options:0 context:EvidencePlayerObservation];
    __weak EvidenceNativePlayer *weakNative = native;
    native.endObserver = [NSNotificationCenter.defaultCenter
        addObserverForName:AVPlayerItemDidPlayToEndTimeNotification
                    object:native.player.currentItem queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *notification) {
        EvidenceNativePlayer *player = weakNative;
        if (!player.callback || player.seeking) return;
        player.ended = YES;
        player.wantsPlay = NO;
        [player publish];
    }];
    native.timeObserver = [native.player addPeriodicTimeObserverForInterval:CMTimeMake(1, 20)
        queue:dispatch_get_main_queue() usingBlock:^(CMTime time) {
        EvidenceNativePlayer *player = weakNative;
        if (player.player.timeControlStatus == AVPlayerTimeControlStatusPlaying && !player.seeking) {
            [player publish];
        }
    }];
    return (__bridge_retained void *)native;
}

void evidence_native_player_layout(void *handle, double x, double y, double width, double height,
                                   double videoX, double videoY, double videoWidth, double videoHeight, int visible) {
    EvidenceNativePlayer *native = (__bridge EvidenceNativePlayer *)handle;
    NSView *parent = native.view.superview;
    if (!parent) return;
    NSRect bounds = parent.bounds;
    double bottom = parent.isFlipped ? y : NSHeight(bounds) - y - height;
    NSRect frame = NSMakeRect(NSMinX(bounds) + x, NSMinY(bounds) + bottom, width, height);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    native.view.frame = frame;
    native.layer.frame = CGRectMake(videoX, height - videoY - videoHeight, videoWidth, videoHeight);
    native.layoutVisible = visible != 0;
    [native updateVisibility];
    [CATransaction commit];
}

void evidence_native_player_play(void *handle, int play) {
    EvidenceNativePlayer *native = (__bridge EvidenceNativePlayer *)handle;
    native.wantsPlay = play != 0;
    [native updatePlayback];
}

void evidence_native_player_mute(void *handle, int mute) {
    EvidenceNativePlayer *native = (__bridge EvidenceNativePlayer *)handle;
    native.player.muted = mute != 0;
}

void evidence_native_player_seek(void *handle, double seconds, uint64_t seekID) {
    EvidenceNativePlayer *native = (__bridge EvidenceNativePlayer *)handle;
    [native seek:seconds identifier:seekID];
}

EvidenceNativePlayerState evidence_native_player_state(void *handle) {
    EvidenceNativePlayer *native = (__bridge EvidenceNativePlayer *)handle;
    AVPlayerItem *item = native.player.currentItem;
    double seconds = CMTimeGetSeconds(item.currentTime);
    double duration = CMTimeGetSeconds(item.duration);
    CGSize size = item.presentationSize;
    return (EvidenceNativePlayerState){
        .seconds = isfinite(seconds) ? seconds : 0,
        .duration = isfinite(duration) ? duration : 0,
        .width = size.width,
        .height = size.height,
        .seek_id = native.seekID,
        .ready = item.status == AVPlayerItemStatusReadyToPlay,
        .frame_ready = native.layer.readyForDisplay,
        .failed = native.seekFailed || item.status == AVPlayerItemStatusFailed || native.player.status == AVPlayerStatusFailed,
        .seeking = native.seeking,
        .advancing = native.player.timeControlStatus == AVPlayerTimeControlStatusPlaying,
        .ended = native.ended,
        .visible = !native.view.hidden,
    };
}

double evidence_native_player_presented_time(void *handle) {
    EvidenceNativePlayer *native = (__bridge EvidenceNativePlayer *)handle;
    if (native.seeking || !native.layer.readyForDisplay ||
        native.player.timeControlStatus != AVPlayerTimeControlStatusPaused) return NAN;
    // The seek clock can be just before the next frame's PTS even when both round to the same microsecond.
    CMTime presented = kCMTimeInvalid;
    CVPixelBufferRef frame = [native.videoOutput copyPixelBufferForItemTime:native.player.currentTime
                                                       itemTimeForDisplay:&presented];
    if (!frame) return NAN;
    CVPixelBufferRelease(frame);
    return CMTimeGetSeconds(presented);
}

void evidence_native_player_close(void *handle) {
    if (!handle) return;
    EvidenceNativePlayer *native = (__bridge_transfer EvidenceNativePlayer *)handle;
    native.callback = 0;
    AVPlayerItem *item = native.player.currentItem;
    [NSNotificationCenter.defaultCenter removeObserver:native.endObserver];
    [native.player removeTimeObserver:native.timeObserver];
    for (NSString *key in evidencePlayerKeys()) {
        [native.player removeObserver:native forKeyPath:key context:EvidencePlayerObservation];
    }
    [native.layer removeObserver:native forKeyPath:@"readyForDisplay" context:EvidencePlayerObservation];
    [item cancelPendingSeeks];
    [native.player pause];
    [item removeOutput:native.videoOutput];
    [native.player replaceCurrentItemWithPlayerItem:nil];
    [item.asset cancelLoading];
    native.layer.player = nil;
    [native.layer removeFromSuperlayer];
    [native.view removeFromSuperview];
}
