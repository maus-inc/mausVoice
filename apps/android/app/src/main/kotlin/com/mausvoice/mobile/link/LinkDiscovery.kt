package com.mausvoice.mobile.link

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import com.mausvoice.mobile.core.LINK_SERVICE_TYPE
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class DiscoveredHost(
    val serviceName: String,
    val host: String,
    val port: Int,
)

/**
 * Finds `_mausvoice._tcp` hosts on the local network. Discovery is opt-in from
 * the Link screen, so the app does not multicast until the user opens pairing.
 */
class LinkDiscovery(context: Context) {
    private val nsdManager = context.getSystemService(NsdManager::class.java)
    private val mutableHosts = MutableStateFlow<List<DiscoveredHost>>(emptyList())
    val hosts: StateFlow<List<DiscoveredHost>> = mutableHosts.asStateFlow()

    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private val resolving = mutableSetOf<String>()

    fun start() {
        if (discoveryListener != null || nsdManager == null) return
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) = Unit

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (serviceInfo.serviceType != LINK_SERVICE_TYPE) return
                if (!resolving.add(serviceInfo.serviceName)) return
                @Suppress("DEPRECATION")
                nsdManager.resolveService(serviceInfo, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
                        resolving.remove(info.serviceName)
                    }

                    override fun onServiceResolved(info: NsdServiceInfo) {
                        resolving.remove(info.serviceName)
                        val host = info.host?.hostAddress ?: return
                        val entry = DiscoveredHost(
                            serviceName = info.serviceName,
                            host = host,
                            port = info.port,
                        )
                        mutableHosts.value = (mutableHosts.value.filterNot {
                            it.serviceName == entry.serviceName
                        } + entry).sortedBy { it.serviceName }
                    }
                })
            }

            override fun onServiceLost(serviceInfo: NsdServiceInfo) {
                mutableHosts.value = mutableHosts.value.filterNot {
                    it.serviceName == serviceInfo.serviceName
                }
            }

            override fun onDiscoveryStopped(serviceType: String) = Unit

            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                stop()
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
        }
        discoveryListener = listener
        runCatching { nsdManager.discoverServices(LINK_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener) }
            .onFailure { stop() }
    }

    fun stop() {
        val listener = discoveryListener ?: return
        discoveryListener = null
        runCatching { nsdManager?.stopServiceDiscovery(listener) }
        mutableHosts.value = emptyList()
    }
}
