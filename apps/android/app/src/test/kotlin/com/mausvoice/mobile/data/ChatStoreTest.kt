package com.mausvoice.mobile.data

import androidx.test.core.app.ApplicationProvider
import com.mausvoice.mobile.preview.PreviewTestApplication
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = PreviewTestApplication::class)
class ChatStoreTest {
    @Test
    fun keepsEveryMessageBeyondTheOldFiveHundredLimit() {
        val store = ChatStore(ApplicationProvider.getApplicationContext())
        store.clear()

        repeat(501) { index -> store.add("user", "message $index") }

        val messages = store.all()
        assertEquals(501, messages.size)
        assertEquals("message 0", messages.first().text)
        assertEquals("message 500", messages.last().text)
    }

    @Test
    fun syncedMessagesAreNotEvicted() {
        val store = ChatStore(ApplicationProvider.getApplicationContext())
        store.clear()

        repeat(501) { index ->
            store.upsertFromSync(
                ChatMessage(
                    id = "synced-$index",
                    role = "assistant",
                    text = "synced $index",
                    createdAtEpochMs = index.toLong(),
                ),
            )
        }

        assertEquals(501, store.all().size)
    }
}
