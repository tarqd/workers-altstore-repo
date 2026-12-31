#import <UIKit/UIKit.h>
#import <QuartzCore/QuartzCore.h>

static UIColor *rgb(unsigned n) {
    return [UIColor colorWithRed:(n >> 16)/255.0 green:((n >> 8)&255)/255.0 blue:(n&255)/255.0 alpha:1];
}

@interface Counter : UIViewController {
    UILabel *heading, *number, *status, *version;
    UIButton *tap, *reset;
    unsigned long count;
}
@end

@implementation Counter
- (UILabel *)label:(NSString *)text size:(double)size color:(unsigned)color {
    UILabel *label = [[UILabel alloc] init];
    label.text = text;
    label.textAlignment = NSTextAlignmentCenter;
    label.textColor = rgb(color);
    label.font = [UIFont systemFontOfSize:size weight:0.4];
    label.adjustsFontSizeToFitWidth = 1;
    label.minimumScaleFactor = 0.25;
    [self.view addSubview:label];
    return label;
}
- (UIButton *)button:(NSString *)text action:(SEL)action {
    UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
    [button setTitle:text forState:UIControlStateNormal];
    button.titleLabel.font = [UIFont systemFontOfSize:20 weight:0.5];
    [button addTarget:self action:action forControlEvents:UIControlEventTouchUpInside];
    [self.view addSubview:button];
    return button;
}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = rgb(0x171731);
    heading = [self label:@"Tap Check" size:28 color:0xffffff];
    number = [self label:@"0" size:118 color:0xffffff];
    number.font = [UIFont monospacedDigitSystemFontOfSize:118 weight:0.6];
    status = [self label:@"Ready to count" size:17 color:0xc1bcff];
    version = [self label:@"FEATHER PUBLISHER   /   1.0.1" size:12 color:0xa3a2bf];
    tap = [self button:@"Add a tap   +" action:@selector(increment)];
    tap.backgroundColor = rgb(0x83f3da);
    tap.layer.cornerRadius = 20;
    [tap setTitleColor:rgb(0x14213c) forState:UIControlStateNormal];
    reset = [self button:@"Reset" action:@selector(clearCount)];
    [reset setTitleColor:rgb(0xc1bcff) forState:UIControlStateNormal];
}
- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    UIEdgeInsets insets = self.view.safeAreaInsets;
    CGSize size = self.view.bounds.size;
    double h = size.height - insets.top - insets.bottom;
    double w = size.width > 420 ? 364 : size.width - 56;
    double x = (size.width - w)/2, y = insets.top;
    heading.frame = CGRectMake(x,y+0.09*h-20,w,40);
    number.frame = CGRectMake(x,y+0.34*h-72,w,144);
    status.frame = CGRectMake(x,y+0.51*h-15,w,30);
    tap.frame = CGRectMake(x,y+0.66*h-33,w,66);
    reset.frame = CGRectMake(x,y+0.80*h-24,w,48);
    version.frame = CGRectMake(x,y+0.94*h-12,w,24);
}
- (void)increment {
    count++;
    number.text = [NSString stringWithFormat:@"%lu",count];
    status.text = count == 1 ? @"First tap registered" : @"Taps registered";
}
- (void)clearCount {
    count = 0;
    number.text = @"0";
    status.text = @"Ready to count";
}
#if TARGET_OS_SIMULATOR
- (void)runSmokeTest {
    UIWindow *window = self.view.window;
    if (!window.isKeyWindow || window.hidden || ![number.text isEqualToString:@"0"]) return;
    [tap sendActionsForControlEvents:UIControlEventTouchUpInside];
    if (![number.text isEqualToString:@"1"]) return;
    [reset sendActionsForControlEvents:UIControlEventTouchUpInside];
    if (![number.text isEqualToString:@"0"]) return;
    NSString *marker = [NSHomeDirectory() stringByAppendingPathComponent:@"Documents/launch-ok"];
    [@"visible, incremented, reset" writeToFile:marker atomically:YES
                                      encoding:NSUTF8StringEncoding error:nil];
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
