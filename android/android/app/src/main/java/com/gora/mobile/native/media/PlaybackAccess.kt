package com.gora.mobile.native.media

/** A-02: who may drive [PlaybackService]'s session (pure, JVM-tested). */
object PlaybackAccess {
    /** The controller is this app: same package AND same UID (a spoofed package name from another UID does not count). */
    fun isOwn(controllerPackage: String, ownPackage: String, controllerUid: Int, ownUid: Int) = controllerPackage == ownPackage && controllerUid == ownUid
    /** Our own UI, the system media notification, or a controller Media3 marks as trusted (system apps holding MEDIA_CONTENT_CONTROL). */
    fun mayConnect(own: Boolean, trusted: Boolean, notificationController: Boolean) = own || trusted || notificationController
    /** Only our own UI queues items: `gora://` makes the service fetch with the device token. */
    fun mayAddItems(own: Boolean) = own
}
