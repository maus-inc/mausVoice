package com.mausvoice.mobile.core

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class SyncMergeTest {
    private fun record(
        id: String = "rec-1",
        updatedAt: String = "2026-01-01T00:00:00.000Z",
        originDeviceId: String = "phone",
        originSeq: Long = 1,
        deleted: Boolean = false,
        deletionSeq: Long? = null,
    ) = SyncRecord(
        groupId = SyncGroupId.HISTORY,
        schemaVersion = 1,
        id = id,
        originDeviceId = originDeviceId,
        originSeq = originSeq,
        updatedAt = updatedAt,
        deleted = deleted,
        deletionSeq = deletionSeq,
        payload = JsonPrimitive("text"),
    )

    @Test
    fun newerTimestampWins() {
        val existing = record(updatedAt = "2026-01-01T00:00:00.000Z")
        val incoming = record(updatedAt = "2026-01-02T00:00:00.000Z")
        assertEquals(incoming, SyncMerge.resolve(existing, incoming, SyncPolicy.LWW))
    }

    @Test
    fun olderTimestampLoses() {
        val existing = record(updatedAt = "2026-01-02T00:00:00.000Z")
        val incoming = record(updatedAt = "2026-01-01T00:00:00.000Z")
        assertEquals(existing, SyncMerge.resolve(existing, incoming, SyncPolicy.LWW))
    }

    @Test
    fun deviceIdBreaksTimestampTie() {
        val existing = record(originDeviceId = "aaa")
        val incoming = record(originDeviceId = "bbb")
        assertEquals(incoming, SyncMerge.resolve(existing, incoming, SyncPolicy.LWW))
    }

    @Test
    fun deletionWinsExactTie() {
        val existing = record(deleted = false)
        val incoming = record(deleted = true, deletionSeq = 2)
        assertEquals(incoming, SyncMerge.resolve(existing, incoming, SyncPolicy.LWW))
    }

    @Test
    fun resolvingTheSameRecordIsIdempotent() {
        val existing = record()
        assertEquals(existing, SyncMerge.resolve(existing, existing, SyncPolicy.LWW))
    }

    @Test
    fun appendOnlyKeepsTheOriginalUnlessADeletionArrives() {
        val existing = record()
        val edit = record(originSeq = 9)
        assertEquals(existing, SyncMerge.resolve(existing, edit, SyncPolicy.APPEND_ONLY))
        val deletion = record(deleted = true, deletionSeq = 3)
        assertEquals(deletion, SyncMerge.resolve(existing, deletion, SyncPolicy.APPEND_ONLY))
    }
}

class DictationStateMachineTest {
    @Test
    fun happyPathReachesDone() {
        val machine = DictationStateMachine()
        assertIs<DictationState.Recording>(machine.on(DictationEvent.Start))
        assertIs<DictationState.Transcribing>(machine.on(DictationEvent.StopRequested))
        assertIs<DictationState.Inserting>(
            machine.on(DictationEvent.TranscriptReady("hello", postProcessing = false)),
        )
        assertIs<DictationState.Done>(machine.on(DictationEvent.Inserted))
    }

    @Test
    fun postProcessingPathReachesDone() {
        val machine = DictationStateMachine(DictationState.Recording)
        machine.on(DictationEvent.StopRequested)
        assertIs<DictationState.PostProcessing>(
            machine.on(DictationEvent.TranscriptReady("hello", postProcessing = true)),
        )
        assertIs<DictationState.Inserting>(machine.on(DictationEvent.PostProcessed))
        assertIs<DictationState.Done>(machine.on(DictationEvent.Inserted))
    }

    @Test
    fun cancelReleasesEveryActiveState() {
        val machine = DictationStateMachine(DictationState.Recording)
        assertIs<DictationState.Cancelled>(machine.on(DictationEvent.Cancel))
        assertIs<DictationState.Recording>(machine.on(DictationEvent.Start))
    }

    @Test
    fun failureIsTerminalUntilTheUserStartsAgain() {
        val machine = DictationStateMachine(DictationState.Recording)
        val error = machine.on(
            DictationEvent.Failed(LinkErrorCode.INTERNAL, "provider failed"),
        )
        assertIs<DictationState.Error>(error)
        assertEquals("provider failed", (error as DictationState.Error).message)
        assertIs<DictationState.Recording>(machine.on(DictationEvent.Start))
    }

    @Test
    fun idleIgnoresStopAndFailure() {
        val machine = DictationStateMachine()
        assertEquals(DictationState.Idle, machine.on(DictationEvent.StopRequested))
        assertEquals(
            DictationState.Idle,
            machine.on(DictationEvent.Failed(LinkErrorCode.INTERNAL, "offline")),
        )
        assertEquals(DictationState.Idle, machine.on(DictationEvent.Cancel))
    }
}

class FieldEligibilityTest {
    private val base = FieldSignals(
        isEditable = true,
        isPassword = false,
        isVisible = true,
        isEnabled = true,
        inputType = 0x00000001,
        packageName = "com.example.app",
        className = "android.widget.EditText",
        isSearchField = false,
        ownPackageName = "com.mausvoice.mobile",
    )

    @Test
    fun ordinaryTextFieldIsEligible() {
        assertEquals(Eligibility.Eligible(compact = false), FieldEligibility.evaluate(base))
    }

    @Test
    fun searchFieldUsesTheCompactControl() {
        assertEquals(
            Eligibility.Eligible(compact = true),
            FieldEligibility.evaluate(base.copy(isSearchField = true)),
        )
    }

    @Test
    fun passwordFieldIsRejected() {
        assertEquals(
            Eligibility.Ineligible(Eligibility.Reason.PASSWORD),
            FieldEligibility.evaluate(base.copy(isPassword = true)),
        )
    }

    @Test
    fun sensitiveInputClassesAreRejected() {
        listOf(0x00000002, 0x00000003, 0x00000004).forEach { inputType ->
            assertEquals(
                Eligibility.Ineligible(Eligibility.Reason.SENSITIVE_INPUT_TYPE),
                FieldEligibility.evaluate(base.copy(inputType = inputType)),
            )
        }
        assertEquals(
            Eligibility.Ineligible(Eligibility.Reason.SENSITIVE_INPUT_TYPE),
            FieldEligibility.evaluate(base.copy(inputType = 0x00000081)),
        )
    }

    @Test
    fun ownAppIsRejected() {
        assertEquals(
            Eligibility.Ineligible(Eligibility.Reason.OWN_APP),
            FieldEligibility.evaluate(base.copy(packageName = "com.mausvoice.mobile")),
        )
    }

    @Test
    fun hiddenDisabledAndReadOnlyFieldsAreRejected() {
        assertEquals(
            Eligibility.Ineligible(Eligibility.Reason.HIDDEN),
            FieldEligibility.evaluate(base.copy(isVisible = false)),
        )
        assertEquals(
            Eligibility.Ineligible(Eligibility.Reason.DISABLED),
            FieldEligibility.evaluate(base.copy(isEnabled = false)),
        )
        assertEquals(
            Eligibility.Ineligible(Eligibility.Reason.NOT_EDITABLE),
            FieldEligibility.evaluate(base.copy(isEditable = false)),
        )
    }
}

class TextInsertionPlannerTest {
    @Test
    fun insertsAtTheCursor() {
        val plan = TextInsertionPlanner.plan("Hello world", 6, 6, "there ") as InsertionPlan.Replace
        assertEquals("Hello there world", plan.newText)
        assertEquals(12, plan.selectionStart)
        assertEquals(12, plan.selectionEnd)
    }

    @Test
    fun replacesASelection() {
        val plan = TextInsertionPlanner.plan("Hello world", 6, 11, "there") as InsertionPlan.Replace
        assertEquals("Hello there", plan.newText)
        assertEquals(11, plan.selectionStart)
    }

    @Test
    fun appendsAtTheEnd() {
        val plan = TextInsertionPlanner.plan("Hello", 5, 5, " world") as InsertionPlan.Replace
        assertEquals("Hello world", plan.newText)
        assertEquals(11, plan.selectionEnd)
    }

    @Test
    fun keepsSurrogatePairsIntact() {
        val plan = TextInsertionPlanner.plan("a😀b", 1, 3, "x") as InsertionPlan.Replace
        assertEquals("axb", plan.newText)
        assertEquals(2, plan.selectionStart)
    }

    @Test
    fun invalidSelectionsAreUnsupported() {
        assertEquals(InsertionPlan.Unsupported, TextInsertionPlanner.plan("abc", -1, 0, "x"))
        assertEquals(InsertionPlan.Unsupported, TextInsertionPlanner.plan("abc", 2, 1, "x"))
        assertEquals(InsertionPlan.Unsupported, TextInsertionPlanner.plan("abc", 0, 4, "x"))
    }
}

class ReconnectBackoffTest {
    @Test
    fun delayGrowsExponentiallyAndCaps() {
        assertEquals(500L, ReconnectBackoff.delayMs(0, randomValue = 0.5))
        assertEquals(1_000L, ReconnectBackoff.delayMs(1, randomValue = 0.5))
        assertEquals(30_000L, ReconnectBackoff.delayMs(20, randomValue = 0.5))
    }

    @Test
    fun jitterStaysWithinTwentyPercent() {
        assertEquals(400L, ReconnectBackoff.delayMs(0, randomValue = 0.0))
        assertEquals(600L, ReconnectBackoff.delayMs(0, randomValue = 1.0))
    }

    @Test
    fun negativeAttemptsBehaveLikeTheFirst() {
        assertEquals(500L, ReconnectBackoff.delayMs(-4, randomValue = 0.5))
    }
}

class SpokenCommandsTest {
    @Test
    fun insertsPunctuationOnlyWhenAsked() {
        assertEquals(
            "hello, world.",
            SpokenCommands.apply("hello insert comma world insert period"),
        )
        assertEquals(
            "Are you ready?",
            SpokenCommands.apply("Are you ready insert question mark"),
        )
    }

    @Test
    fun createsNewLines() {
        assertEquals("one\n\ntwo", SpokenCommands.apply("one new paragraph two"))
        assertEquals("one\ntwo", SpokenCommands.apply("one new line two"))
    }

    @Test
    fun leavesOrdinaryWordsAlone() {
        assertEquals(
            "The period is long, and the comma is short.",
            SpokenCommands.apply("The period is long, and the comma is short."),
        )
    }
}

class CanonicalJsonTest {
    @Test
    fun keysAreSortedAndIntegralNumbersLoseTheDecimal() {
        val value = buildJsonObject {
            put("b", 2)
            put("a", 1.0)
        }
        assertEquals("""{"a":1,"b":2}""", CanonicalJson.encode(value))
    }

    @Test
    fun stringsUseTheMandatoryEscapes() {
        val value = buildJsonObject {
            put("line", "one\ntwo")
            put("quote", "a\"b")
        }
        assertEquals(
            """{"line":"one\ntwo","quote":"a\"b"}""",
            CanonicalJson.encode(value),
        )
    }

    @Test
    fun arraysKeepTheirOrder() {
        val value = kotlinx.serialization.json.JsonArray(
            listOf(JsonPrimitive(1), JsonPrimitive(2), JsonPrimitive(3)),
        )
        assertEquals("[1,2,3]", CanonicalJson.encode(value))
    }
}

class LinkCodecTest {
    @Test
    fun roundTripsACommand() {
        val start = DictationStart(
            messageId = "m-1",
            sentAt = "2026-01-01T00:00:00.000Z",
            commandId = "c-1",
            idempotencyKey = "c-1",
        )
        val decoded = LinkCodec.decode(LinkCodec.encode(start))
        assertEquals(start, decoded)
    }

    @Test
    fun unknownKindsAreRejected() {
        assertFailsWith<LinkProtocolException> {
            LinkCodec.decode("""{"kind":"not.a.message","protocolVersion":2}""")
        }
    }
}

class PairingCryptoTest {
    @Test
    fun hmacMatchesTheKnownVector() {
        assertEquals(
            "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8",
            PairingCrypto.hmacSha256Hex(
                "key",
                "The quick brown fox jumps over the lazy dog",
            ),
        )
    }

    @Test
    fun proofComparisonIsCaseInsensitiveAndRejectsMismatch() {
        assertTrue(PairingCrypto.verifyProof("ABCDEF", "abcdef"))
        assertFalse(PairingCrypto.verifyProof("abcdef", "abcdee"))
        assertFalse(PairingCrypto.verifyProof("abc", "abcdef"))
        assertFalse(PairingCrypto.verifyProof("zzzz", "zzzz"))
    }

    @Test
    fun randomHexHasTheRequestedLengthAndChanges() {
        val first = PairingCrypto.randomHex(16)
        val second = PairingCrypto.randomHex(16)
        assertEquals(32, first.length)
        assertTrue(first != second)
    }

    @Test
    fun proofMessagesBindEveryNonceAndIdentity() {
        val message = PairingCrypto.pairingProofMessage("s", "c", "phone", "desktop")
        assertTrue(message.contains("mausvoice-link-pair-v2"))
        assertTrue(message.contains("|s|c|phone|desktop"))
    }
}

class CommandAuthorizationTest {
    private val start = DictationStart(
        messageId = "m-1",
        sentAt = "2026-01-01T00:00:00.000Z",
        commandId = "c-1",
        idempotencyKey = "c-1",
    )

    @Test
    fun commandsRequireTheirScope() {
        assertFalse(CommandAuthorization.isAuthorized(start, emptySet()))
        assertTrue(
            CommandAuthorization.isAuthorized(
                start,
                setOf(LinkCapability.DICTATION_CONTROL),
            ),
        )
    }

    @Test
    fun dictionaryPushesAlsoRequireDictionaryManagement() {
        val push = SyncPush(
            messageId = "m-2",
            sentAt = "2026-01-01T00:00:00.000Z",
            batchId = "b-1",
            idempotencyKey = "b-1",
            groupId = SyncGroupId.DICTIONARY,
            records = listOf(
                SyncRecord(
                    groupId = SyncGroupId.DICTIONARY,
                    schemaVersion = 1,
                    id = "d-1",
                    originDeviceId = "phone",
                    originSeq = 1,
                    updatedAt = "2026-01-01T00:00:00.000Z",
                    deleted = false,
                    deletionSeq = null,
                    payload = JsonPrimitive("term"),
                ),
            ),
        )
        assertFalse(CommandAuthorization.isAuthorized(push, setOf(LinkCapability.SYNC)))
        assertTrue(
            CommandAuthorization.isAuthorized(
                push,
                setOf(LinkCapability.SYNC, LinkCapability.DICTIONARY_MANAGE),
            ),
        )
    }

    @Test
    fun acknowledgementsAndHandshakeMessagesAreAlwaysAllowed() {
        assertTrue(
            CommandAuthorization.isAuthorized(
                TextAck(
                    messageId = "m-3",
                    sentAt = "2026-01-01T00:00:00.000Z",
                    eventId = "e-1",
                    sequence = 1,
                    deliveredAt = "2026-01-01T00:00:01.000Z",
                ),
                emptySet(),
            ),
        )
        assertTrue(
            CommandAuthorization.isAuthorized(
                SessionWelcome(
                    messageId = "m-4",
                    sentAt = "2026-01-01T00:00:00.000Z",
                    sessionId = "s-1",
                    serverId = "desktop",
                    scopes = emptyList(),
                    heartbeatIntervalMs = 15_000,
                ),
                emptySet(),
            ),
        )
    }

    @Test
    fun unknownCommandsAreRejectedByDefault() {
        assertFalse(
            CommandAuthorization.isAuthorized(
                SettingsGet(
                    messageId = "m-5",
                    sentAt = "2026-01-01T00:00:00.000Z",
                    requestId = "r-1",
                    keys = listOf("dictation.language"),
                ),
                emptySet(),
            ),
        )
    }
}

class RemoteControlPolicyTest {
    private val text = TextDeliver(
        messageId = "m-1",
        sentAt = "2026-01-01T00:00:00.000Z",
        eventId = "e-1",
        idempotencyKey = "e-1",
        text = "hello",
        route = TextRoute.FOCUSED,
        sequence = 1,
    )

    @Test
    fun textDeliveryNeedsExplicitConsent() {
        assertFalse(RemoteControlPolicy.allows(text, RemoteControlConsent(), syncEnabled = true))
        assertTrue(
            RemoteControlPolicy.allows(
                text,
                RemoteControlConsent(allowTextDelivery = true),
                syncEnabled = false,
            ),
        )
    }

    @Test
    fun settingsNeedExplicitConsent() {
        val update = SettingsUpdate(
            messageId = "m-2",
            sentAt = "2026-01-01T00:00:00.000Z",
            commandId = "c-1",
            idempotencyKey = "c-1",
            values = emptyMap(),
        )
        assertFalse(RemoteControlPolicy.allows(update, RemoteControlConsent(), syncEnabled = true))
        assertTrue(
            RemoteControlPolicy.allows(
                update,
                RemoteControlConsent(allowSettings = true),
                syncEnabled = false,
            ),
        )
    }

    @Test
    fun remoteDictationStartIsDeniedUntilTheDesktopHostExists() {
        val start = DictationStart(
            messageId = "m-7",
            sentAt = "2026-01-01T00:00:00.000Z",
            commandId = "c-3",
            idempotencyKey = "c-3",
        )
        assertFalse(RemoteControlPolicy.allows(start, RemoteControlConsent(), syncEnabled = true))
    }

    @Test
    fun syncMessagesFollowTheSyncSwitch() {
        val pull = SyncPull(
            messageId = "m-3",
            sentAt = "2026-01-01T00:00:00.000Z",
            requestId = "r-1",
            groupId = SyncGroupId.HISTORY,
            cursor = null,
            limit = 200,
        )
        assertFalse(RemoteControlPolicy.allows(pull, RemoteControlConsent(), syncEnabled = false))
        assertTrue(RemoteControlPolicy.allows(pull, RemoteControlConsent(), syncEnabled = true))
    }

    @Test
    fun revocationAndSessionEndAreAlwaysAccepted() {
        val revoke = DeviceRevoke(
            messageId = "m-4",
            sentAt = "2026-01-01T00:00:00.000Z",
            commandId = "c-2",
            deviceId = "phone",
        )
        val bye = SessionBye(
            messageId = "m-5",
            sentAt = "2026-01-01T00:00:00.000Z",
            sessionId = "s-1",
            reason = "done",
        )
        assertTrue(RemoteControlPolicy.allows(revoke, RemoteControlConsent(), syncEnabled = false))
        assertTrue(RemoteControlPolicy.allows(bye, RemoteControlConsent(), syncEnabled = false))
    }

    @Test
    fun desktopResponsesAreAcceptedWithoutExtraConsent() {
        val state = DictationStateMessage(
            messageId = "m-8",
            sentAt = "2026-01-01T00:00:00.000Z",
            commandId = "c-4",
            state = DictationStateName.RECORDING,
            sequence = 1,
            interimText = null,
            finalText = null,
            errorCode = null,
        )
        val value = SettingsValue(
            messageId = "m-9",
            sentAt = "2026-01-01T00:00:00.000Z",
            requestId = "r-3",
            values = mapOf("dictation.language" to JsonPrimitive("en")),
        )
        assertTrue(RemoteControlPolicy.allows(state, RemoteControlConsent(), syncEnabled = false))
        assertTrue(RemoteControlPolicy.allows(value, RemoteControlConsent(), syncEnabled = false))
    }

    @Test
    fun unknownMessagesAreRejectedByDefault() {
        val unknown = SettingsGet(
            messageId = "m-6",
            sentAt = "2026-01-01T00:00:00.000Z",
            requestId = "r-2",
            keys = emptyList(),
        )
        assertFalse(RemoteControlPolicy.allows(unknown, RemoteControlConsent(), syncEnabled = true))
    }
}

class OfflineQueuePersistenceTest {
    private class MemoryStore : OfflineQueueStore {
        var records: List<SyncRecord> = emptyList()
        override fun load(): List<SyncRecord> = records
        override fun save(records: List<SyncRecord>) {
            this.records = records
        }
    }

    private fun record(id: String) = SyncRecord(
        groupId = SyncGroupId.DICTIONARY,
        schemaVersion = 1,
        id = id,
        originDeviceId = "phone",
        originSeq = 1,
        updatedAt = "2026-01-01T00:00:00.000Z",
        deleted = false,
        deletionSeq = null,
        payload = JsonPrimitive("term"),
    )

    @Test
    fun queuedChangesSurviveARestart() {
        val store = MemoryStore()
        val queue = OfflineChangeQueue(store = store)
        queue.enqueue(record("term-1"))
        val reloaded = OfflineChangeQueue(store = store)
        assertEquals(1, reloaded.size())
        assertEquals("term-1", reloaded.peek(10).single().id)
    }

    @Test
    fun acknowledgedChangesDoNotReturnAfterARestart() {
        val store = MemoryStore()
        val queue = OfflineChangeQueue(store = store)
        val record = record("term-2")
        queue.enqueue(record)
        queue.acknowledge(listOf(record))
        val reloaded = OfflineChangeQueue(store = store)
        assertEquals(0, reloaded.size())
    }

    @Test
    fun oneGroupCannotStarveAnother() {
        val queue = OfflineChangeQueue()
        repeat(10) { queue.enqueue(record("dictionary-$it")) }
        val replacement = SyncMergeTestRecord.replacement("replacement-1")
        queue.enqueue(replacement)
        assertEquals(1, queue.peekGroup(SyncGroupId.REPLACEMENTS, 5).size)
    }
}

private object SyncMergeTestRecord {
    fun replacement(id: String) = SyncRecord(
        groupId = SyncGroupId.REPLACEMENTS,
        schemaVersion = 1,
        id = id,
        originDeviceId = "phone",
        originSeq = 1,
        updatedAt = "2026-01-01T00:00:00.000Z",
        deleted = false,
        deletionSeq = null,
        payload = JsonPrimitive("rule"),
    )
}

class SyncSequenceTest {
    @Test
    fun localChangesGetDistinctIncreasingSequences() {
        val engine = com.mausvoice.mobile.sync.SyncEngine(
            com.mausvoice.mobile.data.InMemorySyncStore(),
            OfflineChangeQueue(),
            "phone",
        )
        val first = engine.recordLocal(SyncGroupId.DICTIONARY, "a", JsonPrimitive("a"))
        val second = engine.recordLocal(SyncGroupId.DICTIONARY, "b", JsonPrimitive("b"))
        assertEquals(1, first.originSeq)
        assertEquals(2, second.originSeq)
    }
}

class SyncIncomingValidationTest {
    private fun record(group: SyncGroupId, id: String) = SyncRecord(
        groupId = group,
        schemaVersion = 1,
        id = id,
        originDeviceId = "desktop",
        originSeq = 1,
        updatedAt = "2026-01-01T00:00:00.000Z",
        deleted = false,
        deletionSeq = null,
        payload = JsonPrimitive("value"),
    )

    @Test
    fun recordsFromAnotherGroupAreRejected() {
        val store = com.mausvoice.mobile.data.InMemorySyncStore()
        val engine = com.mausvoice.mobile.sync.SyncEngine(
            store,
            OfflineChangeQueue(),
            "phone",
        )
        val result = engine.applyIncoming(
            listOf(record(SyncGroupId.HISTORY, "history-1")),
            SyncGroupId.DICTIONARY,
        )
        assertEquals(0, result.applied)
        assertEquals(1, result.rejected)
        assertEquals(null, store.get(SyncGroupId.HISTORY, "history-1"))
    }

    @Test
    fun aBatchAppliesEveryRecordInOneCommit() {
        val store = com.mausvoice.mobile.data.InMemorySyncStore()
        val engine = com.mausvoice.mobile.sync.SyncEngine(
            store,
            OfflineChangeQueue(),
            "phone",
        )
        val records = listOf(
            record(SyncGroupId.DICTIONARY, "one"),
            record(SyncGroupId.DICTIONARY, "two"),
        )
        val result = engine.applyIncoming(records, SyncGroupId.DICTIONARY)
        assertEquals(2, result.applied)
        assertEquals(0, result.rejected)
        assertEquals(2, store.list(SyncGroupId.DICTIONARY).size)
    }
}
