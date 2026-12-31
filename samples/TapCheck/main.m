#import <UIKit/UIKit.h>
#import <QuartzCore/QuartzCore.h>
#import <math.h>

static UIColor *rgb(unsigned n) {
    return [UIColor colorWithRed:(n >> 16)/255.0 green:((n >> 8)&255)/255.0 blue:(n&255)/255.0 alpha:1];
}

static UIFont *rounded(CGFloat size, UIFontWeight weight) {
    UIFont *font = [UIFont systemFontOfSize:size weight:weight];
    UIFontDescriptor *descriptor = [font.fontDescriptor fontDescriptorWithDesign:UIFontDescriptorSystemDesignRounded];
    return descriptor ? [UIFont fontWithDescriptor:descriptor size:size] : font;
}

static void radial(CGContextRef ctx, CGPoint center, CGFloat radius, UIColor *from, UIColor *to) {
    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
    NSArray *colors = @[(__bridge id)from.CGColor, (__bridge id)to.CGColor];
    CGGradientRef gradient = CGGradientCreateWithColors(space, (__bridge CFArrayRef)colors, NULL);
    CGContextDrawRadialGradient(ctx, gradient, center, 0, center, radius, kCGGradientDrawsAfterEndLocation);
    CGGradientRelease(gradient);
    CGColorSpaceRelease(space);
}

@interface Dial : UIControl
@property(nonatomic) NSUInteger count;
@end

@implementation Dial
- (void)setCount:(NSUInteger)count {
    _count = count;
    self.accessibilityValue = [NSString stringWithFormat:@"%lu %@",(unsigned long)count,count == 1 ? @"tap" : @"taps"];
    [self setNeedsDisplay];
}
- (void)drawRect:(CGRect)rect {
    CGContextRef ctx = UIGraphicsGetCurrentContext();
    CGFloat d = self.bounds.size.width;
    if (d < 1) return;
    CGPoint c = CGPointMake(d/2,d/2);
    CGFloat turn = 2*M_PI;
    CGFloat progress = (_count % 10)/10.0;
    if (_count && !progress) progress = 1;
    UIColor *mint = rgb(0x75f4ce);
    // Each large tick is one tap. The pointer completes a revolution every ten.
    for (int i=0;i<60;i++) {
        CGFloat a = turn*i/60;
        BOOL major = i%6 == 0;
        CGFloat inner = d*(major ? .446 : .466);
        CGFloat outer = d*.486;
        CGContextSetStrokeColorWithColor(ctx, (i < progress*60 || i == 0 ? mint : rgb(major ? 0x91a1b8 : 0x495871)).CGColor);
        CGContextSetLineWidth(ctx, major ? d*.008 : d*.004);
        CGContextSetLineCap(ctx,kCGLineCapRound);
        CGContextMoveToPoint(ctx,c.x+sin(a)*inner,c.y-cos(a)*inner);
        CGContextAddLineToPoint(ctx,c.x+sin(a)*outer,c.y-cos(a)*outer);
        CGContextStrokePath(ctx);
    }
    CGFloat radius = d*.406;
    CGRect circle = CGRectInset(self.bounds,d*.094,d*.094);
    CGContextSaveGState(ctx);
    CGContextAddEllipseInRect(ctx,circle);
    CGContextClip(ctx);
    radial(ctx,CGPointMake(d*.34,d*.21),d*.72,rgb(0x233b4b),rgb(0x101927));
    CGContextRestoreGState(ctx);
    CGContextSetStrokeColorWithColor(ctx,rgb(0x36485a).CGColor);
    CGContextSetLineWidth(ctx,d*.012);
    CGContextStrokeEllipseInRect(ctx,circle);
    CGFloat end = -M_PI_2+turn*progress;
    if (progress>0) {
        CGContextAddArc(ctx,c.x,c.y,radius,-M_PI_2,end,0);
        CGContextSetStrokeColorWithColor(ctx,mint.CGColor);
        CGContextStrokePath(ctx);
    }
    CGPoint pointer = CGPointMake(c.x+cos(end)*radius,c.y+sin(end)*radius);
    radial(ctx,pointer,d*.065,[mint colorWithAlphaComponent:.44],[mint colorWithAlphaComponent:0]);
    [mint setFill];
    CGContextFillEllipseInRect(ctx, CGRectMake(pointer.x-d*.021,pointer.y-d*.021,d*.042,d*.042));
    NSString *value = [NSString stringWithFormat:@"%lu",(unsigned long)_count];
    UIFont *font = rounded(d*.37,UIFontWeightBold);
    CGFloat width = [value sizeWithAttributes:@{NSFontAttributeName:font}].width;
    if (width > d*.65) font = [font fontWithSize:font.pointSize*d*.65/width];
    NSDictionary *attrs = @{NSFontAttributeName:font,NSForegroundColorAttributeName:rgb(0xf6fbff)};
    CGSize size = [value sizeWithAttributes:attrs];
    [value drawAtPoint:CGPointMake(c.x-size.width/2,d*.454-size.height/2) withAttributes:attrs];
    NSString *unit = _count == 1 ? @"TAP" : @"TAPS";
    attrs = @{NSFontAttributeName:rounded(MAX(11,d*.043),UIFontWeightSemibold),
              NSForegroundColorAttributeName:mint,NSKernAttributeName:@(d*.009)};
    size = [unit sizeWithAttributes:attrs];
    [unit drawAtPoint:CGPointMake(c.x-size.width/2,d*.705-size.height/2) withAttributes:attrs];
}
@end

@interface Counter : UIViewController {
    UILabel *heading;
    UIButton *tap, *reset, *undo, *feedback;
    Dial *dial;
    CAGradientLayer *sky;
    NSUInteger beforeReset;
    BOOL haptics;
#if TARGET_OS_SIMULATOR
    UIEdgeInsets previewInsets;
#endif
    UIImpactFeedbackGenerator *impact;
}
@end

@implementation Counter
- (UIButton *)button:(NSString *)title symbol:(NSString *)symbol action:(SEL)action primary:(BOOL)primary {
    UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
    button.backgroundColor = rgb(primary ? 0x75f4ce : 0x1e2a3d);
    button.tintColor = rgb(primary ? 0x062e2b : 0xe3ebfa);
    [button setTitleColor:button.tintColor forState:UIControlStateNormal];
    [button setTitle:title forState:UIControlStateNormal];
    button.titleLabel.font = rounded(primary ? 23 : 16,UIFontWeightBold);
    button.titleLabel.adjustsFontSizeToFitWidth = YES;
    button.titleLabel.minimumScaleFactor = .75;
    UIImageSymbolConfiguration *cfg = [UIImageSymbolConfiguration configurationWithPointSize:primary ? 22 : 16 weight:UIImageSymbolWeightBold];
    [button setImage:[UIImage systemImageNamed:symbol withConfiguration:cfg] forState:UIControlStateNormal];
    button.layer.cornerCurve = kCACornerCurveContinuous;
    [button addTarget:self action:action forControlEvents:UIControlEventTouchUpInside];
    [self.view addSubview:button];
    return button;
}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = rgb(0x0d1421);
    sky = [CAGradientLayer layer];
    sky.colors = @[(__bridge id)rgb(0x12283a).CGColor,(__bridge id)rgb(0x0c1220).CGColor];
    sky.startPoint = CGPointMake(.12,0);
    sky.endPoint = CGPointMake(.8,.93);
    [self.view.layer addSublayer:sky];
    heading = [[UILabel alloc] init];
    heading.text = @"Tap Check";
    heading.font = rounded(27,UIFontWeightBold);
    heading.textColor = UIColor.whiteColor;
    heading.accessibilityTraits = UIAccessibilityTraitHeader;
    [self.view addSubview:heading];
    feedback = [self button:nil symbol:@"waveform" action:@selector(toggleFeedback) primary:NO];
    feedback.layer.cornerRadius = 22;
    impact = [[UIImpactFeedbackGenerator alloc] initWithStyle:UIImpactFeedbackStyleLight];
    haptics = ![NSUserDefaults.standardUserDefaults boolForKey:@"muteHaptics"];
    [self refreshFeedback];
    dial = [[Dial alloc] init];
    dial.opaque = NO;
    dial.contentMode = UIViewContentModeRedraw;
    dial.isAccessibilityElement = YES;
    dial.accessibilityTraits = UIAccessibilityTraitButton;
    dial.accessibilityLabel = @"Counter";
    dial.accessibilityHint = @"Adds one tap";
    [dial addTarget:self action:@selector(increment) forControlEvents:UIControlEventTouchUpInside];
    [self.view addSubview:dial];
    tap = [self button:@"  Add tap" symbol:@"plus" action:@selector(increment) primary:YES];
    tap.accessibilityLabel = @"Add tap";
    undo = [self button:@"  Undo" symbol:@"arrow.uturn.backward" action:@selector(undoTap) primary:NO];
    reset = [self button:@"  Reset" symbol:@"arrow.counterclockwise" action:@selector(clearCount) primary:NO];
    [self showCount:0];
}
- (void)refreshFeedback {
    feedback.tintColor = rgb(haptics ? 0x75f4ce : 0xa0adc5);
    feedback.backgroundColor = rgb(haptics ? 0x1b4248 : 0x1e2a3d);
    feedback.accessibilityLabel = @"Haptic feedback";
    feedback.accessibilityValue = haptics ? @"On" : @"Off";
    NSString *name = haptics ? @"waveform" : @"waveform.slash";
    UIImage *image = [UIImage systemImageNamed:name] ?: [UIImage systemImageNamed:@"minus"];
    [feedback setImage:image forState:UIControlStateNormal];
}
- (void)toggleFeedback {
    haptics = !haptics;
    [NSUserDefaults.standardUserDefaults setBool:!haptics forKey:@"muteHaptics"];
    [self refreshFeedback];
    if (haptics) [impact impactOccurred];
}
- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    CGRect area = self.view.safeAreaLayoutGuide.layoutFrame;
#if TARGET_OS_SIMULATOR
    if (!UIEdgeInsetsEqualToEdgeInsets(previewInsets, UIEdgeInsetsZero))
        area = UIEdgeInsetsInsetRect(self.view.bounds,previewInsets);
#endif
    [self layoutInArea:area];
}
- (void)layoutInArea:(CGRect)area {
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    sky.frame = self.view.bounds;
    [CATransaction commit];
    CGFloat w = area.size.width, h = area.size.height;
    BOOL wide = w > h && w >= 490;
    CGFloat margin = MIN(42,MAX(16,w*.065));
    CGFloat x = area.origin.x + margin;
    CGFloat top = area.origin.y + MIN(16,h*.02);
    CGFloat bottom = CGRectGetMaxY(area) - MIN(34,h*.045);
    heading.frame = CGRectMake(x,top,w-2*margin-48,44);
    feedback.frame = CGRectMake(CGRectGetMaxX(area)-margin-44,top,44,44);
    CGFloat start = top+44;
    CGFloat available = MAX(1,bottom-start);
    CGFloat gap = MIN(18,MAX(10,h*.02));
    CGFloat controlsWidth = wide ? MIN(390,w*.5-margin-24) : MIN(440,w-2*margin);
    CGFloat buttonHeight = MIN(94,MAX(58,available*(wide ? .26 : .132)));
    CGFloat secondary = MIN(64,MAX(46,buttonHeight*.74));
    CGFloat controlsHeight = buttonHeight + gap + secondary;
    CGFloat center = start + available*.5;
    CGFloat controlsX = wide ? CGRectGetMidX(area)+w*.25-controlsWidth*.5 : CGRectGetMidX(area)-controlsWidth*.5;
    CGFloat controlsY = wide ? center-controlsHeight*.5 : bottom-controlsHeight;
    CGFloat dialSpace = wide ? available : controlsY-start;
    CGFloat d = MAX(1,MIN(500,MIN(dialSpace*.93,wide ? w*.45 : w*.88)));
    CGFloat dialX = CGRectGetMidX(area)-(wide ? w*.25 : 0);
    dial.frame = CGRectMake(dialX-d*.5,start+(dialSpace-d)*.5,d,d);
    tap.frame = CGRectMake(controlsX,controlsY,controlsWidth,buttonHeight);
    CGFloat half = (controlsWidth-gap)*.5;
    undo.frame = CGRectMake(controlsX,CGRectGetMaxY(tap.frame)+gap,half,secondary);
    reset.frame = CGRectMake(controlsX+half+gap,CGRectGetMinY(undo.frame),half,secondary);
    tap.layer.cornerRadius = buttonHeight*.34;
    undo.layer.cornerRadius = reset.layer.cornerRadius = secondary*.36;
}
- (void)showCount:(NSUInteger)value {
    dial.count = value;
    undo.enabled = value > 0 || beforeReset > 0;
    reset.enabled = value > 0;
    undo.alpha = undo.enabled ? 1 : .55;
    reset.alpha = reset.enabled ? 1 : .55;
    undo.accessibilityLabel = beforeReset ? @"Undo reset" : @"Undo tap";
    if (haptics && self.view.window) [impact impactOccurred];
}
- (void)increment {
    if (dial.count == NSUIntegerMax) return;
    beforeReset = 0;
    [self showCount:dial.count+1];
}
- (void)clearCount {
    if (!dial.count) return;
    beforeReset = dial.count;
    [self showCount:0];
}
- (void)undoTap {
    if (!undo.enabled) return;
    NSUInteger next = beforeReset ?: dial.count-1;
    beforeReset = 0;
    [self showCount:next];
}
#if TARGET_OS_SIMULATOR
- (BOOL)checkSize:(CGSize)size insets:(UIEdgeInsets)insets file:(NSString *)name {
    previewInsets = insets;
    self.view.frame = (CGRect){CGPointZero, size};
    [self.view layoutIfNeeded];
    CGRect area = UIEdgeInsetsInsetRect(self.view.bounds,insets);
    [self layoutInArea:area];
    NSArray<UIView *> *items = @[heading,feedback,dial,tap,reset,undo];
    for (NSUInteger i=0;i<items.count;i++) {
        CGRect frame = items[i].frame;
        if (!CGRectContainsRect(CGRectInset(area,-1,-1),frame) || frame.size.height < 44) return NO;
        for (NSUInteger j=0;j<i;j++) if (CGRectIntersectsRect(items[j].frame,frame)) return NO;
    }
    if (size.width>size.height && (CGRectGetMaxX(dial.frame)>size.width/2 || CGRectGetMinX(tap.frame)<size.width/2)) return NO;
    if (dial.count != 7) return NO;
    UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat defaultFormat];
    format.scale = 2;
    UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:size format:format];
    NSData *png = [renderer PNGDataWithActions:^(UIGraphicsImageRendererContext *ctx) {
        [self.view.layer renderInContext:ctx.CGContext];
    }];
    return [png writeToFile:[NSHomeDirectory() stringByAppendingPathComponent:name] atomically:YES];
}
- (void)runSmokeTest {
    UIWindow *window = self.view.window;
    if (window) {
        UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithBounds:window.bounds];
        NSData *png = [renderer PNGDataWithActions:^(UIGraphicsImageRendererContext *ctx) {
            [window.layer renderInContext:ctx.CGContext];
        }];
        [png writeToFile:[NSHomeDirectory() stringByAppendingPathComponent:@"Documents/window.png"] atomically:YES];
    }
    if (!window.isKeyWindow || window.hidden || dial.count) return;
    [tap sendActionsForControlEvents:UIControlEventTouchUpInside];
    if (dial.count != 1) return;
    [dial sendActionsForControlEvents:UIControlEventTouchUpInside];
    if (dial.count != 2) return;
    [reset sendActionsForControlEvents:UIControlEventTouchUpInside];
    if (dial.count) return;
    [undo sendActionsForControlEvents:UIControlEventTouchUpInside];
    if (dial.count != 2) return;
    [undo sendActionsForControlEvents:UIControlEventTouchUpInside];
    if (dial.count != 1) return;
    [reset sendActionsForControlEvents:UIControlEventTouchUpInside];
    BOOL previous = haptics;
    [feedback sendActionsForControlEvents:UIControlEventTouchUpInside];
    if (previous==haptics) return;
    [feedback sendActionsForControlEvents:UIControlEventTouchUpInside];
    Counter *sample = [[Counter alloc] init];
    [sample loadViewIfNeeded];
    [sample showCount:7];
    if (![sample checkSize:CGSizeMake(466,678) insets:UIEdgeInsetsMake(60,0,34,0) file:@"Documents/outer.png"]) return;
    if (![sample checkSize:CGSizeMake(890,626) insets:UIEdgeInsetsMake(28,0,24,0) file:@"Documents/inner.png"]) return;
    if (![sample checkSize:CGSizeMake(320,568) insets:UIEdgeInsetsMake(20,0,0,0) file:@"Documents/compact.png"]) return;
    if (![sample checkSize:CGSizeMake(678,466) insets:UIEdgeInsetsMake(0,48,20,48) file:@"Documents/landscape.png"]) return;
    NSString *marker = [NSHomeDirectory() stringByAppendingPathComponent:@"Documents/launch-ok"];
    [@"visible, counted, reset, restored, haptics toggled, four layouts passed" writeToFile:marker atomically:YES encoding:NSUTF8StringEncoding error:nil];
}
#endif
@end
@interface AppDelegate : UIResponder <UIApplicationDelegate>
@end
@implementation AppDelegate
@end

@interface TapSceneDelegate : UIResponder <UIWindowSceneDelegate>
@property(nonatomic, strong) UIWindow *window;
@end

@implementation TapSceneDelegate
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session
      options:(UISceneConnectionOptions *)options {
    self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
    self.window.rootViewController = [[Counter alloc] init];
    [self.window makeKeyAndVisible];
}
#if TARGET_OS_SIMULATOR
- (void)sceneDidBecomeActive:(UIScene *)scene {
    if ([NSProcessInfo.processInfo.arguments containsObject:@"--smoke-test"]) {
        [(Counter *)self.window.rootViewController runSmokeTest];
    }
}
#endif
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        return UIApplicationMain(argc,argv,nil,NSStringFromClass([AppDelegate class]));
    }
}
