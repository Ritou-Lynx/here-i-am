package com.memexlab.memex.channels

import com.memexlab.memex.channels.CallAudioRoutePolicy.Action
import com.memexlab.memex.channels.CallAudioRoutePolicy.DeviceKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CallAudioRoutePolicyTest {

    @Test
    fun `wired headset added mid-call routes to it`() {
        assertEquals(
            Action.ROUTE_EXTERNAL,
            CallAudioRoutePolicy.onDevicesAdded(callActive = true, added = listOf(DeviceKind.WIRED)),
        )
    }

    @Test
    fun `usb and bluetooth headsets also route`() {
        assertEquals(
            Action.ROUTE_EXTERNAL,
            CallAudioRoutePolicy.onDevicesAdded(callActive = true, added = listOf(DeviceKind.USB)),
        )
        assertEquals(
            Action.ROUTE_EXTERNAL,
            CallAudioRoutePolicy.onDevicesAdded(callActive = true, added = listOf(DeviceKind.BLUETOOTH)),
        )
    }

    @Test
    fun `no route change outside a call`() {
        assertEquals(
            Action.IGNORE,
            CallAudioRoutePolicy.onDevicesAdded(callActive = false, added = listOf(DeviceKind.WIRED)),
        )
        assertEquals(
            Action.IGNORE,
            CallAudioRoutePolicy.onDevicesRemoved(
                callActive = false,
                removed = listOf(DeviceKind.WIRED),
                remaining = emptyList(),
            ),
        )
    }

    @Test
    fun `builtin device events are ignored`() {
        assertEquals(
            Action.IGNORE,
            CallAudioRoutePolicy.onDevicesAdded(
                callActive = true,
                added = listOf(DeviceKind.SPEAKER, DeviceKind.EARPIECE),
            ),
        )
        assertEquals(
            Action.IGNORE,
            CallAudioRoutePolicy.onDevicesRemoved(
                callActive = true,
                removed = listOf(DeviceKind.EARPIECE),
                remaining = emptyList(),
            ),
        )
    }

    @Test
    fun `unplugging the last external output restores builtin preference`() {
        assertEquals(
            Action.RESTORE_BUILTIN,
            CallAudioRoutePolicy.onDevicesRemoved(
                callActive = true,
                removed = listOf(DeviceKind.WIRED),
                remaining = listOf(DeviceKind.SPEAKER, DeviceKind.EARPIECE),
            ),
        )
    }

    @Test
    fun `unplugging one headset while another remains keeps external route`() {
        assertEquals(
            Action.IGNORE,
            CallAudioRoutePolicy.onDevicesRemoved(
                callActive = true,
                removed = listOf(DeviceKind.WIRED),
                remaining = listOf(DeviceKind.BLUETOOTH, DeviceKind.SPEAKER),
            ),
        )
    }

    @Test
    fun `external preference order is wired then usb then bluetooth`() {
        assertEquals(
            DeviceKind.WIRED,
            CallAudioRoutePolicy.preferredExternal(
                listOf(DeviceKind.BLUETOOTH, DeviceKind.USB, DeviceKind.WIRED),
            ),
        )
        assertEquals(
            DeviceKind.USB,
            CallAudioRoutePolicy.preferredExternal(listOf(DeviceKind.BLUETOOTH, DeviceKind.USB)),
        )
        assertNull(
            CallAudioRoutePolicy.preferredExternal(listOf(DeviceKind.SPEAKER, DeviceKind.EARPIECE)),
        )
    }
}