package com.httpgateway.dialer.telecom

import android.os.Build
import android.telecom.Call
import com.httpgateway.protocol.CallStateMapper
import java.util.ArrayDeque
import java.util.IdentityHashMap
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet

object CallRegistry {
    const val EXTRA_CALL_ID = "com.httpgateway.dialer.CALL_ID"
    data class Entry(val callId: String, val call: Call)

    private data class PendingOutgoing(val callId: String, val number: String, var disconnect: Boolean = false)

    fun interface Listener {
        fun onCallsChanged()
    }

    private val callsById = LinkedHashMap<String, Call>()
    private val idsByCall = IdentityHashMap<Call, String>()
    private val pendingOutgoing = ArrayDeque<PendingOutgoing>()
    private val rejectedCallIds = mutableSetOf<String>()
    private val listeners = CopyOnWriteArraySet<Listener>()

    @Synchronized
    fun reserveOutgoing(callId: String, number: String) {
        pendingOutgoing.removeAll { it.callId == callId }
        pendingOutgoing.addLast(PendingOutgoing(callId, normalize(number)))
    }

    @Synchronized
    fun cancelOutgoingReservation(callId: String) {
        pendingOutgoing.removeAll { it.callId == callId }
    }

    @Synchronized
    fun register(call: Call): Entry {
        idsByCall[call]?.let { return Entry(it, call) }

        val number = normalize(call.details.handle?.schemeSpecificPart.orEmpty())
        val direction = call.details.callDirection
        val explicitId = call.details.intentExtras?.getString(EXTRA_CALL_ID)
        val reserved = if (direction != Call.Details.DIRECTION_INCOMING) {
            pendingOutgoing.firstOrNull { it.callId == explicitId }
                ?: pendingOutgoing.firstOrNull { direction == Call.Details.DIRECTION_OUTGOING && numbersEquivalent(it.number, number) }
        } else {
            null
        }
        if (reserved != null) pendingOutgoing.remove(reserved)
        val callId = reserved?.callId ?: "call_${UUID.randomUUID()}"

        callsById[callId] = call
        idsByCall[call] = callId
        if (reserved?.disconnect == true) call.disconnect()
        notifyListeners()
        return Entry(callId, call)
    }

    @Synchronized
    fun remove(call: Call): String? {
        val callId = idsByCall.remove(call) ?: return null
        callsById.remove(callId)
        rejectedCallIds.remove(callId)
        notifyListeners()
        return callId
    }

    @Synchronized
    fun markRejected(callId: String) {
        rejectedCallIds.add(callId)
    }

    @Synchronized
    fun clearRejected(callId: String) {
        rejectedCallIds.remove(callId)
    }

    @Synchronized
    fun wasRejected(callId: String): Boolean = rejectedCallIds.contains(callId)

    @Synchronized
    fun callIdFor(call: Call): String? = idsByCall[call]

    @Synchronized
    fun get(callId: String): Call? = callsById[callId]

    @Synchronized
    fun snapshot(): List<Entry> = callsById.map { Entry(it.key, it.value) }

    fun stateWireName(call: Call): String = CallStateMapper.fromAndroidState(androidState(call)).wireName

    fun androidState(call: Call): Int = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        call.details.state
    } else {
        @Suppress("DEPRECATION")
        call.state
    }

    fun addListener(listener: Listener) {
        listeners.add(listener)
    }

    fun removeListener(listener: Listener) {
        listeners.remove(listener)
    }

    fun notifyChanged() = notifyListeners()

    @Synchronized
    fun disconnect(callId: String): Boolean {
        val call = callsById[callId]
        if (call != null) call.disconnect()
        else {
            val pending = pendingOutgoing.firstOrNull { it.callId == callId } ?: return false
            pending.disconnect = true
        }
        return true
    }

    private fun notifyListeners() {
        listeners.forEach { it.onCallsChanged() }
    }

    private fun normalize(value: String): String = value.filter { it.isDigit() || it == '+' }

    private fun numbersEquivalent(a: String, b: String): Boolean {
        if (a.isBlank() || b.isBlank()) return false
        val aDigits = a.filter(Char::isDigit)
        val bDigits = b.filter(Char::isDigit)
        return aDigits == bDigits || aDigits.takeLast(10) == bDigits.takeLast(10)
    }
}
