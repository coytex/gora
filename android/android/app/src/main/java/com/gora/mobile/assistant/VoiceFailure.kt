package com.gora.mobile.assistant

/** Stable bridge error code (09 §1 ErrorCode). Duplicated minimally from live.ProtocolFailure: this package must not depend on WS-03 packages. */
class VoiceFailure(val code: String) : RuntimeException(code)
