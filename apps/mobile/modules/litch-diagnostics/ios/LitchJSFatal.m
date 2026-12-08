#import "LitchJSFatal.h"
#import <React/RCTAssert.h>
#import <os/log.h>

void LitchArmJSFatal(NSString *summary) {
  // 只在 JS 同步落盘后启用；下一次 RN fatal 仍走原来的终止路径。
  os_log_t log = os_log_create("dev.litch.app", "JSFatal");
  os_log_fault(log, "Unhandled JS Exception: %{public}@", summary);
  RCTFatalHandler previous = RCTGetFatalHandler();
  RCTSetFatalHandler(^(NSError *error) {
    RCTSetFatalHandler(previous);
    if (![error.localizedDescription hasPrefix:@"Unhandled JS Exception: "]) {
      RCTFatal(error);
      return;
    }
    NSString *reason = [@"Unhandled JS Exception: " stringByAppendingString:summary];
    [[NSException exceptionWithName:@"LitchFatalJSException" reason:reason userInfo:nil] raise];
  });
}
