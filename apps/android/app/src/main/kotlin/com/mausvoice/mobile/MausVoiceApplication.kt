package com.mausvoice.mobile

import android.app.Application
import android.content.Context
import com.mausvoice.mobile.data.AppContainer

open class MausVoiceApplication : Application() {
    lateinit var container: AppContainer
        protected set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }
}

fun Context.container(): AppContainer =
    (applicationContext as MausVoiceApplication).container
