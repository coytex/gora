"""Gora mobile preview: runs INSIDE the device container (image gora-android-ui35). Starts a virtual display, an Android
emulator and a VNC-over-websocket bridge for the Preview panel. Configuration comes from GM_* environment variables only.
Status is written to /state/status.json so the host can read it without exec."""
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

SDK = Path("/opt/android-sdk")
STATE = Path("/state")
ADB = str(SDK / "platform-tools/adb")
EMULATOR = str(SDK / "emulator/emulator")
SERIAL = "emulator-5554"
WEB = Path("/tmp/gm-web")


def env_int(name, default, low, high):
    try:
        value = int(os.environ.get(name, default))
    except ValueError:
        value = default
    return max(low, min(high, value))


def status(state, **extra):
    data = {"state": state, "at": int(time.time()), **extra}
    tmp = STATE / "status.json.tmp"
    tmp.write_text(json.dumps(data))
    tmp.replace(STATE / "status.json")


def main():
    width = env_int("GM_WIDTH", 720, 320, 2400)
    height = env_int("GM_HEIGHT", 1440, 480, 2800)
    density = env_int("GM_DPI", 320, 120, 640)
    max_seconds = env_int("GM_MAX_SECONDS", 14400, 300, 14400)
    name = "Gora_%dx%d_%d" % (width, height, density)
    status("starting")
    # The screen stream is opened only with the per-device secret the host wrote next to this script: no secret, no stream.
    try:
        secret = Path("/opt/gora-mobile/token").read_text().strip()
    except OSError:
        secret = ""
    if not re.fullmatch(r"[A-Za-z0-9]{32,128}", secret):
        status("failed", code="NO_TOKEN", message="the stream secret is missing")
        return 4
    if not os.access("/dev/kvm", os.R_OK | os.W_OK):
        status("failed", code="NO_KVM", message="/dev/kvm is not usable inside the container")
        return 3
    for sub in ["home", "android-user", "avd", "logs"]:
        (STATE / sub).mkdir(mode=0o700, exist_ok=True)
    os.environ.update({"DISPLAY": ":99", "HOME": "/state/home", "ANDROID_HOME": str(SDK), "ANDROID_SDK_ROOT": str(SDK),
                       "ANDROID_USER_HOME": "/state/android-user", "ANDROID_EMULATOR_HOME": "/state/android-user",
                       "ANDROID_AVD_HOME": "/state/avd", "XDG_RUNTIME_DIR": "/tmp/xdg", "QT_X11_NO_MITSHM": "1"})
    Path("/tmp/xdg").mkdir(mode=0o700, exist_ok=True)
    avd = STATE / "avd" / (name + ".avd")
    avd.mkdir(mode=0o700, exist_ok=True)
    config = avd / "config.ini"
    if not config.exists():
        props = {"AvdId": name, "avd.ini.displayname": name, "abi.type": "x86_64", "hw.cpu.arch": "x86_64", "hw.cpu.ncore": "2",
                 "hw.ramSize": "2048", "hw.lcd.width": str(width), "hw.lcd.height": str(height), "hw.lcd.density": str(density),
                 "hw.keyboard": "yes", "hw.gpu.enabled": "yes", "hw.gpu.mode": "swiftshader_indirect", "hw.audioInput": "no",
                 "hw.audioOutput": "no", "hw.gps": "no", "hw.camera.back": "none", "hw.camera.front": "none",
                 "disk.dataPartition.size": "4G", "image.sysdir.1": str(SDK / "system-images/android-35/default/x86_64/") + "/",
                 "tag.id": "default", "target": "android-35", "showDeviceFrame": "no"}
        config.write_text("\n".join("%s=%s" % kv for kv in props.items()) + "\n")
    ini = STATE / "avd" / (name + ".ini")
    if not ini.exists():
        ini.write_text("avd.ini.encoding=UTF-8\npath=%s\ntarget=android-35\n" % avd)
    # The web root: noVNC from the image plus our own page.
    WEB.mkdir(exist_ok=True)
    for entry in ["core", "vendor"]:
        link = WEB / entry
        if not link.exists():
            link.symlink_to("/usr/share/novnc/" + entry)
    (WEB / "index.html").write_text(Path("/opt/gora-mobile/index.html").read_text())

    children = []
    stopping = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopping.set())
    signal.signal(signal.SIGINT, lambda *_: stopping.set())
    logdir = STATE / "logs"

    def launch(label, argv):
        log = open(logdir / (label + ".log"), "wb")
        child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        children.append((label, child))
        return child

    started = time.monotonic()
    try:
        screen_w, screen_h = width + 400, height + 400
        launch("xvfb", ["Xvfb", ":99", "-screen", "0", "%dx%dx24" % (screen_w, screen_h), "-nolisten", "tcp", "-ac"])
        for _ in range(60):
            if subprocess.run(["xdpyinfo", "-display", ":99"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
                break
            time.sleep(0.25)
        else:
            raise RuntimeError("XVFB_NOT_READY")
        launch("emulator", [EMULATOR, "-avd", name, "-accel", "on", "-gpu", "swiftshader_indirect", "-memory", "2048", "-cores", "2",
                            "-no-snapshot", "-no-audio", "-no-boot-anim", "-no-metrics", "-camera-back", "none", "-camera-front", "none",
                            "-port", "5554"])
        status("booting")
        deadline = time.monotonic() + 300
        while True:
            if stopping.is_set():
                return 0
            if any(child.poll() is not None for _, child in children):
                raise RuntimeError("PROCESS_EXITED")
            if time.monotonic() > deadline:
                raise RuntimeError("BOOT_TIMEOUT")
            try:
                probe = subprocess.run([ADB, "-s", SERIAL, "shell", "getprop", "sys.boot_completed"], capture_output=True, text=True, timeout=6)
                if probe.returncode == 0 and probe.stdout.strip() == "1":
                    break
            except subprocess.TimeoutExpired:
                pass
            time.sleep(2)
        subprocess.run([ADB, "-s", SERIAL, "shell", "settings", "put", "global", "window_animation_scale", "0.5"], capture_output=True, timeout=10)
        geometry = None
        vnc = None
        launch_web = True
        while not stopping.is_set() and time.monotonic() - started < max_seconds:
            for label, child in list(children):
                if child.poll() is not None and label != "x11vnc":
                    raise RuntimeError("PROCESS_EXITED")
            now_geometry = window_geometry()
            if now_geometry and now_geometry != geometry:
                # The window changed size (first start, rotation): the VNC server follows it with a new clip; viewers reconnect.
                geometry = now_geometry
                if vnc is not None and vnc.poll() is None:
                    vnc.terminate()
                    try:
                        vnc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        vnc.kill()
                    children[:] = [(l, c) for l, c in children if c is not vnc]
                vnc = launch("x11vnc", ["x11vnc", "-display", ":99", "-rfbport", "5900", "-localhost", "-nopw", "-forever", "-shared", "-nosel",
                                        "-input", "KMB", "-nobell", "-noxdamage", "-cursor", "arrow", "-clip", "%dx%d+%d+%d" % geometry])
                if launch_web:
                    launch_web = False
                    tokens = Path("/tmp/gm-tokens")
                    tokens.write_text("%s: 127.0.0.1:5900\n" % secret)
                    tokens.chmod(0o600)
                    launch("websockify", ["websockify", "--web=" + str(WEB), "--token-plugin=ReadOnlyTokenFile", "--token-source=" + str(tokens), "0.0.0.0:6080"])
                status("ready", width=width, height=height, clip=list(geometry))
            time.sleep(1)
        return 0
    except Exception as error:  # noqa: BLE001
        status("failed", code=str(error)[:60], message="device failed: %s" % str(error)[:200])
        return 1
    finally:
        try:
            subprocess.run([ADB, "-s", SERIAL, "emu", "kill"], timeout=8, capture_output=True)
        except Exception:  # noqa: BLE001
            pass
        for _, child in reversed(children):
            if child.poll() is None:
                child.terminate()
        for _, child in reversed(children):
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()


def window_geometry():
    """The emulator's phone screen inside the X window: the biggest window below the root, minus its tool strip."""
    try:
        tree = subprocess.run(["xwininfo", "-root", "-tree"], capture_output=True, text=True, timeout=5).stdout
    except Exception:  # noqa: BLE001
        return None
    best = None
    for line in tree.splitlines():
        match = re.search(r"(\d+)x(\d+)\+(-?\d+)\+(-?\d+)\s+\+(-?\d+)\+(-?\d+)", line)
        if not match or "Android Emulator" not in line:
            continue
        w, h, _x, _y, ax, ay = map(int, match.groups())
        if best is None or w * h > best[0] * best[1]:
            best = (w, h, ax, ay)
    return best


if __name__ == "__main__":
    sys.exit(main())
