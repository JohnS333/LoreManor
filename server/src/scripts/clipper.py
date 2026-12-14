import subprocess
import sys
import os


def download_and_clip(url, start_time, end_time, output_filename):
    """Download only the requested time range from YouTube into an MP4 clip."""
    if os.path.exists(output_filename):
        os.remove(output_filename)

    section = f"*{start_time}-{end_time}"
    cmd = [
        "yt-dlp",
        "--js-runtimes", "node",
        "--download-sections", section,
        "--force-keyframes-at-cuts",
        "-f", "bestvideo[vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best",
        "--merge-output-format", "mp4",
        "-o", output_filename,
        url,
    ]
    subprocess.run(cmd, check=True)


if __name__ == "__main__":
    if len(sys.argv) < 4 or len(sys.argv) > 5:
        print("Usage: python clipper.py <youtube_url> <start_time> <end_time> [output_filename]")
        print("Example: python clipper.py https://youtu.be/xxxx 00:01:00 00:02:00 my_clip")
        sys.exit(1)

    url = sys.argv[1].split("&", 1)[0]
    start_time = sys.argv[2]
    end_time = sys.argv[3]
    if len(sys.argv) == 5:
        out_arg = sys.argv[4]
        output_filename = out_arg if out_arg.lower().endswith(".mp4") else out_arg + ".mp4"
    else:
        output_filename = "output_clip.mp4"

    download_and_clip(url, start_time, end_time, output_filename)
    print(f"Clip saved as {output_filename}")
