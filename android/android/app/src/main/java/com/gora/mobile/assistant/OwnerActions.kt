package com.gora.mobile.assistant

import java.util.UUID

/** Typed local phone actions only: no server text, Intent or URI is ever decoded into an action. */
sealed interface OwnerAction {
  data object Permissions : OwnerAction
  data class Dial(val number: String) : OwnerAction {
    init { require(number.matches(Regex("\\+?[0-9]{3,15}"))) }
  }
}

data class ActionConfirmation(val id: String, val action: OwnerAction, val expiresAt: Long)

/** One pending one-shot ticket valid for 60 s; cleared on lock/background. Confirmation itself is a JS dialog. */
class OwnerActionBroker(private val clock: () -> Long = { System.nanoTime() / 1_000_000 }) {
  private var pending: ActionConfirmation? = null

  @Synchronized fun propose(action: OwnerAction): ActionConfirmation =
    ActionConfirmation(UUID.randomUUID().toString(), action, clock() + 60_000).also { pending = it }

  @Synchronized fun confirm(id: String): OwnerAction {
    val value = pending ?: throw VoiceFailure("ACTION_CONFIRMATION_REQUIRED")
    pending = null
    if (value.id != id || clock() > value.expiresAt) throw VoiceFailure("ACTION_CONFIRMATION_EXPIRED")
    return value.action
  }

  @Synchronized fun clear() { pending = null }
}
