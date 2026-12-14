# Keep the registration class and the server identifiable in signed QA APKs.
# This library is only staged for the separate Android QA application.
-keep class org.dualmind.loopbackqa.LoopbackBrowserQaModule { public <init>(); }
-keep class org.dualmind.loopbackqa.LoopbackBrowserQa { <init>(int); }
-keep class org.dualmind.loopbackqa.LoopbackCallbackQaCheck { <init>(); boolean run(); }
-keep class org.dualmind.loopbackqa.LoopbackCallbackListener { <init>(int, java.util.function.Predicate); }
-keep class org.dualmind.loopbackqa.LoopbackCallbackRequest { java.net.URI parse(byte[], int); }
-keep class org.dualmind.loopbackqa.LoopbackCallbackLease { *; }
-keep class org.dualmind.loopbackqa.LoopbackCallbackLease$Handle { *; }
-keep class org.dualmind.loopbackqa.ChatGptPlanRsaVerifier { public static boolean verifyHex(java.lang.String, java.lang.String, java.lang.String, java.lang.String); }

# Keep names for the QA/ordinary APK isolation check.
-keep class org.dualmind.loopbackqa.LoopbackVisibleBrowser { *; }
-keep class org.dualmind.loopbackqa.LoopbackAndroidTabVisibility { *; }
