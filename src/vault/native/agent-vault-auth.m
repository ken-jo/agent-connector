#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>

// Only a public account alias may arrive on stdin. No credentials or codes.
// The default action must not display a prompt.
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        BOOL probe = strcmp(argv[1], "--probe") == 0;
        BOOL showCode = strcmp(argv[1], "--show-code") == 0;
        if (!probe && !showCode && strcmp(argv[1], "--verify") != 0) return 2;

        LAContext *context = [[LAContext alloc] init];
        context.touchIDAuthenticationAllowableReuseDuration = 0;
        if (![context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:nil]) return 1;
        if (probe) {
            puts("available");
            return 0;
        }

        BOOL korean = [NSLocale.preferredLanguages.firstObject hasPrefix:@"ko"];
        NSString *reason = korean ? @"볼트 잠금 해제" : @"Unlock your vault";
        if (showCode) {
            NSData *data = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
            NSString *alias = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
            if (!alias.length || alias.length > 96 ||
                [alias rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
                [alias rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) return 2;
            // macOS supplies the signed app name in the title.
            reason = [NSString stringWithFormat:(korean ? @"%@ · 인증 코드 표시" : @"%@ · Show verification code"), alias];
        }
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block int result = 1;
        [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication
                localizedReason:reason
                          reply:^(BOOL success, NSError *error) {
            if (success && !error) {
                result = 0;
            } else if ([error.domain isEqualToString:LAErrorDomain] &&
                       (error.code == LAErrorUserCancel || error.code == LAErrorSystemCancel ||
                        error.code == LAErrorAppCancel)) {
                result = 2;
            }
            dispatch_semaphore_signal(done);
        }];
        // Keep LAContext alive through completion and dismiss the prompt even
        // when the parent goes away without cancelling the helper.
        long timedOut = dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 58 * NSEC_PER_SEC));
        [context invalidate];
        if (timedOut || result == 1) return 1;
        puts(result == 0 ? "verified" : "cancelled");
        return 0;
    }
}
