# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Entry point for the native transfer worker. SMBJ dispatches events by annotation.
-keep class com.iiishop.picgrab.SmbComputer { *; }
-keep class com.iiishop.picgrab.TransferTarget$* { *; }
-keepattributes RuntimeVisibleAnnotations,AnnotationDefault
-keepclassmembers class com.hierynomus.** {
    @net.engio.mbassy.listener.Handler <methods>;
}
# SMBJ skips desktop GSS on Android. Its event handlers use no EL expressions.
-dontwarn org.ietf.jgss.**
-dontwarn javax.el.**
# MBassador SubscriptionFactory.getConstructor(SubscriptionContext.class)
-keepclassmembers class net.engio.mbassy.dispatch.ReflectiveHandlerInvocation {
    public <init>(net.engio.mbassy.subscription.SubscriptionContext);
}
