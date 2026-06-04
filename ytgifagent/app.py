import os
import re
import subprocess
from flask import Flask, request, send_file, jsonify, render_template
import yt_dlp

app = Flask(__name__)

GIF_FOLDER = "gif"
os.makedirs(GIF_FOLDER, exist_ok=True)


def sanitize_filename(url):
    name = re.sub(r'\W+', '_', url)
    return name[:80]


def get_stream_url(youtube_url):
    ydl_opts = {
        "quiet": True,
        "format": "best"
    }

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(youtube_url, download=False)
        return info["url"]


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/generate_gif", methods=["POST"])
def generate_gif():
    try:
        data = request.json

        if not data:
            return jsonify({"error": "Missing JSON body"}), 400

        youtube_url = data.get("url")
        start = float(data.get("start", 0))
        duration = float(data.get("duration", 1))
        width = int(data.get("width", 480))
        fps = int(data.get("fps", 15))

        if not youtube_url:
            return jsonify({"error": "YouTube URL is required"}), 400

        try:
            stream_url = get_stream_url(youtube_url)
        except Exception as e:
            return jsonify({"error": f"Failed to extract stream: {str(e)}"}), 500

        base_name = sanitize_filename(youtube_url)
        gif_name = f"{base_name}_{int(start)}s_{duration}s_{width}w_{fps}fps.gif"
        gif_path = os.path.join(GIF_FOLDER, gif_name)

        palette_path = os.path.join(GIF_FOLDER, "palette.png")

        scale_filter = f"fps={fps},scale={width}:-1:flags=lanczos"

        palette_cmd = [
            "ffmpeg",
            "-ss", str(start),
            "-t", str(duration),
            "-i", stream_url,
            "-vf", f"{scale_filter},palettegen",
            "-y",
            palette_path
        ]

        gif_cmd = [
            "ffmpeg",
            "-ss", str(start),
            "-t", str(duration),
            "-i", stream_url,
            "-i", palette_path,
            "-lavfi", f"{scale_filter}[x];[x][1:v]paletteuse",
            "-loop", "0",
            "-y",
            gif_path
        ]

        palette_run = subprocess.run(
            palette_cmd, capture_output=True, text=True
        )

        if palette_run.returncode != 0:
            return jsonify({"error": palette_run.stderr}), 500

        gif_run = subprocess.run(
            gif_cmd, capture_output=True, text=True
        )

        if gif_run.returncode != 0:
            return jsonify({"error": gif_run.stderr}), 500

        return send_file(gif_path, mimetype="image/gif")

    except Exception as e:
        return jsonify({"error": f"Server error: {str(e)}"}), 500


if __name__ == "__main__":
    app.run(debug=True)