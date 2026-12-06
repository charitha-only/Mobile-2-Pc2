# Keep Parcelable & Material / ZXing classes
-keepattributes Signature,InnerClasses,EnclosingMethod
-keepattributes SourceFile,LineNumberTable

-keep class com.phone2pc.mobile.protocol.** { *; }
-keep class com.phone2pc.mobile.network.** { *; }
-keep class com.phone2pc.mobile.service.** { *; }

# OkHttp / Okio
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**

# ZXing embedded
-keep class com.journeyapps.barcodescanner.** { *; }
-keep class com.google.zxing.** { *; }
