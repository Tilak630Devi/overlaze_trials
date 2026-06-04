import os
import re
import requests
from flask import Flask, render_template, request
from dotenv import load_dotenv

load_dotenv()

API_KEY = os.getenv("YOUTUBE_API_KEY")

app = Flask(__name__)

def extract_video_id(url):
    pattern = r"(?:v=|\/)([0-9A-Za-z_-]{11}).*"
    match = re.search(pattern, url)
    if match:
        return match.group(1)
    return None


def get_video_details(video_id):

    url = "https://www.googleapis.com/youtube/v3/videos"

    params = {
        "id": video_id,
        "key": API_KEY,
        "part": "snippet,statistics,liveStreamingDetails,contentDetails,status,topicDetails"
    }

    r = requests.get(url, params=params)
    data = r.json()

    quota_cost = 1  # videos.list cost

    return data, quota_cost


def get_channel_details(channel_id):

    url = "https://www.googleapis.com/youtube/v3/channels"

    params = {
        "id": channel_id,
        "key": API_KEY,
        "part": "snippet,statistics,brandingSettings"
    }

    r = requests.get(url, params=params)
    data = r.json()

    quota_cost = 1  # channels.list cost

    return data, quota_cost


@app.route("/", methods=["GET", "POST"])
def index():

    result = None
    quota_used = 0

    if request.method == "POST":

        url = request.form.get("yturl")

        video_id = extract_video_id(url)

        if video_id:

            video_data, cost1 = get_video_details(video_id)

            quota_used += cost1

            if video_data["items"]:

                channel_id = video_data["items"][0]["snippet"]["channelId"]
                channel_data, cost2 = get_channel_details(channel_id)
                quota_used += cost2

                result = {
                    "video": video_data["items"][0],
                    "channel": channel_data["items"][0],
                    "quota_units_used": quota_used
                }

    return render_template("index.html", result=result)


if __name__ == "__main__":
    app.run(debug=True)