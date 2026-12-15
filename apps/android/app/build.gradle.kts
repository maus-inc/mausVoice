import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

val releaseVersionName = providers.gradleProperty("mausvoiceVersionName").orNull ?: "0.1.0"
val releaseVersionCode = providers.gradleProperty("mausvoiceVersionCode").orNull?.toIntOrNull() ?: 1

val releaseSigningProperties: Properties? = run {
    val path = System.getenv("MAUSVOICE_ANDROID_SIGNING_PROPERTIES")
        ?.takeIf { file(it).isFile }
        ?: rootProject.file("release-signing.properties").takeIf { it.exists() }?.absolutePath
        ?: return@run null
    Properties().apply { file(path).inputStream().use { load(it) } }
}

android {
    namespace = "com.mausvoice.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.mausvoice.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = releaseVersionCode
        versionName = releaseVersionName
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        vectorDrawables.useSupportLibrary = true
    }

    signingConfigs {
        if (releaseSigningProperties != null) {
            create("release") {
                storeFile = file(releaseSigningProperties.getProperty("storeFile"))
                storePassword = releaseSigningProperties.getProperty("storePassword")
                keyAlias = releaseSigningProperties.getProperty("keyAlias")
                keyPassword = releaseSigningProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        getByName("release") {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (releaseSigningProperties != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
        unitTests.isIncludeAndroidResources = true
    }

    providers.environmentVariable("ROBOLECTRIC_MAVEN_MIRROR").orNull?.let { mirror ->
        tasks.withType<Test>().configureEach {
            systemProperty("robolectric.dependency.repo.url", mirror)
        }
    }

    lint {
        abortOnError = true
        warningsAsErrors = false
        checkReleaseBuilds = false
    }
}

val syncProtocolVectors = tasks.register<Copy>("syncProtocolVectors") {
    from(rootProject.file("../../packages/mobile-link/protocol/vectors.json"))
    into(layout.buildDirectory.dir("generated/testResources/protocol"))
}

android.sourceSets.getByName("test").resources.srcDir(
    layout.buildDirectory.dir("generated/testResources"),
)

tasks.named("preBuild") { dependsOn(syncProtocolVectors) }
tasks.withType<Test>().configureEach { dependsOn(syncProtocolVectors) }

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.navigation.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons)
    implementation(libs.androidx.security.crypto)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.androidx.appcompat)
    implementation(libs.zxing.embedded)

    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.kotlin.test.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.robolectric)
    testImplementation(libs.bouncycastle)
    testImplementation(libs.androidx.test.core)

    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.espresso.core)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
}
