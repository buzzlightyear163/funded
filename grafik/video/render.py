# Renders stage.html into one mp4 per scene, then joins them with the concat demuxer.
import os, subprocess
from playwright.sync_api import sync_playwright
FPS, OUT = 30, "/home/claude/funded/video/out"
os.makedirs(OUT, exist_ok=True)
ENC = ["-c:v", "libx264", "-crf", "18", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-r", str(FPS)]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    pg = b.new_page(viewport={"width": 1920, "height": 1080})
    pg.goto("file:///home/claude/funded/video/stage.html"); pg.wait_for_timeout(800)
    scenes = pg.evaluate("Object.entries(SCENES)")
    files = []
    for name, (a, z) in scenes:
        n = round((z - a) * FPS)
        tmp, final = f"{OUT}/{name}.tmp.mp4", f"{OUT}/{name}.mp4"
        ff = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", str(FPS), "-c:v", "mjpeg", "-i", "-", *ENC, tmp], stdin=subprocess.PIPE)
        for i in range(n):
            pg.evaluate(f"render({a + i / FPS})")
            ff.stdin.write(pg.screenshot(type="jpeg", quality=92))
        ff.stdin.close()
        if ff.wait() == 0: os.replace(tmp, final); files.append(final); print("scene", name, n, "frames")
        else: raise SystemExit("ffmpeg failed on " + name)
    b.close()
with open(f"{OUT}/list.txt", "w") as f: f.write("".join(f"file '{x}'\n" for x in files))
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", f"{OUT}/list.txt", "-c", "copy", "-movflags", "+faststart", f"{OUT}/funded-launch.tmp.mp4"], check=True)
os.replace(f"{OUT}/funded-launch.tmp.mp4", f"{OUT}/funded-launch.mp4")
print("done")
