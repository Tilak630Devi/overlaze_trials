import os
import json
import time
import xml.etree.ElementTree as ET
import requests
from flask import Flask, render_template, request, redirect, jsonify, url_for
from flask_cors import CORS
from dotenv import load_dotenv

# Initialize configurations
load_dotenv()

app = Flask(__name__, template_folder='templates')
CORS(app)

# Application Configurations
PORT = 5173
HOST = '0.0.0.0'
TOKENS_FILE = "tokens.json"
REDIRECT_URI = f"http://localhost:{PORT}/oauth2callback"

CLIENT_ID = os.getenv("CLIENT_ID")
CLIENT_SECRET = os.getenv("CLIENT_SECRET")

# Volatile global store tracking runtime states linked to Channel IDs
# Used as fallback storage when background WebSub payloads arrive
live_stream_registry = {}

# --- HELPER FUNCTIONS & PERSISTENCE STORAGE LAYER ---

def load_all_tokens():
    """Safely reads the contents of the token database."""
    if not os.path.exists(TOKENS_FILE):
        return {}
    try:
        with open(TOKENS_FILE, "r") as f:
            return json.load(f)
    except (json.JSONDecodeError, IOError):
        return {}

def save_channel_token(channel_id, data):
    """Saves or updates a specific streamer record inside tokens.json."""
    all_tokens = load_all_tokens()
    all_tokens[channel_id] = data
    with open(TOKENS_FILE, "w") as f:
        json.dump(all_tokens, f, indent=4)
    print(f"[Storage] Successfully updated credentials record for channel: {channel_id}")

def refresh_oauth_token(channel_id, refresh_token):
    """Uses Google's endpoints to refresh an expired access token."""
    print(f"[OAuth] Access token expired for {channel_id}. Initiating refresh flow...")
    payload = {
        "client_id": CLIENT_ID,
        "client_secret": CLIENT_SECRET,
        "refresh_token": refresh_token,
        "grant_type": "refresh_token"
    }
    try:
        res = requests.post("https://oauth2.googleapis.com/token", data=payload)
        if res.status_code == 200:
            res_data = res.json()
            all_tokens = load_all_tokens()
            if channel_id in all_tokens:
                all_tokens[channel_id]["access_token"] = res_data["access_token"]
                # Calculate new expiration absolute epoch time (buffer subtracted for safety)
                all_tokens[channel_id]["expires_at"] = int(time.time()) + int(res_data.get("expires_in", 3600)) - 60
                save_channel_token(channel_id, all_tokens[channel_id])
                print(f"[OAuth] Successfully refreshed access token for channel: {channel_id}")
                return all_tokens[channel_id]["access_token"]
        print(f"[OAuth Error] Token refresh rejected by Google for {channel_id}: {res.text}")
        return None
    except Exception as e:
        print(f"[OAuth Exception] Failed to execute token refresh: {str(e)}")
        return None

def get_valid_token(channel_id):
    """Validates token lifetime thresholds; handles inline refreshing if expired."""
    all_tokens = load_all_tokens()
    channel_data = all_tokens.get(channel_id)
    if not channel_data:
        return None
    
    current_epoch = int(time.time())
    # If token has expired or is within a 60-second window of expiring, refresh it
    if current_epoch >= channel_data.get("expires_at", 0):
        new_token = refresh_oauth_token(channel_id, channel_data.get("refresh_token"))
        return new_token
    
    return channel_data.get("access_token")

def evaluate_stream_state(channel_id, video_id=None):
    """
    Queries YouTube liveBroadcasts endpoint to analyze active lifecycles.
    Maps statuses to: 'LIVE / STARTED', 'INTERRUPTED', or 'OFFLINE / ENDED'.
    """
    access_token = get_valid_token(channel_id)
    if not access_token:
        print(f"[Evaluator] Cannot track state for {channel_id}: Valid access token unavailable.")
        return {"status": "OFFLINE / ENDED", "video_id": "N/A", "lifecycle": "unauthorized", "recording": "none"}

    headers = {"Authorization": f"Bearer {access_token}"}
    params = {
        "part": "status",
        "broadcastStatus": "active",  # Grabs currently running live streams
        "maxResults": 1
    }
    
    try:
        res = requests.get("https://www.googleapis.com/youtube/v3/liveBroadcasts", headers=headers, params=params)
        
        # Handle cases where token became invalid unexpectedly mid-session
        if res.status_code == 401:
            all_tokens = load_all_tokens()
            access_token = refresh_oauth_token(channel_id, all_tokens[channel_id].get("refresh_token"))
            if access_token:
                headers["Authorization"] = f"Bearer {access_token}"
                res = requests.get("https://www.googleapis.com/youtube/v3/liveBroadcasts", headers=headers, params=params)

        if res.status_code == 200:
            data = res.json()
            items = data.get("items", [])
            
            if not items:
                return {"status": "OFFLINE / ENDED", "video_id": video_id or "None", "lifecycle": "complete", "recording": "none"}
            
            broadcast = items[0]
            v_id = broadcast.get("id", video_id or "Unknown")
            status_node = broadcast.get("status", {})
            lifecycle = status_node.get("lifeCycleStatus", "").lower()
            recording = status_node.get("recordingStatus", "").lower()
            
            # Feature Logic Rule sets matching prompt specifications
            if lifecycle == "live" and recording == "recording":
                status = "LIVE / STARTED"
            elif lifecycle == "testing" or (lifecycle == "live" and recording == "none"):
                status = "INTERRUPTED"
            elif lifecycle == "complete":
                status = "OFFLINE / ENDED"
            else:
                status = "OFFLINE / ENDED"
                
            return {"status": status, "video_id": v_id, "lifecycle": lifecycle, "recording": recording}
        
        print(f"[Evaluator Error] YouTube API returned HTTP {res.status_code}: {res.text}")
        return {"status": "OFFLINE / ENDED", "video_id": "Error", "lifecycle": f"HTTP {res.status_code}", "recording": "none"}
    except Exception as e:
        print(f"[Evaluator Exception] Request error: {str(e)}")
        return {"status": "OFFLINE / ENDED", "video_id": "Error", "lifecycle": "exception", "recording": "none"}

# --- ROUTING SYSTEM ARCHITECTURE ---

@app.route('/')
def index():
    """Serves the central monitoring user interface."""
    return render_template('index.html')

@app.route('/auth/login')
def oauth_login():
    """Builds authorization redirect pointing securely to Google OAuth servers."""
    base_url = "https://accounts.google.com/o/oauth2/v2/auth"
    scopes = [
        "https://www.googleapis.com/auth/youtube.readonly",
        "https://www.googleapis.com/auth/youtube.force-ssl"
    ]
    params = {
        "client_id": CLIENT_ID,
        "redirect_uri": REDIRECT_URI,
        "response_type": "code",
        "scope": " ".join(scopes),
        "access_type": "offline",
        "prompt": "consent"
    }
    # Prepare URL string formatting properties construction
    target_url = requests.Request('GET', base_url, params=params).prepare().url
    print(f"[OAuth] Redirecting user agent to Google authorization matrix.")
    return redirect(target_url)

@app.route('/oauth2callback')
def oauth_callback():
    """Processes incoming authorization grants, swapping codes for long-term records."""
    code = request.args.get('code')
    if not code:
        return "Authentication payload error: Missing authorization code grant.", 400
    
    exchange_payload = {
        "code": code,
        "client_id": CLIENT_ID,
        "client_secret": CLIENT_SECRET,
        "redirect_uri": REDIRECT_URI,
        "grant_type": "authorization_code"
    }
    
    try:
        res = requests.post("https://oauth2.googleapis.com/token", data=exchange_payload)
        if res.status_code != 200:
            return f"Failed exchange process payload authorization: {res.text}", 400
        
        token_data = res.json()
        access_token = token_data.get("access_token")
        refresh_token = token_data.get("refresh_token")
        expires_in = int(token_data.get("expires_in", 3600))
        expires_at = int(time.time()) + expires_in - 60
        
        # Use token to discover the identity of the channel
        channel_res = requests.get(
            "https://www.googleapis.com/youtube/v3/channels",
            headers={"Authorization": f"Bearer {access_token}"},
            params={"part": "snippet", "mine": "true"}
        )
        
        if channel_res.status_code != 200:
            return f"Identity identification request query failure mapping: {channel_res.text}", 400
            
        channel_info = channel_res.json().get("items", [])[0]
        channel_id = channel_info.get("id")
        channel_name = channel_info.get("snippet", {}).get("title", "Unknown Streamer")
        
        # Write record structure array object maps back down safely
        save_channel_token(channel_id, {
            "channel_name": channel_name,
            "access_token": access_token,
            "refresh_token": refresh_token,
            "expires_at": expires_at
        })
        
        return redirect(url_for('index'))
    except Exception as e:
        return f"OAuth pipeline crash handler error: {str(e)}", 500

@app.route('/api/stream-status', methods=['GET'])
def get_all_stream_statuses():
    """Aggregates active stream states for all registered profiles."""
    all_tokens = load_all_tokens()
    dashboard_summary = []
    
    for channel_id, meta in all_tokens.items():
        # Evaluate status details against current state metrics loop configurations
        state = evaluate_stream_state(channel_id)
        
        # Cache evaluation results safely inside global runtime registry variables parameters
        live_stream_registry[channel_id] = state
        
        dashboard_summary.append({
            "channel_id": channel_id,
            "channel_name": meta.get("channel_name", "Unknown Name"),
            "status": state["status"],
            "video_id": state["video_id"],
            "lifecycle": state["lifecycle"],
            "recording": state["recording"]
        })
        
    return jsonify(dashboard_summary)

@app.route('/webhook', methods=['GET', 'POST'])
def websub_endpoint():
    """Handles incoming subscription verification requests and real-time Atom XML payloads."""
    if request.method == 'GET':
        # WebSub standard subscription verification challenge handler
        challenge = request.args.get('hub.challenge')
        if challenge:
            print(f"[WebSub GET] Handshake authorization verified. Returning challenge token string: {challenge}")
            return challenge, 200
        return "Verification context tracking error parameters matching.", 400
        
    if request.method == 'POST':
        # Parse incoming WebSub XML stream activity pings
        raw_xml = request.data
        print(f"\n[WebSub POST] Webhook received dynamic XML notification:\n{raw_xml.decode('utf-8', errors='ignore')}\n")
        
        try:
            namespaces = {
                'atom': 'http://www.w3.org/2005/Atom',
                'yt': 'http://www.youtube.com/xml/schemas/2015'
            }
            root = ET.fromstring(raw_xml)
            
            channel_node = root.find('.//yt:channelId', namespaces)
            video_node = root.find('.//yt:videoId', namespaces)
            
            if channel_node is not None and video_node is not None:
                c_id = channel_node.text.strip()
                v_id = video_node.text.strip()
                print(f"[WebSub Message Dissected] Target Channel ID: {c_id} || Extracted Video ID: {v_id}")
                
                # Fetch fresh status details from YouTube API and update volatile registry maps cache
                fresh_state = evaluate_stream_state(c_id, video_id=v_id)
                live_stream_registry[c_id] = fresh_state
                
                return "WebSub Stream Event Registered Successfully", 200
            else:
                print("[WebSub Formatting Warning] Parsed structural body sequence tags matched errors missing nodes.")
                return "XML missing yt extension node details structures matching.", 400
        except ET.ParseError as parsing_err:
            print(f"[WebSub Fault Parse Structure Exception] Formatting syntax failure: {parsing_err}")
            return "Malformed element nodes XML formatting context structural errors.", 400

if __name__ == '__main__':
    print("=" * 70)
    print(f" YouTube Live Stream Monitor initializing on http://localhost:{PORT}")
    print("=" * 70)
    app.run(host=HOST, port=PORT, debug=True)