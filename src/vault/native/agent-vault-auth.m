#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>

// This helper handles only a device-owner challenge. Vault data never crosses
// this boundary. The default action must not display a prompt.
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        BOOL probe = strcmp(argv[1], "--probe") == 0;
        if (!probe && strcmp(argv[1], "--verify") != 0) return 2;

        LAContext *context = [[LAContext alloc] init];
        context.touchIDAuthenticationAllowableReuseDuration = 0;
        if (![context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:nil]) return 1;
        if (probe) {
            puts("available");
            return 0;
        }

        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block int result = 1;
        [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication
                localizedReason:@"Unlock Agent Vault on this Mac"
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
