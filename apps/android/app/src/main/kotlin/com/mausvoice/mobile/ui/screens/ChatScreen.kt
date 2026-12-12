package com.mausvoice.mobile.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.mausvoice.mobile.data.ChatMessage
import com.mausvoice.mobile.ui.components.MvEmptyState
import com.mausvoice.mobile.ui.components.MvInlineNote
import com.mausvoice.mobile.ui.components.MvScaffold
import com.mausvoice.mobile.ui.theme.MvSpacing
import com.mausvoice.mobile.ui.theme.mvColors
import com.mausvoice.mobile.ui.viewmodel.AppViewModel

@Composable
fun ChatScreen(viewModel: AppViewModel, onBack: () -> Unit) {
    val colors = mvColors()
    val messages = viewModel.chatMessages
    val listState = rememberLazyListState()
    var input by remember { mutableStateOf("") }

    LaunchedEffect(messages.size, viewModel.chatBusy) {
        val target = if (viewModel.chatBusy) messages.size else messages.lastIndex
        if (target >= 0) {
            listState.scrollToItem(target, scrollOffset = Int.MAX_VALUE)
        }
    }

    MvScaffold(
        title = "Chat",
        subtitle = "Replies use your provider and model",
        onBack = onBack,
        actions = {
            TextButton(onClick = { viewModel.clearChat() }) {
                Text("Clear", color = colors.textSecondary)
            }
        },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            if (messages.isEmpty() && !viewModel.chatBusy) {
                Box(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    MvEmptyState(
                        title = "A quiet chat",
                        body = "Ask for a rewrite, a summary or a draft. Messages stay on this phone and sync with your desktop when the link is on.",
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    state = listState,
                    contentPadding = PaddingValues(MvSpacing.lg),
                    verticalArrangement = Arrangement.Bottom,
                ) {
                    items(messages, key = { it.id }) { message ->
                        Box(modifier = Modifier.padding(bottom = MvSpacing.sm)) {
                            ChatBubble(message)
                        }
                    }
                    if (viewModel.chatBusy) {
                        item(key = "thinking") {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.padding(MvSpacing.sm),
                            ) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = colors.textSecondary,
                                )
                                Text(
                                    "Thinking",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary,
                                )
                            }
                        }
                    }
                }
            }
            if (viewModel.chatError != null) {
                Column(modifier = Modifier.padding(horizontal = MvSpacing.lg)) {
                    MvInlineNote(viewModel.chatError ?: "")
                }
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(MvSpacing.lg),
                horizontalArrangement = Arrangement.spacedBy(MvSpacing.sm),
                verticalAlignment = Alignment.Bottom,
            ) {
                OutlinedTextField(
                    value = input,
                    onValueChange = { input = it },
                    modifier = Modifier.weight(1f),
                    placeholder = {
                        Text("Ask anything", color = colors.textDisabled)
                    },
                    maxLines = 4,
                    shape = MaterialTheme.shapes.small,
                    textStyle = MaterialTheme.typography.bodyLarge,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = colors.level1,
                        unfocusedContainerColor = colors.level1,
                        focusedBorderColor = colors.textPrimary,
                        unfocusedBorderColor = colors.hairline,
                        cursorColor = colors.textPrimary,
                        focusedTextColor = colors.textPrimary,
                        unfocusedTextColor = colors.textPrimary,
                    ),
                )
                IconButton(
                    onClick = {
                        val text = input
                        input = ""
                        viewModel.sendChat(text)
                    },
                    enabled = input.isNotBlank() && !viewModel.chatBusy,
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.Send,
                        contentDescription = "Send message",
                        tint = if (input.isNotBlank() && !viewModel.chatBusy) colors.textPrimary else colors.textDisabled,
                    )
                }
            }
        }
    }
}

@Composable
private fun ChatBubble(message: ChatMessage) {
    val colors = mvColors()
    val isUser = message.role == "user"
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
    ) {
        Surface(
            color = if (isUser) colors.level2 else colors.level1,
            shape = MaterialTheme.shapes.medium,
            border = BorderStroke(1.dp, colors.hairline),
            modifier = Modifier.widthIn(max = 320.dp),
        ) {
            Text(
                text = message.text,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textPrimary,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            )
        }
    }
}
