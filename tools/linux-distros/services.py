#!/usr/bin/env python3
"""Stands in for a desktop's notification server and tray on the session bus and logs what
arrives, one line per event: `notify <title> | <body>` and `tray <bus name>`.

Usage: services.py <log file>
"""
import sys

import dbus
import dbus.mainloop.glib
import dbus.service
from gi.repository import GLib

NOTIFICATIONS = "org.freedesktop.Notifications"
WATCHER = "org.kde.StatusNotifierWatcher"


def log(line):
    with open(sys.argv[1], "a", encoding="utf-8") as out:
        out.write(line.replace("\n", " ") + "\n")


class Notifications(dbus.service.Object):
    shown = 0

    @dbus.service.method(NOTIFICATIONS, out_signature="as")
    def GetCapabilities(self):
        return ["body", "actions"]

    @dbus.service.method(NOTIFICATIONS, in_signature="susssasa{sv}i", out_signature="u")
    def Notify(self, _app, replaces, _icon, title, body, _actions, _hints, _timeout):
        log(f"notify {title} | {body}")
        self.shown += 1
        return dbus.UInt32(replaces or self.shown)

    @dbus.service.method(NOTIFICATIONS, in_signature="u")
    def CloseNotification(self, _number):
        pass

    @dbus.service.method(NOTIFICATIONS, out_signature="ssss")
    def GetServerInformation(self):
        return ("linux-distros", "hangar", "1", "1.2")


class Watcher(dbus.service.Object):
    @dbus.service.method(WATCHER, in_signature="s", sender_keyword="sender")
    def RegisterStatusNotifierItem(self, service, sender=None):
        log(f"tray {sender} {service}")

    @dbus.service.method(WATCHER, in_signature="s")
    def RegisterStatusNotifierHost(self, _service):
        pass

    @dbus.service.method(dbus.PROPERTIES_IFACE, in_signature="ss", out_signature="v")
    def Get(self, _interface, name):
        return self.GetAll(WATCHER)[name]

    @dbus.service.method(dbus.PROPERTIES_IFACE, in_signature="s", out_signature="a{sv}")
    def GetAll(self, _interface):
        return {
            "IsStatusNotifierHostRegistered": True,
            "ProtocolVersion": dbus.Int32(0),
            "RegisteredStatusNotifierItems": dbus.Array([], signature="s"),
        }


dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
names = [dbus.service.BusName(name, bus) for name in (NOTIFICATIONS, WATCHER)]
objects = [Notifications(bus, "/org/freedesktop/Notifications"), Watcher(bus, "/StatusNotifierWatcher")]
log("ready")
GLib.MainLoop().run()
