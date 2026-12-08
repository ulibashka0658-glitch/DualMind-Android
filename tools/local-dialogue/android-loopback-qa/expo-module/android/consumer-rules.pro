# Keep the registration class and the server identifiable in signed QA APKs.
# This library is only staged for the separate Android QA application.
-keep class org.dualmind.loopbackqa.LoopbackBrowserQaModule { public <init>(); }
-keep class org.dualmind.loopbackqa.LoopbackBrowserQa { <init>(int); }
