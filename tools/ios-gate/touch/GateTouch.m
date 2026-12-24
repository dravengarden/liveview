// A UI test that never ends by itself: it performs real touches and key
// presses on the simulator for the gate, which asks for them over loopback.
//
// One command per connection, one line, answered with "ok" or "error: ...":
//   g t,x,y,t,x,y,...   one finger: down at the first point, up at the last.
//                       More strokes may follow after `;`. Each is an event of its
//                       own, sent at its first time or when the one before it is
//                       finished: several in one event do not keep their distance.
//                       Answers "ok sent,finished ..." in ms since 1970.
//   k text              type into the focused field
//   h                   press Home
//   q                   end the test
//
// Synthesising a gesture with exact timing has no public XCTest call. The
// classes below are looked up by name; WebDriverAgent relies on the same ones.
#import <UIKit/UIKit.h>
#import <XCTest/XCTest.h>
#if __has_include(<XCUIAutomation/XCUIAutomation.h>)
#import <XCUIAutomation/XCUIAutomation.h>
#endif
#import <arpa/inet.h>
#import <netinet/in.h>
#import <sys/select.h>
#import <sys/socket.h>
#import <unistd.h>

static const uint16_t kPort = 4171;

@protocol GatePointerPath
- (id)initForTouchAtPoint:(CGPoint)point offset:(double)offset;
- (id)initForTextInput;
- (void)moveToPoint:(CGPoint)point atOffset:(double)offset;
- (void)liftUpAtOffset:(double)offset;
- (void)typeText:(NSString *)text
        atOffset:(double)offset
     typingSpeed:(unsigned long long)speed
    shouldRedact:(BOOL)redact;
@end

@protocol GateEventRecord
- (id)initWithName:(NSString *)name interfaceOrientation:(long long)orientation;
- (void)addPointerEventPath:(id)path;
@end

@protocol GateSynthesizer
- (void)synthesizeEvent:(id)record completion:(void (^)(BOOL, NSError *))completion;
@end

@interface GateTouch : XCTestCase
@end

@implementation GateTouch

- (void)setUp {
  self.continueAfterFailure = YES;
}

- (NSString *)perform:(id)path {
  Class recordClass = NSClassFromString(@"XCSynthesizedEventRecord");
  id record = [(id<GateEventRecord>)[recordClass alloc]
              initWithName:@"gate"
      interfaceOrientation:UIInterfaceOrientationPortrait];
  if (!record) return @"error: no event record";
  [(id<GateEventRecord>)record addPointerEventPath:path];
  id<GateSynthesizer> synthesizer =
      [XCUIDevice.sharedDevice valueForKey:@"eventSynthesizer"];
  __block BOOL finished = NO;
  __block NSString *answer = @"ok";
  [synthesizer synthesizeEvent:record
                    completion:^(BOOL result, NSError *error) {
                      dispatch_async(dispatch_get_main_queue(), ^{
                        if (error)
                          answer = [@"error: "
                              stringByAppendingString:error.localizedDescription];
                        finished = YES;
                      });
                    }];
  NSDate *limit = [NSDate dateWithTimeIntervalSinceNow:20];
  while (!finished && limit.timeIntervalSinceNow > 0) {
    [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode
                           beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  }
  return finished ? answer : @"error: the touch did not finish";
}

- (id)stroke:(NSString *)list {
  NSArray<NSString *> *values = [list componentsSeparatedByString:@","];
  if (values.count < 6 || values.count % 3) return nil;
  Class pathClass = NSClassFromString(@"XCPointerEventPath");
  CGPoint first = CGPointMake(values[1].doubleValue, values[2].doubleValue);
  id path = [(id<GatePointerPath>)[pathClass alloc] initForTouchAtPoint:first
                                                                 offset:0];
  if (!path) return nil;
  CGPoint last = first;
  double begin = values[0].doubleValue, time = 0;
  for (NSUInteger i = 3; i < values.count; i += 3) {
    time = values[i].doubleValue - begin;
    CGPoint point =
        CGPointMake(values[i + 1].doubleValue, values[i + 2].doubleValue);
    if (!CGPointEqualToPoint(point, last))
      [(id<GatePointerPath>)path moveToPoint:point atOffset:time];
    last = point;
  }
  [(id<GatePointerPath>)path liftUpAtOffset:time];
  return path;
}

- (NSString *)gesture:(NSString *)list {
  NSMutableString *times = [NSMutableString stringWithString:@"ok"];
  NSDate *begun = NSDate.date;
  for (NSString *stroke in [list componentsSeparatedByString:@";"]) {
    id path = [self stroke:stroke];
    if (!path) return @"error: bad gesture or no pointer path";
    double wait = stroke.doubleValue + begun.timeIntervalSinceNow;
    if (wait > 0) [NSThread sleepForTimeInterval:wait];
    double sent = NSDate.date.timeIntervalSince1970 * 1000;
    NSString *answer = [self perform:path];
    if (![answer isEqualToString:@"ok"]) return answer;
    [times appendFormat:@" %.0f,%.0f", sent,
                        NSDate.date.timeIntervalSince1970 * 1000];
  }
  return times;
}

- (NSString *)type:(NSString *)text {
  Class pathClass = NSClassFromString(@"XCPointerEventPath");
  id path = [(id<GatePointerPath>)[pathClass alloc] initForTextInput];
  [(id<GatePointerPath>)path typeText:text
                             atOffset:0
                          typingSpeed:60
                         shouldRedact:NO];
  return [self perform:path];
}

- (NSString *)answer:(NSString *)line {
  @try {
    if ([line hasPrefix:@"g "]) return [self gesture:[line substringFromIndex:2]];
    if ([line hasPrefix:@"k "]) return [self type:[line substringFromIndex:2]];
    if ([line isEqualToString:@"h"]) {
      [XCUIDevice.sharedDevice pressButton:XCUIDeviceButtonHome];
      return @"ok";
    }
  } @catch (NSException *exception) {
    return [@"error: " stringByAppendingString:exception.reason ?: exception.name];
  }
  return @"error: unknown command";
}

- (void)testServe {
  int listener = socket(AF_INET, SOCK_STREAM, 0);
  int yes = 1;
  setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof yes);
  struct sockaddr_in address = {0};
  address.sin_len = sizeof address;
  address.sin_family = AF_INET;
  address.sin_port = htons(kPort);
  address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  XCTAssertEqual(bind(listener, (struct sockaddr *)&address, sizeof address), 0);
  XCTAssertEqual(listen(listener, 8), 0);
  NSLog(@"GateTouch: ready");
  for (BOOL running = YES; running;) {
    [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode
                           beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.001]];
    fd_set waiting;
    FD_ZERO(&waiting);
    FD_SET(listener, &waiting);
    struct timeval pause = {0, 10000};
    if (select(listener + 1, &waiting, NULL, NULL, &pause) <= 0) continue;
    int client = accept(listener, NULL, NULL);
    if (client < 0) continue;
    setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof yes);
    NSMutableData *received = [NSMutableData data];
    char buffer[4096];
    ssize_t count;
    while ((count = read(client, buffer, sizeof buffer)) > 0) {
      [received appendBytes:buffer length:(NSUInteger)count];
      if (memchr(buffer, '\n', (size_t)count)) break;
    }
    NSString *line = [[NSString alloc] initWithData:received
                                           encoding:NSUTF8StringEncoding];
    // Only the line end: a typed backspace or space must survive.
    line = [line stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet];
    NSString *reply = @"ok";
    if ([line isEqualToString:@"q"])
      running = NO;
    else
      reply = [self answer:line ?: @""];
    NSData *data = [[reply stringByAppendingString:@"\n"]
        dataUsingEncoding:NSUTF8StringEncoding];
    write(client, data.bytes, data.length);
    close(client);
  }
  close(listener);
}

@end
