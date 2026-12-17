package com.mausvoice.mobile.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.mausvoice.mobile.core.DictationStateName
import com.mausvoice.mobile.link.LinkConnection
import com.mausvoice.mobile.link.LinkStatus
import com.mausvoice.mobile.ui.components.MvBrandMark
import com.mausvoice.mobile.ui.components.MvCard
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSection
import com.mausvoice.mobile.ui.components.MvSettingsRow
import com.mausvoice.mobile.ui.components.MvStatusPill
import com.mausvoice.mobile.ui.components.MvTextButton
import com.mausvoice.mobile.ui.components.MvTextField
import com.mausvoice.mobile.ui.components.MvToggleRow
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.JsonPrimitive

private val pairedFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy HH:mm")
    .withZone(ZoneId.systemDefault())

private const val LOCAL_NETWORK_PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"
private const val API_LOCAL_NETWORK = 37

@Composable
fun LinkScreen(viewModel: AppViewModel, onBack: (() -> Unit)?) {
    val colors = mvColors()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val status by viewModel.linkStatus.collectAsStateWithLifecycle()
    val hosts by viewModel.discoveryHosts.collectAsStateWithLifecycle()
    val pairing = status.pairing
    val connected = status.connection is LinkConnection.Connected

    var host by remember(pairing?.host) { mutableStateOf(pairing?.host ?: "") }
    var port by remember(pairing?.port) { mutableStateOf((pairing?.port ?: 8765).toString()) }
    var pin by remember { mutableStateOf("") }
    var pairingCode by remember { mutableStateOf("") }
    var showRevoke by remember { mutableStateOf(false) }

    val scanner = rememberLauncherForActivityResult(ScanContract()) { result ->
        result.contents?.let { viewModel.pairWithQr(it) }
    }
    val localNetworkPermission = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { viewModel.startDiscovery() }

    LaunchedEffect(Unit) {
        val needsLocalNetwork = Build.VERSION.SDK_INT >= API_LOCAL_NETWORK &&
            ContextCompat.checkSelfPermission(context, LOCAL_NETWORK_PERMISSION) !=
            PackageManager.PERMISSION_GRANTED
        if (needsLocalNetwork) {
            localNetworkPermission.launch(LOCAL_NETWORK_PERMISSION)
        } else {
            viewModel.startDiscovery()
        }
    }
    DisposableEffect(Unit) {
        onDispose { viewModel.stopDiscovery() }
    }

    MvScreen(
        title = "Desktop link",
        subtitle = "Pair once, then stay in sync on your network",
        onBack = onBack,
    ) {
        if (pairing != null) {
            PairedDesktopPanel(
                connected = connected,
                pairingName = pairing.deviceName,
                platform = pairing.platform,
                host = "${pairing.host}:${pairing.port}",
                lastSeen = pairing.lastSeenAt?.let(::formatInstant) ?: "Not yet this session",
                scopes = pairing.scopes,
                fingerprint = pairing.tlsFingerprintSha256,
                onCopyFingerprint = {
                    clipboard.setText(
                        AnnotatedString(pairing.tlsFingerprintSha256.chunked(2).joinToString(":")),
                    )
                },
                onSync = { viewModel.syncNow() },
            )

            MvSection("This desktop can") {
                MvGroup {
                    MvToggleRow(
                        title = "Send text to this phone",
                        subtitle = "The desktop can insert a transcript into the field you are editing.",
                        checked = viewModel.remoteControlPrefs.allowTextDelivery,
                        onCheckedChange = {
                            viewModel.saveRemoteControl(
                                viewModel.remoteControlPrefs.copy(allowTextDelivery = it),
                            )
                        },
                    )
                    MvDivider()
                    MvToggleRow(
                        title = "Change phone settings",
                        subtitle = "Language, style and overlay preferences.",
                        checked = viewModel.remoteControlPrefs.allowSettings,
                        onCheckedChange = {
                            viewModel.saveRemoteControl(
                                viewModel.remoteControlPrefs.copy(allowSettings = it),
                            )
                        },
                    )
                }
            }

            MvSection("Control the desktop") {
                RemoteControlPanel(viewModel = viewModel, status = status, connected = connected)
            }
        } else {
            PairingIntro()
            PairingCodePanel(
                code = pairingCode,
                onCodeChange = { pairingCode = it },
                busy = viewModel.pairingBusy,
                error = viewModel.pairingError,
                fingerprint = viewModel.pairingFingerprint,
                onScan = {
                    scanner.launch(
                        ScanOptions().apply {
                            setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                            setPrompt("Scan the mausVoice pairing code")
                            setBeepEnabled(false)
                            setOrientationLocked(false)
                        },
                    )
                },
                onPairCode = { viewModel.pairWithQr(pairingCode.trim()) },
            )

            if (hosts.isNotEmpty()) {
                MvSection("Found on this network") {
                    MvGroup {
                        hosts.forEachIndexed { index, discovered ->
                            if (index > 0) MvDivider()
                            MvSettingsRow(
                                title = discovered.serviceName,
                                subtitle = "${discovered.host}:${discovered.port}",
                                icon = Icons.Outlined.Refresh,
                                onClick = {
                                    host = discovered.host
                                    port = discovered.port.toString()
                                },
                            )
                        }
                    }
                }
            }

            MvSection("Enter a PIN instead") {
                MvGroup {
                    Column(
                        modifier = Modifier.padding(MvSpacing.lg),
                        verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
                    ) {
                        MvTextField(
                            value = host,
                            onValueChange = { host = it },
                            label = "Desktop address",
                            placeholder = "192.168.1.20",
                            keyboardType = KeyboardType.Uri,
                        )
                        MvTextField(
                            value = port,
                            onValueChange = { port = it.filter(Char::isDigit) },
                            label = "Port",
                            placeholder = "8765",
                            keyboardType = KeyboardType.Number,
                        )
                        MvTextField(
                            value = pin,
                            onValueChange = { pin = it.filter(Char::isDigit).take(6) },
                            label = "Six-digit PIN",
                            placeholder = "Shown on the desktop",
                            keyboardType = KeyboardType.NumberPassword,
                        )
                        if (viewModel.pairingFingerprint != null) {
                            MvInlineNote(
                                "Certificate ${viewModel.pairingFingerprint}. Compare it with the desktop's Link screen. If they differ, do not pair.",
                            )
                        }
                        if (viewModel.pairingError != null) {
                            MvInlineNote(viewModel.pairingError ?: "")
                        }
                        MvPrimaryButton(
                            text = if (viewModel.pairingBusy) "Pairing" else "Pair with PIN",
                            enabled = !viewModel.pairingBusy &&
                                host.isNotBlank() &&
                                pin.length == 6 &&
                                port.toIntOrNull()?.let { it in 1..65535 } == true,
                            onClick = { viewModel.pair(host.trim(), port.toIntOrNull() ?: 0, pin) },
                        )
                    }
                }
        }
        }

        if (Build.VERSION.SDK_INT >= API_LOCAL_NETWORK) {
            MvInlineNote("Android 17 asks for local network access only on this screen, for discovery and pairing.")
        }

        MvSection("Security") {
            MvGroup {
                Column(
                    modifier = Modifier.padding(MvSpacing.lg),
                    verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                ) {
                    MvInlineNote("The PIN never crosses the network. The desktop certificate is pinned, and every later session must present the same fingerprint.")
                    MvInlineNote("The desktop can ask this phone to start dictating. Android requires a visible microphone session, so mausVoice posts a notification and starts only when you tap it.")
                    if (pairing != null) {
                        MvInlineNote("Forgetting this pairing deletes the credential here. Revoke the phone on the desktop as well.")
                    }
                }
            }
        }

        if (pairing != null) {
            MvSection("This pairing") {
                MvGroup {
                    Column(
                        modifier = Modifier.padding(MvSpacing.lg),
                        verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                    ) {
                        Text(
                            text = "Forget this pairing deletes the credential from this phone.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary,
                        )
                        MvTextButton(
                            text = "Forget this pairing",
                            color = colors.destructive,
                            onClick = { showRevoke = true },
                        )
                    }
                }
            }
        }

        if (status.lastError != null) {
            MvInlineNote(status.lastError ?: "")
        }

        MvTextButton(
            text = "Open Wi-Fi settings",
            onClick = {
                context.startActivity(
                    android.content.Intent(android.provider.Settings.ACTION_WIRELESS_SETTINGS)
                        .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            },
        )
    }

    if (showRevoke) {
        AlertDialog(
            onDismissRequest = { showRevoke = false },
            title = { Text("Forget this pairing?") },
            text = { Text("This deletes the credential from this phone. It does not revoke the phone on the desktop. Open the desktop's Link settings to revoke this device there.") },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.unpair()
                    showRevoke = false
                }) {
                    Text("Forget", color = colors.destructive)
                }
            },
            dismissButton = {
                TextButton(onClick = { showRevoke = false }) { Text("Cancel") }
            },
            containerColor = colors.level1,
            titleContentColor = colors.textPrimary,
            textContentColor = colors.textSecondary,
        )
    }
}

@Composable
private fun PairedDesktopPanel(
    connected: Boolean,
    pairingName: String,
    platform: String,
    host: String,
    lastSeen: String,
    scopes: Set<String>,
    fingerprint: String,
    onCopyFingerprint: () -> Unit,
    onSync: () -> Unit,
) {
    val colors = mvColors()
    MvCard(contentPadding = androidx.compose.foundation.layout.PaddingValues(MvSpacing.lg)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            MvBrandMark(size = 44.dp)
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = pairingName,
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.textPrimary,
                )
                Text(
                    text = platformLabel(platform),
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                )
            }
            MvStatusPill(text = if (connected) "Live" else "Offline", active = connected)
        }
        Spacer(modifier = Modifier.size(MvSpacing.md))
        DetailRow("Address", host)
        DetailRow("Last seen", lastSeen)
        DetailRow("Allowed", scopeLabels(scopes))
        MvPrimaryButton(
            text = "Sync now",
            enabled = connected,
            onClick = onSync,
            modifier = Modifier.padding(top = MvSpacing.md),
        )
        MvTextButton(
            text = "Copy certificate",
            onClick = onCopyFingerprint,
            contentPadding = PaddingValues(0.dp),
        )
        Text(
            text = "Certificate ${fingerprint.take(24)}...",
            style = MaterialTheme.typography.labelSmall,
            color = colors.textDisabled,
        )
    }
}

private fun platformLabel(platform: String): String = when (platform.lowercase()) {
    "macos" -> "macOS"
    "windows" -> "Windows"
    "linux" -> "Linux"
    else -> platform.trim().take(24).ifBlank { "Paired desktop" }
}

@Composable
private fun PairingIntro() {
    val colors = mvColors()
    MvCard {
        Row(
            horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            MvBrandMark(size = 52.dp)
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Bring your desktop with you",
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.textPrimary,
                )
                Text(
                    text = "Open Link settings on the desktop, then scan the code it shows.",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                )
            }
        }
        Spacer(modifier = Modifier.size(MvSpacing.md))
        StepLine("1", "Open Link on your desktop")
        StepLine("2", "Scan the code shown there")
        StepLine("3", "Compare the certificate, then approve")
    }
}

@Composable
private fun StepLine(number: String, label: String) {
    val colors = mvColors()
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Surface(
            color = colors.level2,
            shape = MaterialTheme.shapes.small,
            modifier = Modifier.size(24.dp),
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text(
                    text = number,
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.textPrimary,
                )
            }
        }
        Text(text = label, style = MaterialTheme.typography.bodyMedium, color = colors.textPrimary)
    }
}

@Composable
private fun PairingCodePanel(
    code: String,
    onCodeChange: (String) -> Unit,
    busy: Boolean,
    error: String?,
    fingerprint: String?,
    onScan: () -> Unit,
    onPairCode: () -> Unit,
) {
    val colors = mvColors()
    MvSection("Scan the code") {
        MvGroup {
            Column(
                modifier = Modifier.padding(MvSpacing.lg),
                verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(MvSpacing.md),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = Icons.Outlined.QrCodeScanner,
                        contentDescription = null,
                        tint = colors.textSecondary,
                        modifier = Modifier.size(26.dp),
                    )
                    Text(
                        text = "Point the camera at the pairing code on your desktop.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        modifier = Modifier.weight(1f),
                    )
                }
                MvPrimaryButton(text = "Scan QR code", enabled = !busy, onClick = onScan)
                MvTextField(
                    value = code,
                    onValueChange = onCodeChange,
                    label = "Or paste the code",
                    placeholder = "mausvoice://pair?host=...",
                    singleLine = false,
                    minLines = 2,
                )
                MvTextButton(
                    text = "Pair with pasted code",
                    enabled = code.startsWith("mausvoice://pair") && !busy,
                    onClick = onPairCode,
                )
                if (fingerprint != null) {
                    MvInlineNote("Desktop certificate $fingerprint. Compare it before you approve.")
                }
                if (error != null) {
                    MvInlineNote(error)
                }
            }
        }
    }
}

@Composable
private fun RemoteControlPanel(
    viewModel: AppViewModel,
    status: LinkStatus,
    connected: Boolean,
) {
    val colors = mvColors()
    val remote = status.remoteDictation
    val remoteActive = remote.state == DictationStateName.RECORDING ||
        remote.state == DictationStateName.TRANSCRIBING ||
        remote.state == DictationStateName.POST_PROCESSING ||
        remote.state == DictationStateName.INSERTING
    val remoteBusy = remoteActive || remote.state == DictationStateName.PENDING
    val desktopIncognito = status.remoteSettings["incognito"] == "true"
    MvGroup {
        Column(
            modifier = Modifier.padding(MvSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        ) {
            DetailRow("Desktop state", remoteStateLabel(remote.state))
            remote.finalText?.takeIf { it.isNotBlank() }?.let {
                MvInlineNote("Desktop transcript: $it")
            }
            remote.error?.let { MvInlineNote(it) }
            if (remoteActive) {
                MvPrimaryButton(text = "Stop desktop dictation", onClick = {
                    viewModel.cancelDesktopDictation()
                })
            } else {
                MvPrimaryButton(
                    text = "Start desktop dictation",
                    enabled = connected && !remoteBusy,
                    onClick = { viewModel.startDesktopDictation() },
                )
            }
            MvTextButton(
                text = "Refresh desktop state",
                enabled = connected && !status.remoteSettingsPending,
                onClick = { viewModel.requestDesktopSettings() },
            )
            MvToggleRow(
                title = "Desktop incognito",
                subtitle = "Changes the paired desktop setting. Refresh the state first.",
                checked = desktopIncognito,
                enabled = connected && !status.remoteSettingsPending,
                onCheckedChange = { checked ->
                    viewModel.updateDesktopSettings(
                        mapOf("incognito" to JsonPrimitive(checked)),
                    )
                },
            )
            status.remoteSettingsError?.let { MvInlineNote(it) }
        }
    }
}

@Composable
private fun DetailRow(label: String, value: String) {
    val colors = mvColors()
    Row(modifier = Modifier.fillMaxWidth()) {
        Text(
            label,
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary,
            modifier = Modifier.padding(end = MvSpacing.sm),
        )
        Text(
            value,
            style = MaterialTheme.typography.bodySmall,
            color = colors.textPrimary,
            textAlign = androidx.compose.ui.text.style.TextAlign.End,
            modifier = Modifier.weight(1f),
        )
    }
}

private fun scopeLabels(scopes: Set<String>): String {
    val labels = scopes.mapNotNull {
        when (it) {
            "dictation.control" -> "dictation"
            "settings.read" -> "read settings"
            "settings.write" -> "change settings"
            else -> null
        }
    }
    return labels.joinToString(", ").ifBlank { "none" }
}

private fun remoteStateLabel(state: DictationStateName): String = when (state) {
    DictationStateName.PENDING -> "Starting"
    DictationStateName.IDLE -> "Idle"
    DictationStateName.RECORDING -> "Recording"
    DictationStateName.TRANSCRIBING -> "Transcribing"
    DictationStateName.POST_PROCESSING -> "Polishing"
    DictationStateName.INSERTING -> "Inserting"
    DictationStateName.DONE -> "Done"
    DictationStateName.CANCELLED -> "Cancelled"
    DictationStateName.ERROR -> "Failed"
}

private fun formatInstant(value: String): String = runCatching {
    pairedFormatter.format(Instant.parse(value))
}.getOrDefault(value)
