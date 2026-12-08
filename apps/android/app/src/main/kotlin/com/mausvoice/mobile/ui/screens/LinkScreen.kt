package com.mausvoice.mobile.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.mausvoice.mobile.core.DictationStateName
import com.mausvoice.mobile.data.PairedDesktop
import com.mausvoice.mobile.link.DiscoveredHost
import com.mausvoice.mobile.link.LinkConnection
import com.mausvoice.mobile.ui.components.MvCard
import com.mausvoice.mobile.ui.components.MvDivider
import com.mausvoice.mobile.ui.components.MvGroup
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvPrimaryButton
import com.mausvoice.mobile.ui.components.MvScreen
import com.mausvoice.mobile.ui.components.MvSectionLabel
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
fun LinkScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val status by viewModel.linkStatus.collectAsStateWithLifecycle()
    val hosts by viewModel.discoveryHosts.collectAsStateWithLifecycle()
    val pairing = status.pairing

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
        subtitle = "Pair once, then sync over the local network",
        onBack = onBack,
    ) {
        MvCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text(
                        text = pairing?.deviceName ?: "No desktop paired",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Medium,
                        color = colors.textPrimary,
                    )
                    Text(
                        text = when (val connection = status.connection) {
                            is LinkConnection.Connected -> "Connected"
                            is LinkConnection.Connecting -> "Connecting"
                            is LinkConnection.Failed -> connection.message
                            is LinkConnection.Disconnected -> "Not connected"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                    )
                }
                MvStatusPill(
                    text = if (status.connection is LinkConnection.Connected) "Live" else "Offline",
                    active = status.connection is LinkConnection.Connected,
                )
            }
            if (pairing != null) {
                Column(
                    modifier = Modifier.padding(top = MvSpacing.md),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    DetailRow("Host", "${pairing.host}:${pairing.port}")
                    DetailRow("Certificate", formatFingerprint(pairing.tlsFingerprintSha256))
                    DetailRow("Paired", formatInstant(pairing.pairedAt))
                    pairing.lastSeenAt?.let { DetailRow("Last seen", formatInstant(it)) }
                    DetailRow("Scopes", pairing.scopes.joinToString(", ").ifBlank { "none" })
                }
                Row(
                    modifier = Modifier.padding(top = MvSpacing.md),
                    horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                ) {
                    MvTextButton(
                        text = "Copy fingerprint",
                        onClick = {
                            clipboard.setText(
                                AnnotatedString(
                                    pairing.tlsFingerprintSha256.chunked(2).joinToString(":"),
                                ),
                            )
                        },
                    )
                    MvTextButton(text = "Sync now", onClick = { viewModel.syncNow() })
                }
                MvToggleRow(
                    title = "Desktop can send text to this phone",
                    subtitle = "Desktop-to-phone: insert a transcript into the focused field.",
                    checked = viewModel.remoteControlPrefs.allowTextDelivery,
                    onCheckedChange = {
                        viewModel.saveRemoteControl(
                            viewModel.remoteControlPrefs.copy(allowTextDelivery = it),
                        )
                    },
                )
                MvToggleRow(
                    title = "Desktop can change this phone's settings",
                    subtitle = "Desktop-to-phone: language, style and overlay preferences.",
                    checked = viewModel.remoteControlPrefs.allowSettings,
                    onCheckedChange = {
                        viewModel.saveRemoteControl(
                            viewModel.remoteControlPrefs.copy(allowSettings = it),
                        )
                    },
                )
                MvSectionLabel("Control the desktop")
                Text(
                    text = "Phone-to-desktop. These actions need the desktop's dictation.control and settings scopes. The desktop confirms every state change before this screen shows it.",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                )
                val remote = status.remoteDictation
                val remoteActive = remote.state == DictationStateName.RECORDING ||
                    remote.state == DictationStateName.TRANSCRIBING ||
                    remote.state == DictationStateName.POST_PROCESSING ||
                    remote.state == DictationStateName.INSERTING
                val remoteBusy = remoteActive || remote.state == DictationStateName.PENDING
                DetailRow("Desktop state", remoteStateLabel(remote.state))
                remote.finalText?.takeIf { it.isNotBlank() }?.let {
                    MvInlineNote("Desktop transcript: $it")
                }
                remote.error?.let { MvInlineNote(it) }
                Row(horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm)) {
                    MvTextButton(
                        text = "Start dictation",
                        enabled = status.connection is LinkConnection.Connected && !remoteBusy,
                        onClick = { viewModel.startDesktopDictation() },
                    )
                    MvTextButton(
                        text = "Stop",
                        enabled = status.connection is LinkConnection.Connected && remoteActive,
                        onClick = { viewModel.cancelDesktopDictation() },
                    )
                    MvTextButton(
                        text = "Read settings",
                        enabled = status.connection is LinkConnection.Connected &&
                            !status.remoteSettingsPending,
                        onClick = { viewModel.requestDesktopSettings() },
                    )
                }
                val desktopIncognito = status.remoteSettings["dictation.incognito"] == "true"
                MvToggleRow(
                    title = "Desktop incognito",
                    subtitle = "Changes the paired desktop setting. Read it first.",
                    checked = desktopIncognito,
                    enabled = status.connection is LinkConnection.Connected &&
                        !status.remoteSettingsPending,
                    onCheckedChange = { checked ->
                        viewModel.updateDesktopSettings(
                            mapOf("dictation.incognito" to JsonPrimitive(checked)),
                        )
                    },
                )
                status.remoteSettingsError?.let { MvInlineNote(it) }
                MvTextButton(text = "Forget this pairing", onClick = { showRevoke = true })
            }
        }

        if (pairing == null) {
            if (hosts.isNotEmpty()) {
                MvSectionLabel("Found on this network")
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

            MvSectionLabel("Pair with a PIN")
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
                            "Certificate ${viewModel.pairingFingerprint}. Compare it with the fingerprint on the desktop Link screen. If they differ, forget the pairing.",
                        )
                    }
                    if (viewModel.pairingError != null) {
                        MvInlineNote(viewModel.pairingError ?: "")
                    }
                    MvPrimaryButton(
                        text = if (viewModel.pairingBusy) "Pairing…" else "Pair",
                        enabled = !viewModel.pairingBusy &&
                            host.isNotBlank() &&
                            pin.length == 6 &&
                            port.toIntOrNull() != null,
                        onClick = {
                            viewModel.pair(host.trim(), port.toIntOrNull() ?: 0, pin)
                        },
                    )
                }
            }

            MvSectionLabel("Pair with a QR code")
            MvGroup {
                Column(
                    modifier = Modifier.padding(MvSpacing.lg),
                    verticalArrangement = Arrangement.spacedBy(MvSpacing.md),
                ) {
                    Text(
                        "Scan the code shown by the desktop, or paste the code text if the camera is unavailable.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        MvPrimaryButton(
                            text = "Scan QR code",
                            modifier = Modifier.weight(1f),
                            enabled = !viewModel.pairingBusy,
                            onClick = {
                                scanner.launch(
                                    ScanOptions().apply {
                                        setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                                        setPrompt("Scan the mausVoice pairing code")
                                        setBeepEnabled(false)
                                        setOrientationLocked(false)
                                    },
                                )
                            },
                        )
                        IconButton(onClick = {
                            scanner.launch(
                                ScanOptions().apply {
                                    setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                                    setPrompt("Scan the mausVoice pairing code")
                                    setBeepEnabled(false)
                                },
                            )
                        }) {
                            Icon(
                                imageVector = Icons.Outlined.QrCodeScanner,
                                contentDescription = "Scan pairing QR code",
                                tint = colors.textSecondary,
                            )
                        }
                    }
                    MvTextField(
                        value = pairingCode,
                        onValueChange = { pairingCode = it },
                        label = "Pairing code",
                        placeholder = "mausvoice://pair?host=…",
                        singleLine = false,
                        minLines = 2,
                    )
                    MvTextButton(
                        text = "Pair with code",
                        enabled = pairingCode.startsWith("mausvoice://pair"),
                        onClick = { viewModel.pairWithQr(pairingCode.trim()) },
                    )
                }
            }
        }

        if (Build.VERSION.SDK_INT >= API_LOCAL_NETWORK) {
            MvInlineNote("Android 17 requires local network access for direct LAN discovery and pairing. mausVoice asks only when you open this screen, and the permission is not used for any other feature.")
        }

        MvSectionLabel("Security")
        MvCard {
            MvInlineNote("Pairing derives a proof from the PIN, so the PIN never crosses the network. The desktop certificate is pinned after pairing, and every later session must present the same fingerprint.")
            MvInlineNote("The desktop can ask this phone to start dictating. Android requires the phone to be visible for a microphone foreground service, so mausVoice posts a notification and starts only when you tap it.")
            MvInlineNote("Forgetting a pairing deletes the credential on this phone. It does not revoke the phone on the desktop. Open the desktop's Link settings to revoke this device there.")
        }

        if (status.lastError != null) {
            MvInlineNote(status.lastError ?: "")
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
        ) {
            MvTextButton(text = "Open network settings", onClick = {
                context.startActivity(
                    android.content.Intent(android.provider.Settings.ACTION_WIRELESS_SETTINGS)
                        .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            })
        }
    }

    if (showRevoke) {
        AlertDialog(
            onDismissRequest = { showRevoke = false },
            title = { Text("Forget this pairing?") },
            text = { Text("This deletes the credential from this phone. It does not revoke the phone on the desktop. To do that, open the desktop's Link settings and revoke this device there.") },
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
private fun DetailRow(label: String, value: String) {
    val colors = mvColors()
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
        Text(
            value,
            style = MaterialTheme.typography.bodySmall,
            color = colors.textPrimary,
            textAlign = androidx.compose.ui.text.style.TextAlign.End,
        )
    }
}

private fun formatFingerprint(fingerprint: String): String =
    fingerprint.uppercase().chunked(4).joinToString(" ")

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
